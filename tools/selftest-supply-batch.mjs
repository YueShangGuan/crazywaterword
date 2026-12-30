// 一键补给：虚拟分配、拼盘、方案校验与逐步执行（假 client，不连游戏）。
import assert from 'node:assert/strict';

const { planSupplyBatch, validateSupplyPlan } = await import('../src/supply-batch-planner.mjs');
const { createGameSupplies } = await import('../src/supplies.mjs');

const vertical = [[0, 0], [0, 1], [0, 2]];
const square = [[0, 0], [1, 0], [0, 1], [1, 1]];

const attr = (name, value = 1) => ({ name, display: '1', type: '数值', value, rating: 3 });
const row = (uid, attrs = [], cells = vertical, heroId = '', pos = null) => ({
  uid, name: '补给' + uid, shapeId: cells === square ? 102 : 101, cells, gridNum: cells.length,
  quality: 'BLUE', qualityIndex: 2, star: 5, rating: 3, attrs, heroId, pos,
});
const heroes = [
  { heroId: 'a', name: '甲', board: new Array(36).fill(null) },
  { heroId: 'b', name: '乙', board: new Array(36).fill(null) },
];
const rules = (scope, ...orders) => ({
  scope, heroes: (orders.length ? orders : [[['攻击', 10], ['防御', 10]], [['攻击', 10], ['防御', 10]]])
    .map((attributes, index) => ({ heroId: ['a', 'b'][index], attributes: attributes.map(([name, ratio]) => ({ name, ratio })) })),
});

// 上限内先轮属性；上限后的补空位不受占比限制，并标记超出。
{
  const rows = [...Array(24)].map((_, index) => row(String(1000 + index), [attr('攻击')]));
  const plan = planSupplyBatch({ rows, heroes, rules: rules('inventory', [['攻击', 0], ['防御', 1]], [['攻击', 0], ['防御', 1]]) });
  assert.equal(plan.complete, true);
  assert.equal(plan.filled, 72);
  assert.equal(plan.heroes[0].placements.length, 12, '补空位时同属性在英雄间轮流分配');
  assert.equal(plan.heroes[1].placements.length, 12);
  assert.equal(plan.heroes[0].attributes[0].over, 36, '占比为 0 仍可补满，但要标出超占比');
  assert.ok(plan.heroes.every(hero => hero.placements.every(placement => placement.overflow)), '超出上限的块会标给界面');
  assert.equal(plan.heroes[0].placements.every(placement => placement.attr === '攻击'), true);
}

// 上限轮次给后一个英雄留出同属性材料；剩余同属性再按属性顺序轮到后续属性。
{
  const rows = [
    ...[...Array(10)].map((_, index) => row(String(2000 + index), [attr('攻击')])),
    ...[...Array(20)].map((_, index) => row(String(2100 + index), [attr('防御')])),
  ];
  const plan = planSupplyBatch({ rows, heroes, rules: rules('inventory', [['攻击', 5], ['防御', 10]], [['攻击', 10], ['防御', 10]]) });
  assert.equal(plan.complete, true);
  assert.equal(plan.heroes[0].placements.filter(item => item.attr === '攻击').length, 6, '甲的上限是 18 格');
  assert.equal(plan.heroes[1].placements.filter(item => item.attr === '攻击').length, 4, '乙在甲达到上限后接着分到攻击');
  assert.equal(plan.heroes[0].filled + plan.heroes[1].filled, 72);
}

// 补空位每个英雄每轮只拿一块：属性顺序不同、同一属性材料刚好够时，也不能让前者拿空。
{
  const rows = [...Array(24)].map((_, index) => row(String(2500 + index), [attr('攻击')]));
  const plan = planSupplyBatch({
    rows, heroes, rules: rules('inventory', [['攻击', 0], ['防御', 0]], [['防御', 10], ['攻击', 0]]),
  });
  assert.equal(plan.complete, true, '两人的首选属性不同也要尽量都铺满');
  assert.equal(plan.heroes[0].filled, 36);
  assert.equal(plan.heroes[1].filled, 36);
}

