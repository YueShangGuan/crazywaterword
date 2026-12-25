// 补给：造型、属性、穿戴归属与英雄 6×6 补给盘（假 client，不连游戏）。
import assert from 'node:assert/strict';

const { createGameSupplies, SUPPLY_BOARD_CELLS } = await import('../src/supplies.mjs');

const enumOf = entries => {
  const table = {};
  for (const [name, value] of Object.entries(entries)) {
    table[name] = value;
    table[value] = name;
  }
  return table;
};

const config = {
  tables: {
    HeroSupplyCfg: { data: [
      { id: '蓝4格补给1', name: '稀有·5星随机补给', icon: 'supply_random4_1', quality: 'BLUE', qualityIndex: 2, level: 1, star: 5,
        baseAttrs: [['最终生命', 10000], ['最终攻击', 300], ['最终法强', 300]] },
      { id: '红3格补给1', name: '超凡·5星随机补给·3格', icon: 'supply_random3_4', quality: 'RED', qualityIndex: 5, level: 11, star: 5,
        baseAttrs: [['最终生命', 600000]] },
    ] },
    HeroSupplyShapeCfg: { data: [
      { shapeId: 101, name: '匕首', icon: 'sup_101', gridIcon: 'icon_shape001', gridNum: 4, itemIcon: 'item_sup_101',
        gridPos: ['0,0', '1,0', '2,0', '3,0'] },
      { shapeId: 105, name: '耳机', icon: 'sup_105', gridIcon: 'icon_shape005', gridNum: 4, itemIcon: 'item_sup_105',
        gridPos: ['0,0', '0,1', '0,2', '1,1'] },
      { shapeId: 420, name: '恶魔手雷', icon: 'sup_420', gridIcon: 'icon_shape020', gridNum: 3, itemIcon: 'item_sup_420',
        gridPos: ['0,0', '1,0', '2,0'] },
    ] },
    AdditionAttrOverviewCfg: { data: [
      { id: '最终生命', enhanceAttr: 'attriGain_healthPoint_extra', name: '额外生命', type: '数值' },
      { id: '最终攻击', enhanceAttr: 'attriGain_attackDamage_extra', name: '额外攻击', type: '数值' },
      { id: '最终法强', enhanceAttr: 'attriGain_abilityPower_extra', name: '额外技能强度', type: '数值' },
      { id: '攻击百分比', enhanceAttr: 'attriGain_attackDamage_ratio', name: '攻击', type: '百分比' },
    ] },
    BattleAttrOverviewCfg: { data: [
      { id: '攻击', name: '攻击', note: '提高普攻造成的伤害' },
      { id: '威仪', name: '威慑',
        note: '与玩家战斗时，受到此属性低于自身的英雄造成的伤害降低，在敌人此属性为0时达到最大值{1}' },
    ] },
    HeroCfg: { data: [{ id: '兰博', name: '兰博' }] },
  },
};

const enhance = enumOf({
  attriGain_healthPoint_extra: 1,
  attriGain_attackDamage_extra: 2,
  attriGain_abilityPower_extra: 3,
  attriGain_attackDamage_ratio: 5,
});

const idle = {
  uid: { low: 1001, high: 0, unsigned: false },
  supId: '蓝4格补给1', shapeId: 101,
  attr: { attr: 5, value: 0.048, rating: 2 }, lock: true,
};
const placed = {
  uid: { low: 1002, high: 0, unsigned: false },
  supId: '红3格补给1', shapeId: 420,
  attr: { attr: 5, value: 0.1, rating: 4 }, lock: false,
};
const cable = {
  uid: { low: 1003, high: 0, unsigned: false },
  supId: '蓝4格补给1', shapeId: 105,
};

