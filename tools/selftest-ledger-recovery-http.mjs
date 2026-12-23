// 真实 HTTP 路由核对账本恢复；全部使用隔离数据目录和合成预留，不连接游戏。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-ledger-recovery-http-'));
process.env.CW_DATA_DIR = directory;
process.env.CW_CONFIG_PACK = path.join(directory, 'config.json');
fs.writeFileSync(process.env.CW_CONFIG_PACK, '[]');

const { saveStore } = await import('../src/accounts.mjs');
const { createConsole } = await import('../src/server.mjs');
const { createUsageLedger, markTicketDispatching, markTicketTracked, usageFile } = await import('../src/usage-ledger.mjs');

const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore', windowsHide: true });
await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
const deadPid = child.pid;
saveStore({ activeId: 'account', accounts: [{
  id: 'account', label: '账本恢复离线测试', url: 'wss://invalid.invalid', login: {},
  automation: { enabled: false, autoStart: false, everySeconds: 60 },
}] });

const base = Date.now();
const seed = createUsageLedger('account', { owner: { id: 'stopped-process', pid: deadPid }, now: () => base });
const unsent = seed.reserve({ diamonds: 1 }, {}, {}, { uniqueKey: 'recovery:unsent', details: { label: '未发送测试' } });
const dispatched = seed.reserve({ stamina: 2 }, {}, {}, { uniqueKey: 'recovery:dispatched', details: { label: '已发送测试' } });
const legacy = seed.reserve({ materials: 4 }, {}, {}, { uniqueKey: 'recovery:legacy', details: { label: '旧版记录测试' } });
const orphan = seed.reserve({ gems: 3 });
assert.equal(markTicketDispatching(dispatched), true);
assert.equal(markTicketDispatching(orphan), true);
assert.equal(markTicketTracked(unsent), true);

let app, root, passed = 0;
const raw = () => JSON.parse(fs.readFileSync(usageFile(), 'utf8')).accounts.account;
async function test(name, work) {
  await work();
  passed++;
  console.log('通过：' + name);
}
async function getRecovery() {
  const response = await fetch(root + '/api/usage/recovery?account=account', { signal: AbortSignal.timeout(5000) });
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  return data;
}
async function resolve(payload) {
  const response = await fetch(root + '/api/usage/recovery/resolve?account=account', {
    method: 'POST', body: JSON.stringify(payload), signal: AbortSignal.timeout(5000),
  });
  const data = await response.json();
  return { response, data };
}
const find = (view, id) => view.items.find(item => item.id === id);
try {
  app = createConsole({ port: 0 });
  root = await app.listen();
  const session = () => app.sessions.get('account');

  await test('启动只取消已退出进程的未发送预留，已发送、未关联和旧版记录保留给核对', async () => {
    const view = await getRecovery();
    assert.equal(view.total, 3);
    assert.equal(find(view, unsent.id), undefined);
    assert.equal(find(view, dispatched.id).phase, 'dispatching');
    assert.equal(find(view, orphan.id).hasKey, false);
    assert.equal(find(view, legacy.id).phase, 'legacy');
    assert.equal(raw().pending[unsent.id], undefined);
    assert.equal(raw().keys['recovery:unsent'], undefined);
    assert.equal(raw().counters.diamonds ?? 0, 0);
    assert.equal(raw().recoveryLog.at(-1).action, 'startup-unsent');
  });

  await test('错误令牌、缺少确认或挂机运行中都不会改动账本', async () => {
    const view = await getRecovery(), item = find(view, dispatched.id);
    let result = await resolve({ confirm: true, id: item.id, token: '0'.repeat(32), action: 'archive' });
    assert.equal(result.response.status, 400); assert.match(result.data.error, /已变化/);
    result = await resolve({ id: item.id, token: item.token, action: 'archive' });
    assert.equal(result.response.status, 400); assert.match(result.data.error, /确认/);
    session().loop.running = true;
    try {
      result = await resolve({ confirm: true, id: item.id, token: item.token, action: 'archive' });
      assert.equal(result.response.status, 400); assert.match(result.data.error, /先暂停挂机/);
    } finally { session().loop.running = false; }
    assert.equal(find(await getRecovery(), dispatched.id).phase, 'dispatching');
  });

  await test('归档未知保留未确认与消费计数，只释放操作锁和待确认占用', async () => {
    const view = await getRecovery(), item = find(view, dispatched.id);
    const before = raw().counters.stamina;
    const result = await resolve({ confirm: true, id: item.id, token: item.token, action: 'archive', reason: '离线验收' });
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    assert.equal(result.data.recovery.total, 2);
    const record = raw().keys['recovery:dispatched'];
    assert.equal(record.confirmed, false); assert.equal(record.expired, true);
    assert.equal(record.resolution.kind, 'manual-unknown');
    assert.equal(raw().pending[item.id], undefined);
    assert.equal(raw().counters.stamina, before);
    assert.equal(raw().recoveryLog.at(-1).action, 'archive');
  });

  await test('人工确认未执行会释放该笔额度，可取消发送前预留，并支持无防重键记录', async () => {
    const legacyRow = find(await getRecovery(), legacy.id);
    let result = await resolve({ confirm: true, id: legacy.id, token: legacyRow.token, action: 'not-executed' });
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    assert.equal(raw().keys['recovery:legacy'], undefined);
    assert.equal(raw().counters.materials ?? 0, 0);

    const live = createUsageLedger('account');
    const ticket = live.reserve({ stamina: 5 }, {}, {}, { uniqueKey: 'recovery:live-unsent', details: { label: '实时未发送' } });
    assert.equal(markTicketTracked(ticket), true);
    const liveRow = find(await getRecovery(), ticket.id);
    assert.equal(liveRow.phase, 'reserved');
    result = await resolve({ confirm: true, id: ticket.id, token: liveRow.token, action: 'cancel-unsent' });
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    assert.equal(raw().keys['recovery:live-unsent'], undefined);
    assert.equal(raw().pending[ticket.id], undefined);
    assert.equal(raw().counters.stamina, 2, '取消未发送只退还这笔 5 点体力');

    const orphanRow = find(await getRecovery(), orphan.id);
    assert.equal(orphanRow.key, null); assert.equal(orphanRow.hasPending, true);
    result = await resolve({ confirm: true, id: orphan.id, token: orphanRow.token, action: 'archive' });
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    assert.equal(raw().pending[orphan.id], undefined);
    assert.equal(raw().counters.gems, 3, '无防重键的未知预留归档后也不抹掉保守计数');
    assert.equal(result.data.recovery.total, 0);
  });

  console.log(`账本恢复 HTTP 专项 ${passed}/${passed} 通过`);
} finally {
  await app?.close();
  fs.rmSync(directory, { recursive: true, force: true });
}
