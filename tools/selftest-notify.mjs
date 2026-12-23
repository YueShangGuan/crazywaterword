// 消息提醒：模块校验、Webhook 格式与冷却、HTTP 设置/测试接口，以及真实服务器事件接线。全程离线。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-notify-'));
process.env.CW_DATA_DIR = dir;
process.env.CW_CONFIG_PACK = path.join(dir, 'config.json');
fs.writeFileSync(process.env.CW_CONFIG_PACK, '[]');

const notify = await import('../src/notify.mjs');
const { automationTasks } = await import('../src/automation.mjs');
const { GameClient } = await import('../src/client.mjs');
const { loadStore, saveStore } = await import('../src/accounts.mjs');
const { createConsole } = await import('../src/server.mjs');
const { PAGE } = await import('../src/page.mjs');
const { operationLabels } = await import('../src/operation-labels.mjs');

// ---- 模块校验与投递 ----
const defaults = notify.defaultNotifySettings();
assert.equal(defaults.webhookUrl, '');
assert.equal(defaults.webhookFormat, 'generic');
assert.ok(notify.notifyEvents.some(event => event.key === 'kicked' && event.label === '账号被顶号'));
assert.ok(notify.webhookFormats.some(format => format.value === 'wecom' && /企业微信/.test(format.label)));

assert.equal(notify.parseNotifySettings({ ...defaults, webhookUrl: ' https://example.invalid/hook ' }).webhookUrl,
  'https://example.invalid/hook');
assert.throws(() => notify.parseNotifySettings({ ...defaults, webhookUrl: 'file:///etc/passwd' }), /http/);
assert.throws(() => notify.parseNotifySettings({ ...defaults, webhookFormat: 'other' }), /格式/);
assert.throws(() => notify.parseNotifySettings({ ...defaults,
  events: { ...defaults.events, kicked: 'yes' } }), /事件/);
assert.equal(notify.normalizeNotifySettings({ webhookUrl: 'javascript:alert(1)' }).webhookUrl, '');
assert.equal(notify.normalizeNotifySettings({ webhookFormat: 'other' }).webhookFormat, 'generic');
assert.deepEqual(notify.webhookBody('wecom', { title: 'T', message: 'M' }),
  { msgtype: 'text', text: { content: 'T\nM' } });
assert.deepEqual(notify.webhookBody('feishu', { title: 'T', message: 'M' }),
  { msg_type: 'text', content: { text: 'T\nM' } });
assert.equal(notify.webhookBody('generic', { title: 'T', message: 'M', event: 'kicked', account: 'a', time: 't' }).event,
  'kicked');

// 同一账号同一事件冷却 30 分钟；不同账号或不同事件互不影响。
const savedAt = Date.now();
let active = { ...defaults, webhookUrl: 'https://example.invalid/hook' };
const requests = [];
const errors = [];
let clock = savedAt;
const notifier = notify.createNotifier({
  getSettings: () => active,
  now: () => clock,
  fetcher: async (url, init) => {
    requests.push({ url, init, body: JSON.parse(init.body) });
    return { ok: true, status: 200 };
  },
  onError: message => errors.push(message),
});
assert.deepEqual(await notifier.send('kicked', 'a', 'T', 'M'), { failures: [] });
assert.equal((await notifier.send('kicked', 'a', 'T', 'M')).skipped, 'cooldown');
assert.deepEqual((await notifier.send('kicked', 'b', 'T', 'M')).failures, []);
assert.deepEqual((await notifier.send('loopError', 'a', 'T', 'M')).failures, []);
assert.equal(requests.length, 3);
assert.equal(requests[0].body.event, 'kicked');
assert.equal(requests[0].body.account, 'a');
assert.equal(requests[0].init.method, 'POST');
assert.equal(requests[0].init.headers['content-type'], 'application/json');
clock += notify.NOTIFY_COOLDOWN_MS;
assert.deepEqual((await notifier.send('kicked', 'a', 'T2', 'M2')).failures, []);
assert.equal(requests.length, 4);
active = { ...active, events: { ...active.events, loopError: false } };
assert.equal((await notifier.send('loopError', 'c', 'T', 'M')).skipped, 'disabled');
clock += notify.NOTIFY_COOLDOWN_MS;
assert.equal((await notifier.send('loopError', 'c', 'T', 'M')).skipped, 'disabled');
active = { ...active, webhookUrl: '' };
assert.equal((await notifier.send('kicked', 'z', 'T', 'M')).skipped, 'noWebhook');
await assert.rejects(() => notifier.test(), /请先保存 Webhook 地址/);