const calls = [];
const sameUid = (wire, uid) => wire?.low === uid.low && wire?.high === uid.high;
function makeClient({ supplies = [idle, placed, cable], heroes = [{
  heroId: '兰博', showName: '舰长', star: 3,
  sups: [{ pos: 8, uid: placed.uid, supId: placed.supId, shapeId: placed.shapeId, attr: placed.attr }],
}], skip = false, failOn = '' } = {}) {
  const state = structuredClone({ supplies, heroes });
  return {
    protocol: { EnhanceAttr: enhance },
    async request(name) {
      calls.push(name);
      if (name === 'SuppliesRequest') return { Supply: state.supplies };
      if (name === 'AllHeroRequest') return { heroes: state.heroes };
      throw Error('未声明的请求 ' + name);
    },
    async sendWatch(name, body) {
      calls.push(['send', name, body]);
      if (failOn === name) throw Error('server prompt: 测试拒绝');
      if (skip) return { sent: 1, name };
      const hero = state.heroes.find(item => item.heroId === body.heroId);
      if (!hero) throw Error('测试 Client 没有这个英雄');
      if (name === 'PutOnSupplyRequest') {
        const source = state.supplies.find(item => sameUid(body.uid, item.uid));
        if (!source) throw Error('测试 Client 没有这件补给');
        hero.sups ??= [];
        hero.sups.push({
          pos: body.pos, uid: source.uid, supId: source.supId, shapeId: source.shapeId,
          ...(source.attr ? { attr: source.attr } : {}),
        });
      } else if (name === 'TakeOffSupplyRequest') {
        hero.sups = (hero.sups ?? []).filter(item => !sameUid(body.uid, item.uid));
      } else if (name === 'TakeOffAllSupplyRequest') {
        hero.sups = [];
      } else {
        throw Error('未声明的写请求 ' + name);
      }
      return { sent: 1, name };
    },
  };
}

const current = () => {};
const schedule = work => work();

calls.length = 0;
const supplies = createGameSupplies(makeClient(), { config });
const view = await supplies.read(schedule, current);
assert.deepEqual(calls, ['SuppliesRequest', 'AllHeroRequest']);
assert.equal(view.hint, '');
assert.equal(view.attrNotes['攻击'], '提高普攻造成的伤害', '带出官方属性说明');
assert.match(view.attrNotes['威慑'], /威慑÷\(威慑\+7500\)×100%/, '说明占位符换算成公式');
assert.equal(view.rows.length, 3, '仓库和棋盘上的补给都要出现');

const [dagger, grenade, earphone] = view.rows;
assert.equal(dagger.name, '匕首', '名字取自造型配置');
assert.equal(dagger.templateName, '稀有·5星随机补给');
assert.equal(dagger.shapeName, '匕首');
assert.equal(dagger.gridIcon, 'icon_shape001', '保留造型分组 ID 供形状筛选');
assert.equal(dagger.gridNum, 4);
assert.deepEqual(dagger.cells, [[0, 0], [1, 0], [2, 0], [3, 0]], '造型坐标保持原样，不做旋转');
assert.equal(dagger.quality, 'BLUE');
assert.equal(dagger.star, 5);
assert.equal(dagger.locked, true);
assert.equal(dagger.heroId, '');
assert.equal(dagger.pos, null);
assert.deepEqual(dagger.baseAttrs.map(attr => [attr.name, attr.display]),
  [['额外生命', '10000'], ['额外攻击', '300'], ['额外技能强度', '300']]);
assert.deepEqual(dagger.attrs.map(attr => [attr.name, attr.display, attr.letter]),
  [['攻击', '4.80%', 'B']]);
assert.equal(dagger.ratingLetter, 'B');

assert.equal(grenade.name, '恶魔手雷');
assert.equal(grenade.gridNum, 3);
assert.equal(grenade.quality, 'RED');
assert.equal(grenade.heroId, '兰博');
assert.equal(grenade.heroName, '舰长', '穿戴英雄优先显示角色名');
assert.equal(grenade.pos, 8);
assert.equal(grenade.ratingLetter, 'S');
assert.equal(grenade.locked, false);

assert.deepEqual(earphone.cells, [[0, 0], [0, 1], [0, 2], [1, 1]]);
assert.equal(earphone.attrs.length, 0, '没有额外属性时返回空列表');

assert.equal(view.heroes.length, 1);
const [lanbo] = view.heroes;
assert.equal(lanbo.heroId, '兰博');
assert.equal(lanbo.name, '舰长');
assert.equal(lanbo.occupied, 3);
assert.equal(lanbo.board.length, SUPPLY_BOARD_CELLS);
assert.deepEqual(lanbo.board.slice(8, 11), ['1002', '1002', '1002'], 'pos = y * 6 + x');
assert.equal(lanbo.board.filter(Boolean).length, 3);

