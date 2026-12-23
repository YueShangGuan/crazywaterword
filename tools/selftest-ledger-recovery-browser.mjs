// 隔离账号的真实配置页验收：账本待确认列表与三种人工处理动作，不连接游戏。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-ledger-recovery-browser-'));
process.env.CW_DATA_DIR = directory;
process.env.CW_CONFIG_PACK = path.join(directory, 'config.json');
process.env.CW_RESOURCE_AUTO_UPDATE = '0';
fs.writeFileSync(process.env.CW_CONFIG_PACK, '[]');

const { saveStore } = await import('../src/accounts.mjs');
const { defaultSettings, saveAutomationSettings } = await import('../src/automation-settings.mjs');
const { createConsole } = await import('../src/server.mjs');
const { createUsageLedger, markTicketDispatching, markTicketTracked, usageFile } = await import('../src/usage-ledger.mjs');

const id = 'ledger-ui';
saveStore({ version: 1, activeId: id, accounts: [{ id, label: '账本恢复页面测试', url: 'wss://fixture.invalid', login: {},
  automation: { enabled: false, autoStart: false, paused: true } }] });
saveAutomationSettings(id, defaultSettings(), { revision: 0 });

const ledger = createUsageLedger(id);
const archive = ledger.reserve({ diamonds: 5 }, {}, {}, { uniqueKey: 'ui:archive', details: { label: '人工登录前的家园合成' } });
const notExecuted = ledger.reserve({ stamina: 2 }, {}, {}, { uniqueKey: 'ui:not-executed', details: { label: '人工登录前的工坊生产' } });
const reserved = ledger.reserve({ materials: 1 }, {}, {}, { uniqueKey: 'ui:reserved', details: { label: '待发送的测试操作' } });
assert.equal(markTicketDispatching(archive), true);
assert.equal(markTicketDispatching(notExecuted), true);
assert.equal(markTicketTracked(reserved), true);

const raw = () => JSON.parse(fs.readFileSync(usageFile(), 'utf8')).accounts[id];
let browser, app, passed = 0;
const errors = [];
try {
  app = createConsole({ port: 0, protocol: {} });
  const base = await app.listen();
  const executablePath = [process.env.CW_BROWSER_TEST_EXECUTABLE, chromium.executablePath(),
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(file => file && fs.existsSync(file));
  assert(executablePath, '未找到本机验收浏览器');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  const responsePromise = action => page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/usage/recovery/resolve' && response.request().method() === 'POST'
      && response.request().postDataJSON().action === action);
  const panel = page.locator('#config-usage-recovery');
  const card = label => panel.locator('.config-recovery-item').filter({ hasText: label });
  const confirm = async action => {
    const responsePromiseForAction = responsePromise(action);
    await page.locator('#m-ok').click();
    const response = await responsePromiseForAction;
    assert.equal(response.status(), 200);
    await response.finished();
  };

  await page.goto(base + '/#config-group-homeland');
  await page.locator('#config-state').filter({ hasText: '配置已同步' }).waitFor();
  await panel.waitFor({ state: 'visible' });
  assert.match(await panel.textContent(), /待确认的账本记录（3）/);
  assert.match(await card('人工登录前的家园合成').textContent(), /已进入发送，结果未知/);
  assert.match(await card('人工登录前的家园合成').textContent(), /diamonds ×5/);
  assert.match(await card('待发送的测试操作').textContent(), /预留，尚未发送/);
  passed++;
  console.log('通过：配置页展示待确认记录、阶段、占用和三项人工处理入口');

  await card('人工登录前的家园合成').getByRole('button', { name: '归档并解除旧锁' }).click();
  await page.locator('#m-title').filter({ hasText: '归档并解除旧锁' }).waitFor();
  assert.match(await page.locator('#m-body').textContent(), /仍保留为未知结果/);
  await confirm('archive');
  await page.locator('.config-recovery-item').filter({ hasText: '人工登录前的家园合成' }).waitFor({ state: 'detached' });
  assert.equal(raw().keys['ui:archive'].confirmed, false);
  assert.equal(raw().keys['ui:archive'].expired, true);
  assert.equal(raw().counters.diamonds, 5, '归档未知保留保守用量');
  assert.equal(raw().pending[archive.id], undefined);
  passed++; console.log('通过：页面归档未知后保留未确认与消费计数，只移除待确认占用');

  await card('人工登录前的工坊生产').getByRole('button', { name: '确认未执行并释放' }).click();
  await page.locator('#m-title').filter({ hasText: '确认未执行并释放' }).waitFor();
  assert.match(await page.locator('#m-body').textContent(), /可能造成重复消费/);
  await confirm('not-executed');
  await card('人工登录前的工坊生产').waitFor({ state: 'detached' });
  assert.equal(raw().keys['ui:not-executed'], undefined);
  assert.equal(raw().counters.stamina ?? 0, 0);
  passed++; console.log('通过：页面确认未执行有重复消费警示，并只退还该笔额度');

  await card('待发送的测试操作').getByRole('button', { name: '取消未发送预留' }).click();
  await confirm('cancel-unsent');
  await card('待发送的测试操作').waitFor({ state: 'detached' });
  assert.equal(raw().keys['ui:reserved'], undefined);
  assert.equal(raw().pending[reserved.id], undefined);
  assert.equal(raw().counters.materials ?? 0, 0);
  assert.equal(await panel.isVisible(), false);
  assert.deepEqual(errors, []);
  passed++; console.log('通过：页面取消未发送预留并隐藏空列表，无脚本异常');

  console.log(`账本恢复页面专项 ${passed}/${passed} 通过`);
} finally {
  await browser?.close();
  await app?.close();
  fs.rmSync(directory, { recursive: true, force: true });
}
