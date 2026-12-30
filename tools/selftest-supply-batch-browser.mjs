// 一键补给浏览器验收：顺序选择、属性调序、方案微调、部分执行确认与窄屏布局。
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-supply-batch-browser-'));
process.env.CW_DATA_DIR = directory;
process.env.CW_CONFIG_PACK = path.join(directory, 'config.json');
process.env.CW_RESOURCE_DIR = path.join(directory, 'resources');
process.env.CW_RESOURCE_AUTO_UPDATE = '0';
fs.writeFileSync(process.env.CW_CONFIG_PACK, JSON.stringify([
  [0, 'HeroSupplyCfg', { data: [
    { id: 'atk3', name: '攻击补给', icon: 'attack', quality: 'BLUE', qualityIndex: 2, star: 5, level: 1 },
    { id: 'def4', name: '防御补给', icon: 'defense', quality: 'PURPLE', qualityIndex: 3, star: 5, level: 1 },
  ] }],
  [1, 'HeroSupplyShapeCfg', { data: [
    { shapeId: 101, name: '竖条', itemIcon: 's1', gridIcon: 'g1', gridNum: 3, gridPos: ['0,0', '0,1', '0,2'] },
    { shapeId: 102, name: '方块', itemIcon: 's2', gridIcon: 'g2', gridNum: 4, gridPos: ['0,0', '1,0', '0,1', '1,1'] },
  ] }],
  [2, 'AdditionAttrOverviewCfg', { data: [
    { id: '攻击', enhanceAttr: 'attriGain_attackDamage_extra', name: '攻击', type: '数值' },
    { id: '防御', enhanceAttr: 'attriGain_armor_extra', name: '防御', type: '数值' },
    { id: '未使用', enhanceAttr: 'attriGain_unused_extra', name: '未使用', type: '数值' },
  ] }],
  [3, 'BattleAttrOverviewCfg', { data: [
    { id: '攻击', name: '攻击', note: '提高造成的伤害' },
    { id: '防御', name: '防御', note: '减少受到的伤害' },
    { id: '未使用', name: '未使用', note: '不该出现在补给属性中' },
  ] }],
  [4, 'HeroCfg', { data: [{ id: '甲', name: '甲' }, { id: '乙', name: '乙' }] }],
]));

const { saveStore } = await import('../src/accounts.mjs');
const { createConsole } = await import('../src/server.mjs');
const account = 'batch-browser';
const label = '补给验收账号';
saveStore({
  activeId: account,
  accounts: [{ id: account, label, url: 'ws://fixture.invalid', login: {}, automation: { enabled: false, autoStart: false } }],
});

const enumTable = {};
for (const [name, value] of Object.entries({ attriGain_attackDamage_extra: 1, attriGain_armor_extra: 2 })) {
  enumTable[name] = value;
  enumTable[value] = name;
}
const wire = uid => ({ low: Number(uid), high: 0, unsigned: false });
const supplies = [...Array(24)].map((_, index) => ({
  uid: wire(5000 + index), supId: 'atk3', shapeId: 101,
  attr: { attr: index < 12 ? 1 : 2, value: 1, rating: 3 }, lock: false,
}));
let heroSups = [];
const writes = [];
const client = Object.assign(new EventEmitter(), {
  connected: true,
  protocol: { EnhanceAttr: enumTable },
  snapshot: () => ({ state: 'READY', connected: true }),
  stop() { this.connected = false; },
  async request(name) {
    if (name === 'SuppliesRequest') return { Supply: supplies };
    if (name === 'AllHeroRequest') {
      return { heroes: [
        { heroId: '甲', showName: '甲', star: 5, sups: heroSups.filter(entry => entry.heroId === '甲').map(({ heroId: _, ...entry }) => entry) },
        { heroId: '乙', showName: '乙', star: 5, sups: heroSups.filter(entry => entry.heroId === '乙').map(({ heroId: _, ...entry }) => entry) },
      ] };
    }
    throw Error('未声明的请求 ' + name);
  },
  async sendWatch(name, body) {
    writes.push([name, body]);
    if (name === 'PutOnSupplyRequest') {
      const source = supplies.find(entry => entry.uid.low === body.uid.low);
      heroSups.push({ heroId: body.heroId, pos: body.pos, uid: source.uid, supId: source.supId, shapeId: source.shapeId, attr: source.attr });
    } else if (name === 'TakeOffSupplyRequest') {
      heroSups = heroSups.filter(entry => entry.uid.low !== body.uid.low);
    } else {
      throw Error('未声明的写请求 ' + name);
    }
    return { sent: 1, name };
  },
});