// 多属性补给只归到该英雄排在更前的命中属性，不会重复占格。
{
  const rows = [row('3001', [attr('攻击'), attr('防御')]), row('3002', [attr('防御')])];
  const plan = planSupplyBatch({
    rows, heroes, rules: rules('inventory', [['防御', 10], ['攻击', 10]], [['攻击', 10], ['防御', 10]]),
  });
  assert.equal(plan.heroes[0].placements.length, 2);
  assert.equal(plan.heroes[0].placements.find(item => item.uid === '3001').attr, '防御', '按乙的顺序应先算攻击，但甲自己的顺序把防御排在前面');
  assert.equal(plan.issues.some(issue => issue.code === 'unconfigured-attribute'), false);
}

// 仅限库存包含所选英雄现有补给，不含未选英雄；所有补给才可使用未选英雄。
{
  const rows = [
    row('4001', [attr('攻击')], vertical, 'a', 0),
    row('4002', [attr('攻击')], vertical, 'b', 0),
    ...[...Array(10)].map((_, index) => row(String(4010 + index), [attr('攻击')])),
  ];
  const one = rules('inventory', [['攻击', 10]], [['攻击', 10]]);
  one.heroes = [one.heroes[0]];
  const inventory = planSupplyBatch({ rows, heroes, rules: one });
  assert.equal(inventory.filled, 33, '所选英雄身上的 1 件和 10 件仓库补给都可用');
  assert.equal(inventory.complete, false);
  assert.ok(inventory.heroes[0].placements.some(item => item.uid === '4001'));
  const all = planSupplyBatch({ rows, heroes, rules: { ...one, scope: 'all' } });
  assert.equal(all.complete, true);
  assert.equal(all.heroes[0].placements.length, 12);
  assert.ok(all.heroes[0].placements.some(item => item.uid === '4002'), '所有补给模式可以使用未选英雄的补给');
}

// 不旋转：横条无法填进竖列空区时只能保留空格，不把造型转过头。
{
  const blocks = [...Array(6)].map((_, index) => row(`500${index}`, [attr('攻击')]));
  const sideways = row('5999', [attr('攻击')], [[0, 0], [1, 0], [2, 0]]);
  const one = { scope: 'inventory', heroes: [{ heroId: 'a', attributes: [{ name: '攻击', ratio: 10 }] }] };
  const plan = planSupplyBatch({ rows: [...blocks, sideways], heroes, rules: one, budget: 5000 });
  assert.equal(plan.heroes[0].placements.length, 7, '横条的定位点仍按原造型占格，最终是否放下由棋盘决定');
  assert.ok(plan.heroes[0].placements.every(item => item.cells.length === 3));
  const partial = planSupplyBatch({ rows: [blocks[0]], heroes, rules: one });
  assert.equal(partial.complete, false);
  assert.equal(partial.emptyCells, 33);
  assert.ok(partial.issues.some(issue => issue.code === 'not-full'));
}

// 服务端接受客户端微调后的最终摆放，但仍重新校验越界、重叠、重复和范围。
{
  const rows = [row('6001', [attr('攻击')]), row('6002', [attr('防御')]), row('6003', [attr('攻击')], vertical, 'b', 0)];
  const one = { scope: 'inventory', heroes: [{ heroId: 'a', attributes: [{ name: '攻击', ratio: 10 }] }] };
  const valid = validateSupplyPlan({ rows, heroes, rules: one, plan: { heroes: [{ heroId: 'a', placements: [{ uid: '6001', pos: 0 }, { uid: '6002', pos: 3 }] }] } });
  assert.equal(valid.heroes[0].emptyCells, 30);
  assert.throws(() => validateSupplyPlan({ rows, heroes, rules: one, plan: { heroes: [{ heroId: 'a', placements: [{ uid: '6001', pos: 0 }, { uid: '6002', pos: 6 }] }] } }), /重叠/);
  assert.throws(() => validateSupplyPlan({ rows, heroes, rules: one, plan: { heroes: [{ heroId: 'a', placements: [{ uid: '6001', pos: 0 }, { uid: '6001', pos: 6 }] }] } }), /两次/);
  assert.throws(() => validateSupplyPlan({ rows, heroes, rules: one, plan: { heroes: [{ heroId: 'a', placements: [{ uid: '6003', pos: 0 }] }] } }), /仅限库存/);
  assert.throws(() => validateSupplyPlan({ rows, heroes, rules: one, plan: { heroes: [{ heroId: 'a', placements: [{ uid: '6001', pos: 34 }] }] } }), /位置无效/);
  assert.throws(() => validateSupplyPlan({ rows, heroes, rules: one, plan: { heroes: [{ heroId: 'b', placements: [] }] } }), /不一致/);
  assert.throws(() => validateSupplyPlan({ rows, heroes, rules: one, plan: { heroes: [{ heroId: 'a', placements: [{ uid: '9999', pos: 0 }] }] } }), /未知补给/);
}

