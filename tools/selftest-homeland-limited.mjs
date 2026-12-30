import assert from 'node:assert/strict';
import { createHomelandHarness, homelandTables } from './fixtures/homeland-console.mjs';

const h = await createHomelandHarness();
const { quoteHomelandOrder, liveLimitedOrders } = await import('../src/homeland-limited.mjs');
const { readHomeland, runHomeland, homelandNextCheck } = await import('../src/homeland.mjs');
const { defaultSettings, validateSettings, importAutomationSettings, SETTINGS_FORMAT, SETTINGS_SCHEMA_VERSION } = await import('../src/automation-settings.mjs');
let passed = 0;
async function test(name, body) { await body(); passed++; console.log('通过：' + name); }
const cloneConfig = () => ({ ...h.config, tables: structuredClone(h.config.tables) });
const stateOf = ({ producer = '钩1', left = -1, cd = 0, req = ['鱼3', 1], count = 1, expire = 0,
  cells = 4, extra = [], warehouse = [] } = {}) => {
  const state = { now: 100, warehouse, warehouseCapacity: 5, stamina: 100,
    cells: Array.from({ length: cells }, (_, cellId) => ({ cellId, state: 2, piece: null })) };
  if (producer) state.cells[0].piece = { uid: 1, id: producer, produceLeft: left, produceCdTs: cd };
  for (const piece of extra) {
    const cell = state.cells.find(row => row.state === 2 && !row.piece);
    cell.piece = { uid: cell.cellId + 20, id: piece, produceLeft: 0, produceCdTs: 0 };
  }
  state.emptyCells = state.cells.filter(cell => cell.state === 2 && !cell.piece).length;
  state.orders = [{ slot: 0, orderId: 1, orderType: 1, expireTs: expire, reqs: [{ pieceCfgId: req[0], count: req[1] }] }];
  return state;
};
function limitedFixture(order, stamina = 4) {
  const f = h.fixture();
  f.state.cells = [0, 1, 2, 3].map(cellId => ({ cellId, state: 2,
    ...(cellId === 0 ? { piece: { uid: 100, pieceCfgId: '钩1', produceLeft: -1 } } : {}) }));
  f.state.warehouse = [];
  f.state.stamina = stamina;
  f.state.orders = [{ slot: 0, orderId: 1, orderType: 1, expireTs: 0, reqs: [{ pieceCfgId: '鱼3', count: 1 }], ...order }];
  Object.assign(f.settings.homeland, { enabled: true, limitedOrders: true, reserveStamina: 4 });
  return f;
}
try {
  await test('限时订单保障体力覆盖最坏随机产物，现货交付无需体力', async () => {
    const state = stateOf();
    const quote = quoteHomelandOrder(h.config, state, state.orders[0]);
    assert.equal(quote.status, 'affordable'); assert.equal(quote.requiredStamina, 4);
    assert.deepEqual(quote.first, { kind: 'produceOrders', body: { cellId: 0 } });
    const protobufDeadline = stateOf(); protobufDeadline.orders[0].expireTs = { low: 200, high: 0, unsigned: true };
    assert.equal(liveLimitedOrders(protobufDeadline).length, 1);
    assert.equal(quoteHomelandOrder(h.config, protobufDeadline, protobufDeadline.orders[0]).status, 'affordable');
    protobufDeadline.orders[0].expireTs = { low: 90, high: 0, unsigned: true };
    assert.equal(liveLimitedOrders(protobufDeadline).length, 0);
    const ready = stateOf(); ready.cells[0].piece = null; ready.cells[1].piece = { uid: 2, id: '鱼3', produceLeft: 0, produceCdTs: 0 };
    ready.emptyCells = 2;
    const free = quoteHomelandOrder(h.config, ready, ready.orders[0]);
    assert.equal(free.status, 'affordable'); assert.equal(free.requiredStamina, 0);
    assert.deepEqual(free.first, { kind: 'submitOrders', body: { slot: 0 } });
  });

  await test('有界搜索不能证明时跳过，出现不可用副产物也不冒充保证足够', async () => {
    const state = stateOf();
    const capped = quoteHomelandOrder(h.config, state, state.orders[0], { maxNodes: 0 });
    assert.equal(capped.status, 'limited'); assert.equal(capped.requiredStamina, null);
    const config = cloneConfig();
    config.tables.DualCombineProduceLibCfg.data.push({ libId: '钩1', pieceId: '体力瓶1', weight: 1 });
    const unsafe = quoteHomelandOrder(config, state, state.orders[0]);
    assert.notEqual(unsafe.status, 'affordable');
    assert.equal(unsafe.requiredStamina, null);
  });

  await test('生产器冷却只等待，等待会越过订单期限时不能获批', async () => {
    const config = cloneConfig();
    config.tables.DualCombineProduceCfg.data.find(row => row.produceid === '钩2').cd = 10;
    const state = stateOf({ producer: '钩2', left: 2, req: ['鱼2', 2], expire: 1000 });
    const quote = quoteHomelandOrder(config, state, state.orders[0]);
    assert.equal(quote.status, 'affordable'); assert.equal(quote.requiredStamina, 2);
    assert.equal(quote.first.kind, 'produceOrders');
    const soon = stateOf({ producer: '钩2', left: 2, req: ['鱼2', 2], expire: 105 });
    const expired = quoteHomelandOrder(config, soon, soon.orders[0]);
    assert.notEqual(expired.status, 'affordable');
    assert.equal(expired.requiredStamina, null);
  });

  await test('限时订单单独开启即可花到预留以下，随机产物都按已证明策略继续', async () => {
    const f = limitedFixture(); f.settings.homeland.submitOrders = false;
    f.state.drops = ['鱼1', '鱼1', '鱼1', '鱼1'];
    const result = await runHomeland(f.client, h.config, { ...f.options, maxActions: 20 });
    assert.equal(f.state.orders.length, 0);
    assert.equal(f.state.stamina, 0);
    assert.equal(f.state.writes.filter(row => row.name === 'DualCombineProduceRequest').length, 4);
    assert.equal(f.state.writes.filter(row => row.name === 'DualCombineSubmitOrderRequest').length, 1);
    assert(result.some(row => row.status === 'confirmed'));
  });

  await test('限时订单审批计入仓库中可合法取出的物资，不以未解锁奖励冒充已有材料', async () => {
    const f = h.fixture(); f.state.stamina = 0;
    f.state.orders = [{ slot: 0, orderId: 1, orderType: 1, expireTs: 0, reqs: [{ pieceCfgId: '鱼2', count: 1 }] }];
    Object.assign(f.settings.homeland, { enabled: true, limitedOrders: true, reserveStamina: 1 });
    const view = await readHomeland(f.client, h.config, { ...f.options, settings: f.settings, automaticView: true });
    assert.equal(view.orderPolicy.selectedLimited.requiredStamina, 0);
    assert.match(view.orderPolicy.selectedAction.detail, /取出.*用于订单/);
    await runHomeland(f.client, h.config, { ...f.options, maxActions: 20 });
    assert.equal(f.state.orders.length, 0);
    assert.equal(f.state.stamina, 0);
    assert.equal(f.state.writes.filter(row => row.name === 'DualCombineSubmitOrderRequest').length, 1);
  });

  await test('验证为体力不足的限时订单跳过，不会落入常规订单开关继续花体力', async () => {
    const f = limitedFixture({}, 3);
    f.settings.homeland.submitOrders = true; f.settings.homeland.reserveStamina = 0;
    const view = await readHomeland(f.client, h.config, { ...f.options, settings: { ...f.settings, homeland: { ...f.settings.homeland } }, automaticView: true });
    assert.equal(view.orderPolicy.selectedLimited, null);
    assert.match(view.orderPolicy.skippedLimited[0].reason, /保障体力 4.*当前工坊体力 3.*体力不够/);
    const result = await runHomeland(f.client, h.config, { ...f.options, maxActions: 3 });
    assert.equal(f.state.writes.length, 0);
    assert.equal(f.state.orders.length, 1); assert.equal(f.state.stamina, 3);
    assert.match(result.at(-1).message, /体力不够|预留/);
  });

  await test('常规订单不花预留体力，但零体力费的合成和交单仍可进行', async () => {
    const f = h.fixture();
    f.state.cells = [0, 1, 2, 3].map(cellId => ({ cellId, state: 2,
      ...(cellId === 0 ? { piece: { uid: 100, pieceCfgId: '钩1', produceLeft: -1 } } : {}) }));
    f.state.warehouse = []; f.state.stamina = 51; f.state.orders = [{ slot: 0, orderId: 1, reqs: [{ pieceCfgId: '鱼3', count: 1 }] }];
    Object.assign(f.settings.homeland, { enabled: true, submitOrders: true, reserveStamina: 50 });
    await runHomeland(f.client, h.config, { ...f.options, maxActions: 1 });
    assert.equal(f.state.stamina, 50); assert.equal(f.state.writes.length, 1);
    f.client.serverClockOffsetMs += 1000;
    const blocked = await runHomeland(f.client, h.config, { ...f.options, maxActions: 1 });
    assert.equal(f.state.writes.length, 1);
    assert.match(blocked.at(-1).message, /预留/);
    f.state.cells.fill(null); f.state.cells = [0, 1, 2, 3].map(cellId => ({ cellId, state: 2, piece: null }));
    f.state.cells[0].piece = { uid: 200, pieceCfgId: '鱼3' };
    f.state.orders = [{ slot: 0, orderId: 2, reqs: [{ pieceCfgId: '鱼3', count: 1 }] }];
    f.client.serverClockOffsetMs += 300000;
    const done = await runHomeland(f.client, h.config, f.options);
    assert.equal(done[0].status, 'confirmed'); assert.equal(f.state.orders.length, 0);
    assert.equal(f.state.stamina, 50);
  });

  await test('发送前提高预留或关闭限时开关会取消，不使用已获批的预算', async () => {
    const routine = h.fixture();
    routine.state.cells = [0, 1, 2, 3].map(cellId => ({ cellId, state: 2,
      ...(cellId === 0 ? { piece: { uid: 100, pieceCfgId: '钩1', produceLeft: -1 } } : {}) }));
    routine.state.warehouse = []; routine.state.stamina = 2;
    routine.state.orders = [{ slot: 0, orderId: 1, reqs: [{ pieceCfgId: '鱼3', count: 1 }] }];
    Object.assign(routine.settings.homeland, { enabled: true, submitOrders: true, reserveStamina: 0 });
    routine.state.beforeWrite = () => { routine.settings.homeland.reserveStamina = 2; };
    const first = await runHomeland(routine.client, h.config, { ...routine.options, maxActions: 1 });
    assert.equal(first[0].status, 'cancelled'); assert.equal(routine.state.writes.length, 0);
    const limited = limitedFixture();
    limited.state.beforeWrite = () => { limited.settings.homeland.limitedOrders = false; };
    const second = await runHomeland(limited.client, h.config, { ...limited.options, maxActions: 1 });
    assert.equal(second[0].status, 'cancelled'); assert.equal(limited.state.writes.length, 0);
    assert.equal(limited.state.stamina, 4);
  });

  await test('已开始的限时订单遇到外部体力下降会停止后续消耗，不补花或重试未知结果', async () => {
    const f = limitedFixture(); f.settings.homeland.submitOrders = false;
    f.state.drops = ['鱼1', '鱼1', '鱼1', '鱼1'];
    await runHomeland(f.client, h.config, { ...f.options, maxActions: 1 });
    assert.equal(f.state.writes.length, 1); assert.equal(f.state.stamina, 3);
    f.state.stamina = 1;
    f.client.serverClockOffsetMs += 1000;
    const stopped = await runHomeland(f.client, h.config, { ...f.options, maxActions: 5 });
    assert.equal(f.state.writes.length, 1, '外部消耗后不能用剩余体力继续赌随机产物');
    assert.equal(f.state.stamina, 1); assert.equal(f.state.orders.length, 1);
    assert.match(stopped.at(-1).message, /体力不够/);

    const unknown = limitedFixture(); unknown.settings.homeland.submitOrders = false;
    unknown.state.drop = 'DualCombineProduceRequest';
    unknown.state.drops = ['鱼1', '鱼1', '鱼1', '鱼1'];
    await runHomeland(unknown.client, h.config, { ...unknown.options, maxActions: 20 });
    assert.equal(unknown.state.writes.length, 1);
    assert.equal(unknown.ledger.snapshot().uncertain, 1);
    unknown.state.drop = null; unknown.client.serverClockOffsetMs += 1000;
    await runHomeland(unknown.client, h.config, { ...unknown.options, maxActions: 20 });
    assert.equal(unknown.state.writes.length, 1, '生产结果未知时不能以另一套证明重发');
  });

  await test('多个限时订单不共用同一份获批预算，已开始的订单不被新来的更早订单抢占', async () => {
    const shared = limitedFixture(); shared.state.drops = ['鱼1', '鱼1', '鱼1', '鱼1'];
    shared.state.orders.push({ slot: 1, orderId: 2, orderType: 1, expireTs: 0, reqs: [{ pieceCfgId: '鱼3', count: 1 }] });
    const preview = await readHomeland(shared.client, h.config, { ...shared.options, settings: shared.settings, automaticView: true });
    assert.equal(preview.orderPolicy.selectedLimited.slot, 0);
    assert.equal(preview.orderPolicy.skippedLimited.length, 0);
    await runHomeland(shared.client, h.config, { ...shared.options, maxActions: 20 });
    assert.equal(shared.state.orders.length, 1, '同一笔体力只能完成一张限时订单');
    assert.equal(shared.state.stamina, 0);

    const f = limitedFixture(); f.settings.homeland.submitOrders = false;
    f.state.drops = ['鱼1', '鱼1', '鱼1', '鱼1'];
    await runHomeland(f.client, h.config, { ...f.options, maxActions: 1 });
    f.state.orders.push({ slot: 1, orderId: 2, orderType: 1, expireTs: Math.floor((Date.now() + f.client.serverClockOffsetMs) / 1000) + 30,
      reqs: [{ pieceCfgId: '鱼1', count: 1 }] });
    const stateless = await readHomeland(f.client, h.config, { ...f.options, settings: f.settings, automaticView: true });
    assert.equal(stateless.orderPolicy.selectedLimited.slot, 1, '无状态预览优先更早的现货订单');
    const before = f.state.writes.length;
    f.client.serverClockOffsetMs += 1000;
    await runHomeland(f.client, h.config, { ...f.options, maxActions: 1 });
    assert.equal(f.state.writes.length, before + 1);
    assert.equal(f.state.writes.at(-1).name, 'DualCombineProduceRequest');
    assert.equal(f.state.orders.length, 2, '运行中的已开始订单继续执行而非改选现货订单');
  });

  await test('冷却期间保持目标并提前安排复查，冷却结束后继续生产交单', async () => {
    const table = homelandTables.DualCombineProduceCfg.find(row => row.produceid === '钩2');
    const configured = h.config.tables.DualCombineProduceCfg.data.find(row => row.produceid === '钩2');
    const oldTable = table.cd, oldConfigured = configured.cd;
    table.cd = 5; configured.cd = 5;
    try {
      const f = h.fixture();
      f.state.cells = [0, 1, 2, 3].map(cellId => ({ cellId, state: 2,
        ...(cellId === 0 ? { piece: { uid: 100, pieceCfgId: '钩2', produceLeft: 2 } } : {}) }));
      f.state.warehouse = []; f.state.stamina = 2;
      f.state.orders = [{ slot: 0, orderId: 1, orderType: 1, expireTs: Math.floor(Date.now() / 1000) + 1000,
        reqs: [{ pieceCfgId: '鱼2', count: 2 }] }];
      Object.assign(f.settings.homeland, { enabled: true, limitedOrders: true, reserveStamina: 2 });
      const startedAt = Math.floor(Date.now() / 1000);
      await runHomeland(f.client, h.config, { ...f.options, maxActions: 1 });
      assert.equal(f.state.writes.length, 1);
      const readyAt = f.state.cells[0].piece.produceCdTs;
      assert(readyAt >= startedAt + 5 && readyAt <= Math.floor(Date.now() / 1000) + 5);
      f.client.serverClockOffsetMs += 1000;
      const waiting = await runHomeland(f.client, h.config, f.options);
      assert.equal(f.state.writes.length, 1);
      assert.match(waiting.at(-1).message, /等待生产器冷却/);
      assert.equal(homelandNextCheck(f.client, f.options), readyAt);
      assert.equal(f.state.orders.length, 1);
      f.client.serverClockOffsetMs += 5000;
      await runHomeland(f.client, h.config, { ...f.options, maxActions: 20 });
      assert.equal(f.state.orders.length, 0); assert.equal(f.state.stamina, 0);
      assert.equal(f.state.writes.filter(row => row.name === 'DualCombineProduceRequest').length, 2);
    } finally { table.cd = oldTable; configured.cd = oldConfigured; }
  });

  await test('设置默认不预留且关闭限时，旧版本只补默认值，非法数字拒绝并保留废弃字段清理', async () => {
    const defaults = defaultSettings(); assert.equal(defaults.homeland.reserveStamina, 0); assert.equal(defaults.homeland.limitedOrders, false);
    const document = defaultSettings(); delete document.homeland.reserveStamina; delete document.homeland.limitedOrders;
    const migrated = importAutomationSettings({ format: SETTINGS_FORMAT, version: SETTINGS_SCHEMA_VERSION - 1, settings: document });
    assert.equal(migrated.homeland.reserveStamina, 0); assert.equal(migrated.homeland.limitedOrders, false);
    for (const value of [-1, 0.5, '10', NaN]) {
      const invalid = defaultSettings(); invalid.homeland.reserveStamina = value;
      assert.throws(() => validateSettings(invalid));
    }
    const explicit = defaultSettings(); Object.assign(explicit.homeland, { reserveStamina: 37, limitedOrders: true, keepStamina: 999 });
    const saved = validateSettings(explicit);
    assert.equal(saved.homeland.reserveStamina, 37); assert.equal(saved.homeland.limitedOrders, true);
    assert(!Object.hasOwn(saved.homeland, 'keepStamina'));
  });
  console.log(`家园限时订单与预留体力验收通过 ${passed} 项`);
} finally { await h.close(); }