// 英雄棋盘上有、但仓库列表尚未同步的补给也要列出来，避免整盘缺一块。
const fallback = createGameSupplies(makeClient({
  supplies: [idle],
  heroes: [{ heroId: '兰博', showName: '舰长', sups: [
    { pos: 8, uid: placed.uid, supId: placed.supId, shapeId: placed.shapeId, attr: placed.attr },
  ] }],
}), { config });
const merged = await fallback.read(schedule, current);
const onBoard = merged.rows.find(row => row.uid === '1002');
assert.equal(onBoard?.name, '恶魔手雷');
assert.equal(onBoard?.heroId, '兰博');
assert.equal(merged.heroes[0].occupied, 3);

// 协议里同一件补给出现在两个英雄、位置重叠、越界都要报错。
const duplicate = createGameSupplies(makeClient({
  heroes: [
    { heroId: '兰博', sups: [{ pos: 8, uid: placed.uid, shapeId: 420 }] },
    { heroId: '米娅', sups: [{ pos: 8, uid: placed.uid, shapeId: 420 }] },
  ],
}), { config });
await assert.rejects(duplicate.read(schedule, current), /被记到两个英雄名下/);

const overlap = createGameSupplies(makeClient({
  heroes: [{ heroId: '兰博', sups: [
    { pos: 8, uid: placed.uid, shapeId: 420 },
    { pos: 9, uid: cable.uid, shapeId: 420 },
  ] }],
}), { config });
await assert.rejects(overlap.read(schedule, current), /英雄补给位置重叠/);

const outside = createGameSupplies(makeClient({
  heroes: [{ heroId: '兰博', sups: [{ pos: 22, uid: placed.uid, shapeId: 420 }] }],
}), { config });
await assert.rejects(outside.read(schedule, current), /英雄补给位置超出棋盘/);

const missingShape = createGameSupplies(makeClient({
  supplies: [idle],
  heroes: [{ heroId: '兰博', sups: [{ pos: 0, uid: placed.uid, shapeId: 999 }] }],
}), { config });
await assert.rejects(missingShape.read(schedule, current), /缺少补给造型配置/);

const badWarehouse = createGameSupplies(makeClient({ supplies: [placed, placed] }), { config });
await assert.rejects(badWarehouse.read(schedule, current), /补给仓库中存在重复条目/);

const unreadable = createGameSupplies({
  protocol: { EnhanceAttr: enhance },
  async request(name) { return name === 'SuppliesRequest' ? {} : { heroes: [] }; },
}, { config });
await assert.rejects(unreadable.read(schedule, current), /未能读取补给仓库/);

// ---- 摆放 / 取下 ----
const sent = name => calls.filter(call => Array.isArray(call) && call[1] === name);

calls.length = 0;
const placedClient = makeClient();
const placing = createGameSupplies(placedClient, { config });
const afterPlace = await placing.place({ uid: '1001', heroId: '兰博', pos: 0 }, schedule, current);
assert.equal(sent('PutOnSupplyRequest').length, 1, '摆放只发送一次 PutOnSupplyRequest');
assert.deepEqual(sent('PutOnSupplyRequest')[0][2], {
  heroId: '兰博', uid: { low: 1001, high: 0, unsigned: false }, pos: 0,
}, 'uid 以 int64 形式传，位置使用棋盘索引');
assert.deepEqual(calls.map(call => Array.isArray(call) ? call[1] : call),
  ['SuppliesRequest', 'AllHeroRequest', 'PutOnSupplyRequest', 'SuppliesRequest', 'AllHeroRequest'],
  '发送前后都读取仓库与英雄，确认摆放结果');
const placedDagger = afterPlace.rows.find(row => row.uid === '1001');
assert.equal(placedDagger.heroId, '兰博');
assert.equal(placedDagger.heroName, '舰长');
assert.equal(placedDagger.pos, 0);
assert.equal(afterPlace.heroes[0].occupied, 7);
assert.deepEqual(afterPlace.heroes[0].board.slice(0, 4), ['1001', '1001', '1001', '1001']);
assert.deepEqual(afterPlace.heroes[0].board.slice(8, 11), ['1002', '1002', '1002']);

const takeOff = async (client, input) => createGameSupplies(client, { config }).takeOff(input, schedule, current);
calls.length = 0;
const afterTakeOff = await takeOff(makeClient(), { heroId: '兰博', uid: '1002' });
assert.equal(sent('TakeOffSupplyRequest').length, 1, '取下只发送一次 TakeOffSupplyRequest');
assert.deepEqual(sent('TakeOffSupplyRequest')[0][2], {
  heroId: '兰博', uid: { low: 1002, high: 0, unsigned: false },
});
const offGrenade = afterTakeOff.rows.find(row => row.uid === '1002');
assert.equal(offGrenade.heroId, '');
assert.equal(offGrenade.heroName, '');
assert.equal(offGrenade.pos, null);
assert.equal(afterTakeOff.heroes[0].occupied, 0);
assert.ok(afterTakeOff.heroes[0].board.every(uid => uid === null));