// ---- 假客户端：预览不发送写请求，执行前复读，先取后放并逐件确认 ----
const enhance = {};
for (const [name, value] of Object.entries({
  attriGain_attackDamage_extra: 1, attriGain_armor_extra: 2,
})) {
  enhance[name] = value;
  enhance[value] = name;
}
const config = { tables: {
  HeroSupplyCfg: { data: [
    { id: 'atk3', name: '攻击补给', icon: 'x', quality: 'BLUE', qualityIndex: 2, star: 5, level: 1 },
    { id: 'def4', name: '防御补给', icon: 'y', quality: 'PURPLE', qualityIndex: 3, star: 5, level: 1 },
  ] },
  HeroSupplyShapeCfg: { data: [
    { shapeId: 101, name: '竖条', icon: 's1', gridIcon: 'g1', gridPos: ['0,0', '0,1', '0,2'] },
    { shapeId: 102, name: '方块', icon: 's2', gridIcon: 'g2', gridPos: ['0,0', '1,0', '0,1', '1,1'] },
  ] },
  AdditionAttrOverviewCfg: { data: [
    { id: '攻击', enhanceAttr: 'attriGain_attackDamage_extra', name: '攻击', type: '数值' },
    { id: '防御', enhanceAttr: 'attriGain_armor_extra', name: '防御', type: '数值' },
  ] },
  BattleAttrOverviewCfg: { data: [
    { id: '攻击', name: '攻击', note: '提高伤害' },
    { id: '防御', name: '防御', note: '减少受到的伤害' },
  ] },
  HeroCfg: { data: [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }] },
} };
const wire = uid => ({ low: Number(uid), high: 0, unsigned: false });
const item = (uid, supId, attrId) => ({
  uid: wire(uid), supId, shapeId: supId === 'def4' ? 102 : 101, lock: false,
  ...(attrId ? { attr: { attr: attrId, value: 1, rating: 3 } } : {}),
});
const FAKE_ATTR = { 攻击: 1, 防御: 2 };

function makeWorld({ items, placed = [] }) {
  const state = {
    supplies: items.map(({ uid, supId, attrId }) => item(uid, supId, attrId)),
    heroes: [
      { heroId: 'a', showName: '甲', star: 5, sups: [] },
      { heroId: 'b', showName: '乙', star: 5, sups: [] },
    ],
  };
  for (const entry of placed) {
    const source = items.find(entryItem => entryItem.uid === entry.uid);
    const hero = state.heroes.find(entryHero => entryHero.heroId === entry.heroId);
    hero.sups.push({ uid: wire(entry.uid), pos: entry.pos, supId: source.supId, shapeId: source.supId === 'def4' ? 102 : 101 });
  }
  const calls = [];
  const options = { failOnSend: 0, skipApply: false };
  const client = {
    protocol: { EnhanceAttr: enhance },
    async request(name) {
      calls.push(name);
      if (name === 'SuppliesRequest') return { Supply: state.supplies };
      if (name === 'AllHeroRequest') return { heroes: state.heroes };
      throw Error('未声明的读取 ' + name);
    },
    async sendWatch(name, body) {
      calls.push([name, body]);
      const sends = calls.filter(call => Array.isArray(call)).length;
      if (options.failOnSend && sends === options.failOnSend) throw Error('模拟服务端拒绝');
      if (options.skipApply) return { sent: 1, name };
      const hero = state.heroes.find(entry => entry.heroId === body.heroId);
      if (!hero) throw Error('找不到英雄');
      if (name === 'PutOnSupplyRequest') {
        if (state.heroes.some(entry => entry.sups.some(sup => sup.uid.low === body.uid.low))) throw Error('补给仍被装备');
        const source = state.supplies.find(entry => entry.uid.low === body.uid.low);
        hero.sups.push({ uid: source.uid, pos: body.pos, supId: source.supId, shapeId: source.shapeId });
      } else if (name === 'TakeOffSupplyRequest') {
        const index = hero.sups.findIndex(sup => sup.uid.low === body.uid.low);
        if (index < 0) throw Error('英雄身上没有这件补给');
        hero.sups.splice(index, 1);
      } else {
        throw Error('未声明的写入 ' + name);
      }
      return { sent: 1, name };
    },
  };
  return { state, calls, client, options };
}