// 通知失败只返回失败并记录，不向挂机流程抛错。
const broken = notify.createNotifier({
  getSettings: () => ({ ...defaults, webhookUrl: 'https://example.invalid/hook' }),
  fetcher: async () => { throw new Error('hook down'); },
  onError: message => errors.push(message),
});
assert.deepEqual((await broken.send('kicked', 'a', 'x', 'y')).failures, ['Webhook：hook down']);
assert.equal(errors.at(-1), 'Webhook：hook down');
assert.ok(!errors.join('\n').includes('example.invalid'), '错误信息不能泄露 Webhook 地址');
const leaky = notify.createNotifier({
  getSettings: () => ({ ...defaults, webhookUrl: 'https://example.invalid/hook' }),
  fetcher: async () => { throw new Error('request failed: https://example.invalid/hook'); },
});
assert.deepEqual((await leaky.send('loopError', 'a', 'x', 'y')).failures,
  ['Webhook：request failed: （地址已隐藏）'], '底层错误消息中的 Webhook 地址也要隐藏');
const rejectedTest = notify.createNotifier({
  getSettings: () => ({ ...defaults, webhookUrl: 'https://example.invalid/hook', webhookFormat: 'wecom' }),
  fetcher: async () => ({
    ok: true,
    status: 200,
    json: async () => ({ errcode: 93000, errmsg: 'invalid webhook url' }),
  }),
});
assert.deepEqual((await rejectedTest.test()).failures,
  ['Webhook：Webhook 返回业务错误：invalid webhook url'],
  '企业微信 HTTP 200 的业务错误码也要视为发送失败');
const testNotifier = notify.createNotifier({
  getSettings: () => ({ ...defaults, webhookUrl: 'https://example.invalid/hook', webhookFormat: 'feishu' }),
  now: () => clock,
  fetcher: async (url, init) => {
    requests.push({ url, init, body: JSON.parse(init.body) });
    return { ok: true, status: 200 };
  },
});
assert.deepEqual(await testNotifier.test(), { failures: [] });
assert.deepEqual(requests.at(-1).body, {
  msg_type: 'text',
  content: { text: '疯狂水世界控制台\n这是一条测试通知。' },
});

// 原子保存并兼容读取旧配置。
const stored = { ...defaults, webhookUrl: 'https://example.invalid/hook', webhookFormat: 'wecom',
  events: { ...defaults.events, recovered: false } };
notify.saveNotifySettings(stored);
assert.deepEqual(notify.loadNotifySettings(), stored);
fs.rmSync(notify.notifySettingsPath(), { force: true });

// 连续 5 轮失败才提醒；成功或跳过会重置连续计数。
let streak = new Map();
for (let round = 1; round <= 4; round++) {
  const tracked = notify.evaluateTaskFailureStreaks(streak,
    [{ title: '邮件领取', ok: false, error: '请求失败' }], 5);
  assert.equal(tracked.alerts.length, 0);
  streak = tracked.streak;
}
const fifth = notify.evaluateTaskFailureStreaks(streak,
  [{ title: '邮件领取', ok: false, error: '请求失败' }], 5);
assert.deepEqual(fifth.alerts, [{ label: '邮件领取', count: 5, error: '请求失败' }]);
assert.equal(notify.evaluateTaskFailureStreaks(fifth.streak,
  [{ title: '邮件领取', ok: false, error: '请求失败' }], 5).alerts.length, 0);
assert.equal(notify.evaluateTaskFailureStreaks(fifth.streak,
  [{ title: '邮件领取', skipped: true, ok: false, error: '跳过' }], 5).streak.size, 0);

// ---- 控制台接口与通知事件 ----
saveStore({ activeId: 'a', accounts: [{ id: 'a', label: '测试账号', url: 'ws://invalid.invalid', login: {},
  automation: { enabled: false, everySeconds: 3600,
    tasks: Object.fromEntries(automationTasks.map(task => [task.key, task.key === 'mail'])) } }] });

