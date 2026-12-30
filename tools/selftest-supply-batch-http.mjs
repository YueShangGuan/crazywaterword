// 一键补给 HTTP 接线：只读预览、确认门槛、部分方案与队列内过期检查（假 client）。
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-supply-batch-http-'));
process.env.CW_DATA_DIR = directory;
process.env.CW_CONFIG_PACK = path.join(directory, 'config.json');
process.env.CW_RESOURCE_DIR = path.join(directory, 'resources');
process.env.CW_RESOURCE_AUTO_UPDATE = '0';

const items = [...Array(11)].map((_, index) => ({
  id: 'atk3', name: '攻击补给', icon: 'attack', quality: 'BLUE', qualityIndex: 2, star: 5, level: 1,
}));
items.push({ id: 'def4', name: '防御补给', icon: 'defense', quality: 'PURPLE', qualityIndex: 3, star: 5, level: 1 });
fs.writeFileSync(process.env.CW_CONFIG_PACK, JSON.stringify([
  [0, 'HeroSupplyCfg', { data: items }],
  [1, 'HeroSupplyShapeCfg', { data: [
    { shapeId: 101, name: '竖条', itemIcon: 's1', gridIcon: 'g1', gridNum: 3, gridPos: ['0,0', '0,1', '0,2'] },
    { shapeId: 102, name: '方块', itemIcon: 's2', gridIcon: 'g2', gridNum: 4, gridPos: ['0,0', '1,0', '0,1', '1,1'] },
  ] }],
  [2, 'AdditionAttrOverviewCfg', { data: [
    { id: '攻击', enhanceAttr: 'attriGain_attackDamage_extra', name: '攻击', type: '数值' },
    { id: '防御', enhanceAttr: 'attriGain_armor_extra', name: '防御', type: '数值' },
  ] }],
  [3, 'BattleAttrOverviewCfg', { data: [
    { id: '攻击', name: '攻击', note: '提高造成的伤害' },
    { id: '防御', name: '防御', note: '减少受到的伤害' },
  ] }],
  [4, 'HeroCfg', { data: [{ id: 'A', name: '甲' }, { id: 'B', name: '乙' }] }],
]));

const { saveStore } = await import('../src/accounts.mjs');
const { createConsole } = await import('../src/server.mjs');
const account = 'batch-a';
saveStore({
  activeId: account,
  accounts: [{ id: account, label: account, url: 'ws://fixture.invalid', login: {}, automation: { enabled: false, autoStart: false } }],
});

const enumTable = {};
for (const [name, value] of Object.entries({ attriGain_attackDamage_extra: 1, attriGain_armor_extra: 2 })) {
  enumTable[name] = value;
  enumTable[value] = name;
}
const wire = uid => ({ low: Number(uid), high: 0, unsigned: false });
const state = {
  supplies: [...Array(11)].map((_, index) => ({
    uid: wire(1000 + index), supId: 'atk3', shapeId: 101,
    attr: { attr: 1, value: 1, rating: 3 }, lock: false,
  })),
  heroSups: [],
};
const calls = [];
const client = Object.assign(new EventEmitter(), {
  connected: true,
  protocol: { EnhanceAttr: enumTable },
  snapshot: () => ({ state: 'READY', connected: true }),
  stop() { this.connected = false; },
  async request(name) {
    calls.push(['request', name]);
    if (name === 'SuppliesRequest') return { Supply: state.supplies };
    if (name === 'AllHeroRequest') {
      return { heroes: [
        { heroId: 'A', showName: '甲', star: 5, sups: state.heroSups.filter(entry => entry.heroId === 'A').map(({ heroId: _, ...entry }) => entry) },
        { heroId: 'B', showName: '乙', star: 5, sups: [] },
      ] };
    }
    throw Error('未声明的请求 ' + name);
  },
  async sendWatch(name, body) {
    calls.push(['send', name, body]);
    const index = state.heroSups.findIndex(entry => entry.heroId === body.heroId && entry.uid.low === body.uid.low);
    const allIndex = state.heroSups.findIndex(entry => entry.uid.low === body.uid.low);
    if (name === 'TakeOffSupplyRequest') {
      if (index < 0) throw Error('没有这件补给');
      state.heroSups.splice(index, 1);
    } else if (name === 'PutOnSupplyRequest') {
      if (allIndex >= 0) throw Error('补给已经装备');
      const source = state.supplies.find(entry => entry.uid.low === body.uid.low);
      state.heroSups.push({ heroId: body.heroId, pos: body.pos, uid: source.uid, supId: source.supId, shapeId: source.shapeId, attr: source.attr });
    } else {
      throw Error('未声明的写请求 ' + name);
    }
    return { sent: 1, name };
  },
});