const internal = () => {};
const direct = work => work();
const services = world => createGameSupplies(world.client, { config });
const uidList = count => [...Array(count)].map((_, index) => String(7000 + index));
const oneRule = (scope = 'inventory', ratio = 10) => ({
  scope, heroes: [{ heroId: 'a', attributes: [{ name: '攻击', ratio }] }],
});
const entries = ids => ids.map(uid => ({ uid, supId: 'atk3', attrId: 1 }));
const asPlan = (preview, scope = 'inventory') => ({
  heroes: preview.plan.heroes.map(hero => ({
    heroId: hero.heroId,
    placements: hero.placements.map(placement => ({ uid: placement.uid, pos: placement.pos })),
  })),
});

// 库存模式不碰未选英雄；所有补给模式会取下被采用的补给。
{
  const world = makeWorld({ items: [...entries(uidList(11)), { uid: '9001', supId: 'atk3', attrId: 1 }], placed: [{ heroId: 'b', uid: '9001', pos: 0 }] });
  const service = services(world);
  const before = world.calls.filter(call => Array.isArray(call)).length;
  const inventory = await service.preview(oneRule(), direct, internal);
  assert.equal(world.calls.filter(call => Array.isArray(call)).length, before, '预览不能发送写请求');
  assert.equal(inventory.plan.complete, false, '库存模式只有 11 件未装备补给');
  assert.equal(inventory.snapshot.fingerprint.length, 64);
  const all = await service.preview(oneRule('all'), direct, internal);
  assert.equal(all.plan.complete, true);
  assert.ok(all.plan.heroes[0].placements.some(item => item.uid === '9001'));
  const executed = await service.execute({
    fingerprint: all.snapshot.fingerprint, rules: oneRule('all'), plan: asPlan(all), allowPartial: false,
  }, direct, internal);
  assert.equal(executed.ok, true);
  assert.equal(executed.total, 13, '先取下未选英雄的一件，再放上 12 件');
  assert.equal(executed.steps[0].kind, 'off');
  assert.deepEqual(executed.steps.slice(1).map(step => step.kind), new Array(12).fill('on'));
  assert.equal(executed.view.heroes.find(hero => hero.heroId === 'b').occupied, 0, '未选英雄的位置留空');
  assert.equal(executed.view.heroes.find(hero => hero.heroId === 'a').occupied, 36);
  assert.equal(world.calls.some(call => Array.isArray(call) && call[0] === 'TakeOffAllSupplyRequest'), false, '不能整盘取下未选英雄');
  assert.equal(world.state.heroes.find(hero => hero.heroId === 'b').sups.length, 0);
}

// 过期指纹、部分方案未确认都在任何写入前拒绝。
{
  const world = makeWorld({ items: entries(uidList(11)) });
  const service = services(world);
  const partial = await service.preview(oneRule(), direct, internal);
  await assert.rejects(service.execute({
    fingerprint: partial.snapshot.fingerprint, rules: oneRule(), plan: asPlan(partial), allowPartial: false,
  }, direct, internal), /没有铺满/);
  assert.equal(world.calls.filter(call => Array.isArray(call)).length, 0);
  await assert.rejects(service.execute({
    fingerprint: '0'.repeat(64), rules: oneRule(), plan: asPlan(partial), allowPartial: true,
  }, direct, internal), error => error.code === 'supply-batch-stale' && error.status === 409);
  assert.equal(world.calls.filter(call => Array.isArray(call)).length, 0);
  const accepted = await service.execute({
    fingerprint: partial.snapshot.fingerprint, rules: oneRule(), plan: asPlan(partial), allowPartial: true,
  }, direct, internal);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.completed, 11);
  assert.equal(accepted.view.heroes.find(hero => hero.heroId === 'a').occupied, 33);
}