const live = new Set();
let logins = 0;
let loginError = null;
let failNextLogins = 0;
Object.defineProperty(GameClient.prototype, 'connected', { configurable: true, get() { return live.has(this); } });
GameClient.prototype.connect = async function () {
  logins++;
  if (loginError) throw loginError;
  if (failNextLogins > 0) {
    failNextLogins--;
    throw new Error('socket error during login');
  }
  live.add(this);
  return { playerInfo: { playerId: 600001, worldId: 9001, nickname: '测试', level: 5 } };
};
GameClient.prototype.send = () => {};
GameClient.prototype.request = async name => name === 'OnWaterRequest' ? { building: [] }
  : name === 'AllItemRequest' ? { items: [] } : {};
GameClient.prototype.sendWatch = async () => ({});
GameClient.prototype.stop = function () { this.stopping = true; live.delete(this); };
const dropConnection = client => { live.delete(client); client.emit('close', {}); };
const kick = client => {
  live.delete(client);
  client.emit('fatal', { reason: 'SCChannelExpired' });
  client.emit('close', {});
};

const webhookCalls = [];
let webhookFailure = null;
const app = createConsole({
  port: 0,
  recoveryDelayMs: () => 20,
  notifyFetcher: async (url, init) => {
    webhookCalls.push({ url, init, body: JSON.parse(init.body) });
    if (webhookFailure) throw webhookFailure;
    return { ok: true, status: 200 };
  },
});
const waitFor = async (check, label, timeout = 8000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (check()) return;
    await sleep(25);
  }
  assert.fail('超时：' + label);
};
try {
  await app.listen();
  const url = pathname => 'http://127.0.0.1:' + app.server.address().port + pathname;
  const post = (pathname, body) => fetch(url(pathname), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const session = () => app.sessions.get('a') ?? null;
  const startLoop = () => post('/api/loop/start?account=a', { confirm: true, rounds: 0, everySeconds: 3600 });
  const startAndConnect = async label => {
    assert.equal((await startLoop()).status, 200);
    await waitFor(() => session().client?.connected && session().loop.running, label);
  };

  // 全局设置接口：默认不填地址、非法地址拒绝保存、保存不触发发送。
  let response = await fetch(url('/api/notify-settings'));
  assert.equal(response.status, 200);
  let view = await response.json();
  assert.equal(view.settings.webhookUrl, '');
  assert.ok(view.events.some(event => event.key === 'taskFailing'));
  assert.ok(view.formats.some(format => format.value === 'wecom'));

  response = await post('/api/notify-settings', { settings: { ...view.settings, webhookUrl: 'ftp://invalid' } });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /Webhook 地址/);
  assert.equal(notify.loadNotifySettings().webhookUrl, '');

  const configured = { ...view.settings, webhookUrl: 'https://example.invalid/hook', webhookFormat: 'wecom' };
  response = await post('/api/notify-settings', { settings: configured });
  assert.equal(response.status, 200);
  view = await response.json();
  assert.deepEqual(view.settings, configured);
  assert.equal(webhookCalls.length, 0, '保存设置不能发送通知');

  response = await post('/api/notify-settings/test', {});
  assert.equal(response.status, 200);
  assert.equal(webhookCalls.length, 1);
  assert.equal(webhookCalls[0].url, configured.webhookUrl);
  assert.deepEqual(webhookCalls[0].body,
    { msgtype: 'text', text: { content: '疯狂水世界控制台\n这是一条测试通知。' } });

  webhookFailure = new Error('hook down');
  response = await post('/api/notify-settings/test', {});
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /Webhook：hook down/);
  webhookFailure = null;

  const generic = { ...view.settings, webhookFormat: 'generic' };
  response = await post('/api/notify-settings', { settings: generic });
  assert.equal(response.status, 200);
  view = await response.json();
  assert.equal(view.settings.webhookFormat, 'generic');

  // 旧的通知路由与旧的「连接与通知」表单没有复活。
  assert.equal((await post('/api/notify/save', {})).status, 404);
  assert.ok(!PAGE.includes('id="notify-webhook"'));
  assert.ok(!PAGE.includes('连接与通知'));
  // 「账号」页提供全局「消息提醒」入口与对话框。
  for (const id of ['account-notify-open', 'account-notify-dialog', 'account-notify-close', 'notify-settings-root']) {
    assert.ok(PAGE.includes('id="' + id + '"'), 'PAGE 缺少 ' + id);
  }
  assert.equal(operationLabels['/api/notify-settings'], '保存消息提醒设置');
  assert.equal(operationLabels['/api/notify-settings/test'], '发送测试消息提醒');

  // 被顶号：发送 kicked，且默认不自动重连。
  await startAndConnect('首次连接');
  let before = webhookCalls.length;
  kick(session().client);
  await waitFor(() => webhookCalls.slice(before).some(call => call.body.event === 'kicked'), 'kicked 通知');
  const kicked = webhookCalls.slice(before).find(call => call.body.event === 'kicked');
  assert.equal(kicked.body.account, 'a');
  assert.match(kicked.body.title, /测试账号：账号被顶号/);
  assert.match(kicked.body.message, /已停止自动登录/);
  await waitFor(() => !session().loop.running, '被顶号后停止挂机');
  await sleep(60);
  assert.equal(webhookCalls.slice(before).filter(call => call.body.event === 'kicked').length, 1);

  // 凭证失效：只发送 credential，不重复发送挂机异常。
  loginError = Object.assign(new Error('login rejected: result=1'), { loginResponse: { result: 1 } });
  before = webhookCalls.length;
  assert.equal((await startLoop()).status, 200);
  await waitFor(() => webhookCalls.slice(before).some(call => call.body.event === 'credential'), 'credential 通知');
  await waitFor(() => !session().loop.running, '凭证失效后停止挂机');
  await sleep(60);
  const credentialCalls = webhookCalls.slice(before).filter(call => call.body.event === 'credential');
  assert.equal(credentialCalls.length, 1);
  assert.match(credentialCalls[0].body.message, /服务器拒绝登录/);
  assert.equal(webhookCalls.slice(before).some(call => call.body.event === 'loopError'), false);
  loginError = null;

  // 普通掉线：连续重试到第 3 次仍未恢复才提醒，收包后提醒已恢复。
  await startAndConnect('网络恢复前开始');
  before = webhookCalls.length;
  failNextLogins = 2;
  const loginsBeforeDrop = logins;
  dropConnection(session().client);
  await waitFor(() => webhookCalls.slice(before).some(call => call.body.event === 'disconnect'), '掉线重试失败通知');
  await waitFor(() => webhookCalls.slice(before).some(call => call.body.event === 'recovered'), '恢复通知');
  assert.equal(logins, loginsBeforeDrop + 3, '掉线后先失败 2 次登录，第 3 次恢复');
  assert.equal(session().loop.running, true, '重连成功后继续挂机');
  const disconnectCalls = webhookCalls.slice(before).filter(call => call.body.event === 'disconnect');
  const recoveredCalls = webhookCalls.slice(before).filter(call => call.body.event === 'recovered');
  assert.equal(disconnectCalls.length, 1);
  assert.equal(recoveredCalls.length, 1);
  assert.match(disconnectCalls[0].body.message, /3 次/);
  assert.match(recoveredCalls[0].body.message, /重连 3 次后恢复/);

  // 不可恢复的连接异常：发送 loopError 并停止挂机。
  assert.equal((await post('/api/loop/stop?account=a', { confirm: true })).status, 200);
  await waitFor(() => !session().loop.running, '停止网络恢复测试挂机');
  await startAndConnect('异常断开前开始');
  before = webhookCalls.length;
  const brokenClient = session().client;
  live.delete(brokenClient);
  brokenClient.closeReason = 'protocol';
  brokenClient.emit('close', {});
  await waitFor(() => webhookCalls.slice(before).some(call => call.body.event === 'loopError'), 'loopError 通知');
  await waitFor(() => !session().loop.running, '异常断开后停止挂机');
  const loopErrorCalls = webhookCalls.slice(before).filter(call => call.body.event === 'loopError');
  assert.equal(loopErrorCalls.length, 1);
  assert.match(loopErrorCalls[0].body.message, /无法自动重连/);
  assert.equal(webhookCalls.slice(before).some(call => call.body.event === 'disconnect'), false);

  // 地址不出现在账号配置的导出视图中。
  const settingsText = await (await fetch(url('/api/settings?account=a'))).text();
  assert.equal(settingsText.includes('example.invalid'), false);
} finally {
  await app.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log('notify ok: validates settings, formats, cooldown, HTTP routes and connection event delivery');