calls.length = 0;
const afterTakeOffAll = await createGameSupplies(makeClient(), { config })
  .takeOffAll({ heroId: '兰博' }, schedule, current);
assert.equal(sent('TakeOffAllSupplyRequest').length, 1, '全部取下只发送一次 TakeOffAllSupplyRequest');
assert.deepEqual(sent('TakeOffAllSupplyRequest')[0][2], { heroId: '兰博' });
assert.equal(afterTakeOffAll.heroes[0].occupied, 0);
assert.equal(afterTakeOffAll.rows.find(row => row.uid === '1002').heroId, '');

// 发送前校验：位置越界、重叠、目标已装备、补给/英雄不存在，都要在发送前拒绝。
const refused = async (input, pattern, options) => {
  calls.length = 0;
  const client = makeClient(options);
  await assert.rejects(
    createGameSupplies(client, { config }).place(input, schedule, current),
    pattern,
  );
  assert.equal(calls.filter(Array.isArray).length, 0, '拒绝时不发送写请求');
};
await refused({ uid: '1001', heroId: '兰博', pos: 4 }, /超出棋盘/);
await refused({ uid: '1001', heroId: '兰博', pos: 8 }, /与已有补给重叠/);
await refused({ uid: '1002', heroId: '兰博', pos: 0 }, /已装备在舰长身上/);
await refused({ uid: '9999', heroId: '兰博', pos: 0 }, /找不到这件补给/);
await refused({ uid: '1001', heroId: '不存在', pos: 0 }, /找不到要摆放的英雄/);
await assert.rejects(placing.place({ uid: '', heroId: '兰博', pos: 0 }, schedule, current), /请选择要摆放的补给/);
await assert.rejects(placing.place({ uid: '1001', heroId: '', pos: 0 }, schedule, current), /请选择要摆放到的英雄/);
await assert.rejects(placing.place({ uid: '1001', heroId: '兰博', pos: 36 }, schedule, current), /摆放位置无效/);
await assert.rejects(placing.place({ uid: '1001', heroId: '兰博', pos: '0' }, schedule, current), /摆放位置无效/);

// 回读没有看到变化时不能当成成功。
await assert.rejects(
  createGameSupplies(makeClient({ skip: true }), { config }).place({ uid: '1001', heroId: '兰博', pos: 0 }, schedule, current),
  /服务端未确认摆放/,
);
await assert.rejects(
  createGameSupplies(makeClient({ skip: true }), { config }).takeOff({ heroId: '兰博', uid: '1002' }, schedule, current),
  /服务端未确认取下/,
);
await assert.rejects(
  createGameSupplies(makeClient({ skip: true }), { config }).takeOffAll({ heroId: '兰博' }, schedule, current),
  /服务端未确认全部取下/,
);
await assert.rejects(
  createGameSupplies(makeClient({ failOn: 'PutOnSupplyRequest' }), { config }).place({ uid: '1001', heroId: '兰博', pos: 0 }, schedule, current),
  /测试拒绝/,
);

// 取下同样先读取确认归属，再发送。
calls.length = 0;
await assert.rejects(
  createGameSupplies(makeClient(), { config }).takeOff({ heroId: '兰博', uid: '1001' }, schedule, current),
  /没有装备在英雄身上/,
);
assert.equal(calls.filter(Array.isArray).length, 0);
await assert.rejects(takeOff(makeClient(), { heroId: '米娅', uid: '1002' }), /不属于该英雄/);
await assert.rejects(takeOff(makeClient(), { heroId: '兰博', uid: '9999' }), /找不到这件补给/);
await assert.rejects(
  createGameSupplies(makeClient({ heroes: [
    { heroId: '兰博', showName: '舰长', sups: [] },
  ] }), { config }).takeOffAll({ heroId: '兰博' }, schedule, current),
  /没有已摆放的补给/,
);
await assert.rejects(takeOff(makeClient(), { heroId: '', uid: '1002' }), /请选择补给所属的英雄/);

console.log('selftest-supplies ok: 造型 / 属性 / 归属 / 6×6 棋盘 / 摆放取下 / 边界校验');