// 真正进入账号队列后才复读；排队期间补给发生变化同样不能落地旧方案。
{
  const world = makeWorld({ items: entries(uidList(12)) });
  const service = services(world);
  const preview = await service.preview(oneRule(), direct, internal);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const pending = service.execute({
    fingerprint: preview.snapshot.fingerprint, rules: oneRule(), plan: asPlan(preview), allowPartial: false,
  }, work => gate.then(work), internal);
  world.state.supplies.push(item('8999', 'atk3', 1));
  release();
  await assert.rejects(pending, error => error.code === 'supply-batch-stale' && error.status === 409);
  assert.equal(world.calls.filter(call => Array.isArray(call)).length, 0);
}

// 第二件写入被拒绝时立即停止；已经确认的取下不回滚，也不继续发送后续摆放。
{
  const world = makeWorld({
    items: [...entries(uidList(12)), { uid: '7099', supId: 'def4', attrId: 2 }],
    placed: [{ heroId: 'a', uid: '7099', pos: 0 }],
  });
  world.options.failOnSend = 2;
  const service = services(world);
  const preview = await service.preview(oneRule(), direct, internal);
  const moves = preview.plan.heroes[0].placements.filter(item => !(item.uid === '7000' && item.pos === 0));
  assert.ok(moves.length > 0);
  const report = await service.execute({
    fingerprint: preview.snapshot.fingerprint, rules: oneRule(), plan: asPlan(preview), allowPartial: false,
  }, direct, internal);
  assert.equal(report.ok, false);
  assert.equal(report.stopped, 'send');
  assert.equal(report.completed, 1);
  assert.equal(report.steps[1].ok, false);
  assert.equal(world.calls.filter(call => Array.isArray(call)).length, 2, '出错后不再发送后续请求');
  assert.equal(world.state.heroes.find(hero => hero.heroId === 'a').sups.length, 0, '第一件取下已经生效，不回滚');
}

// 发送后服务端状态没有变化，读取核对失败即停止，不能继续其后操作。
{
  const world = makeWorld({ items: entries(uidList(12)), placed: [{ heroId: 'a', uid: '7000', pos: 0 }] });
  world.options.skipApply = true;
  const service = services(world);
  const preview = await service.preview(oneRule(), direct, internal);
  const report = await service.execute({
    fingerprint: preview.snapshot.fingerprint, rules: oneRule(), plan: asPlan(preview), allowPartial: false,
  }, direct, internal);
  assert.equal(report.ok, false);
  assert.equal(report.stopped, 'confirm');
  assert.equal(report.completed, 0);
  assert.equal(world.calls.filter(call => Array.isArray(call)).length, 1);
}

// 方案没有有效改动时应在发送前拒绝。
{
  const world = makeWorld({ items: entries(uidList(12)) });
  const service = services(world);
  const first = await service.preview(oneRule(), direct, internal);
  const hero = world.state.heroes.find(entry => entry.heroId === 'a');
  hero.sups = first.plan.heroes[0].placements.map(placement => ({
    uid: wire(placement.uid), pos: placement.pos, supId: 'atk3', shapeId: 101,
  }));
  const preview = await service.preview(oneRule(), direct, internal);
  await assert.rejects(service.execute({
    fingerprint: preview.snapshot.fingerprint, rules: oneRule(), plan: asPlan(preview), allowPartial: false,
  }, direct, internal), /没有需要执行的改动/);
  assert.equal(world.calls.filter(call => Array.isArray(call)).length, 0);
}

console.log('selftest-supply-batch ok: 排序 / 占比 / 补满 / 范围 / 校验 / 队列内复读 / 逐步确认 / 失败即停');