const output = path.resolve('output/playwright');
fs.mkdirSync(output, { recursive: true });
const app = createConsole({ port: 0, protocol: {} });
let browser;
const errors = [];
try {
  const base = await app.listen();
  const session = app.sessions.get(account);
  session.player = { playerId: '1', nickname: '船长', worldId: 3, scenarioId: 1, guildId: 1 };
  session.client = client;
  const executablePath = [
    process.env.CW_BROWSER_TEST_EXECUTABLE,
    chromium.executablePath(),
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ].find(file => file && fs.existsSync(file));
  assert(executablePath, '未找到浏览器；可设置 CW_BROWSER_TEST_EXECUTABLE');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));

  const openSupplies = async () => {
    await page.locator('#account-picker-title').filter({ hasText: label }).waitFor();
    await page.locator('#tabs [data-tab="resources"]').click();
    await page.getByRole('button', { name: '装备|徽章|补给', exact: true }).click();
    await page.getByRole('tab', { name: '补给', exact: true }).click();
    await page.getByRole('heading', { name: '英雄补给盘', exact: true }).waitFor();
  };
  await page.goto(base);
  await openSupplies();
  await page.getByRole('button', { name: '一键补给', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '一键补给' });
  await dialog.waitFor();
  const desktopBox = await dialog.boundingBox();
  assert.ok(desktopBox && desktopBox.width > 900, '桌面弹窗使用完整宽度，方案面板三列不会被挤窄');
  await dialog.getByRole('button', { name: '乙', exact: true }).click();
  await dialog.getByRole('button', { name: '甲', exact: true }).click();
  await dialog.getByRole('button', { name: '上移 甲' }).click();
  await dialog.getByRole('button', { name: '下一步：属性顺序' }).click();
  const order = await dialog.locator('h3').allInnerTexts();
  assert.deepEqual(order.slice(0, 2), ['甲', '乙'], '属性面板沿用英雄选择顺序');
  assert.equal(
    await dialog.getByRole('button', { name: /未使用.*上移/ }).count(),
    0,
    '没有出现在当前补给上的配置属性不能进入一键补给',
  );
  await dialog.getByRole('button', { name: '乙 防御上移' }).click();
  await dialog.getByRole('spinbutton', { name: '乙 防御 占比' }).fill('10');
  const attributePanels = await dialog.locator('section').evaluateAll(elements =>
    elements.map(element => {
      const box = element.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width };
    }),
  );
  assert.equal(attributePanels.length, 2);
  assert.ok(Math.abs(attributePanels[0].y - attributePanels[1].y) < 4, '桌面端英雄属性面板应并排成网格');
  assert.ok(attributePanels[0].width < desktopBox.width * 0.6, '单个英雄属性面板不能占满整行');
  assert.ok(attributePanels[1].x > attributePanels[0].x + attributePanels[0].width - 1);
  await page.screenshot({ path: path.join(output, 'supply-batch-desktop-attrs.png') });
  await dialog.getByRole('button', { name: '下一步：补给范围' }).click();
  await dialog.getByText('所有补给', { exact: true }).click();
  await dialog.getByRole('button', { name: '生成方案', exact: true }).click();
  await dialog.getByText('已全部铺满', { exact: false }).waitFor();
  await page.screenshot({ path: path.join(output, 'supply-batch-desktop-plan.png') });

  const firstBoard = dialog.getByRole('group', { name: /^甲 的补给方案/ });
  await firstBoard.locator('button[aria-pressed]').first().click();
  await dialog.getByRole('button', { name: '从方案移除', exact: true }).click();
  await dialog.getByText('尚未铺满', { exact: false }).waitFor();
  await dialog.getByRole('button', { name: '立即执行', exact: true }).click();
  const confirm = dialog.getByRole('region', { name: '确认执行一键补给' });
  await confirm.waitFor();
  const confirmButton = confirm.getByRole('button', { name: '确认执行', exact: true });
  assert.equal(await confirmButton.isDisabled(), true, '部分方案未勾选确认时不能执行');
  await confirm.getByLabel('我确认只执行当前能铺满的部分').check();
  await confirmButton.click();
  await dialog.getByRole('heading', { name: '一键补给已完成', exact: true }).waitFor();
  assert.equal(heroSups.length, 23);
  await page.screenshot({ path: path.join(output, 'supply-batch-desktop-result.png') });
  await dialog.getByRole('button', { name: '完成', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.getByText(/仓库 1 件 · 已装备 23 件/).waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '一键补给', exact: true }).click();
  const mobile = page.getByRole('dialog', { name: '一键补给' });
  await mobile.waitFor();
  const box = await mobile.boundingBox();
  assert.ok(box && box.width <= 390, '窄屏弹窗不超过视口宽度');
  assert.equal(
    await mobile.evaluate(element => element.scrollWidth <= element.clientWidth + 1),
    true,
    '弹窗内部不横向溢出',
  );
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(output, 'supply-batch-mobile.png') });
  await mobile.getByRole('button', { name: /乙/ }).first().click();
  await mobile.getByRole('button', { name: '下一步：属性顺序' }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(output, 'supply-batch-mobile-attrs.png') });
  await mobile.getByRole('button', { name: '下一步：补给范围' }).click();
  await mobile.getByRole('button', { name: '生成方案', exact: true }).click();
  await mobile.getByText(/共 1 个英雄/).waitFor();
  assert.equal(
    await mobile.evaluate(element => element.scrollWidth <= element.clientWidth + 1),
    true,
    '方案步骤在窄屏也不横向溢出',
  );
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(output, 'supply-batch-mobile-plan.png') });
  assert.deepEqual(errors, []);
  console.log('selftest-supply-batch-browser ok: 英雄顺序 / 属性调序 / 方案微调 / 部分确认 / 窄屏布局');
} finally {
  await browser?.close();
  await app.close();
}