const app = createConsole({ port: 0, protocol: {} });
const base = await app.listen();
const session = app.sessions.get(account);
session.player = { playerId: '1', nickname: '船长', worldId: 3, scenarioId: 1, guildId: 1 };
session.client = client;

const get = async route => {
  const response = await fetch(`${base}${route}?account=${account}`);
  const body = await response.json();
  if (!response.ok) throw Error(body.error);
  return body;
};
const post = async (route, body) => {
  const response = await fetch(`${base}${route}?account=${account}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: response.status, value: await response.json() };
};
const writes = () => calls.filter(call => Array.isArray(call) && call[0] === 'send');

try {
  const view = await get('/api/supplies');
  assert.equal(view.rows.length, 11);
  assert.match(view.fingerprint, /^[0-9a-f]{64}$/);
  assert.deepEqual(view.attrCatalog.map(entry => entry.name), ['攻击'], '属性目录只列出当前补给实际携带的额外属性');
  assert.equal(view.heroes[0].avatar, '', '测试环境没有美术索引时退回姓名首字，不阻断补给');
  assert.equal(writes().length, 0);

  const rules = {
    scope: 'inventory',
    heroes: [{ heroId: 'A', attributes: [{ name: '攻击', ratio: 10 }, { name: '防御', ratio: 10 }] }],
  };
  const planned = await post('/api/supplies/batch/plan', rules);
  assert.equal(planned.status, 200, '预览不要求 confirm');
  assert.equal(planned.value.plan.complete, false);
  assert.equal(planned.value.plan.filled, 33);
  assert.equal(writes().length, 0, '预览只读取');
  const plan = {
    heroes: planned.value.plan.heroes.map(hero => ({
      heroId: hero.heroId,
      placements: hero.placements.map(({ uid, pos }) => ({ uid, pos })),
    })),
  };
  const payload = { fingerprint: planned.value.snapshot.fingerprint, rules, plan };

  const missingConfirm = await post('/api/supplies/batch/execute', payload);
  assert.equal(missingConfirm.status, 400);
  assert.match(missingConfirm.value.error, /确认/);
  assert.equal(writes().length, 0);

  const noPartial = await post('/api/supplies/batch/execute', { ...payload, confirm: true });
  assert.equal(noPartial.status, 400);
  assert.match(noPartial.value.error, /没有铺满/);
  assert.equal(writes().length, 0);

  const accepted = await post('/api/supplies/batch/execute', { ...payload, confirm: true, allowPartial: true });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.value.ok, true);
  assert.equal(accepted.value.completed, 11);
  assert.equal(writes().filter(call => call[1] === 'PutOnSupplyRequest').length, 11);
  assert.equal(writes().filter(call => call[1] === 'TakeOffAllSupplyRequest').length, 0);
  assert.equal(state.heroSups.length, 11, 'HTTP 请求的摆放已经落到测试账号状态');

  calls.length = 0;
  const stale = await post('/api/supplies/batch/execute', { ...payload, confirm: true, allowPartial: true });
  assert.equal(stale.status, 409);
  assert.equal(stale.value.code, 'supply-batch-stale');
  assert.match(stale.value.error, /重新读取/);
  assert.equal(writes().length, 0, '方案过期时不能再写入');

  const fresh = await post('/api/supplies/batch/plan', rules);
  const freshPlan = {
    heroes: fresh.value.plan.heroes.map(hero => ({
      heroId: hero.heroId, placements: hero.placements.map(({ uid, pos }) => ({ uid, pos })),
    })),
  };
  const noop = await post('/api/supplies/batch/execute', {
    fingerprint: fresh.value.snapshot.fingerprint, rules, plan: freshPlan, confirm: true, allowPartial: true,
  });
  assert.equal(noop.status, 400);
  assert.match(noop.value.error, /没有需要执行的改动/);
  assert.equal(writes().length, 0);
} finally {
  await app.close();
}

console.log('selftest-supply-batch-http ok: 只读预览 / 确认与部分确认 / 执行接线 / 过期拒绝 / 无改动拒绝');
