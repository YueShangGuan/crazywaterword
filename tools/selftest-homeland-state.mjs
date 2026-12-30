import assert from 'node:assert/strict';
import { createHomelandHarness } from './fixtures/homeland-console.mjs';

const h = await createHomelandHarness();
const { readHomeland, runHomeland } = await import('../src/homeland.mjs');

function instrument(client) {
  const request = client.request, watch = client.sendWatch;
  client.request = async function (name, body, response, timeout, beforeSend) {
    client.emit('frame', { dir: 'out', name, body, seq: 0 });
    const value = await request.call(this, name, body, response, timeout, beforeSend);
    client.emit('message', { seq: 0, name: response, body: value });
    return value;
  };
  client.sendWatch = async function (name, body, options = {}) {
    client.emit('frame', { dir: 'out', name, body, seq: 0 });
    return watch.call(this, name, body, options);
  };
  return client;
}

let passed = 0;
async function test(name, work) { await work(); passed++; console.log('通过：' + name); }

try {
  await test('全量响应初始化后重复读取走缓存，推送增量更新物品、资源、计数与工坊订单', async () => {
    const f = h.fixture();
    instrument(f.client);
    const first = await readHomeland(f.client, h.config, f.options);
    assert.equal(first.available, true);
    const calls = f.state.calls.length;
    assert(calls > 0, '首次读取应走真实请求');
    const second = await readHomeland(f.client, h.config, f.options);
    assert.equal(f.state.calls.length, calls, '缓存就绪后不应再读取');
    assert.equal(second.coins, first.coins);

    f.client.emit('message', { seq: 0, name: 'SCUpdateItem', body: { items: [{ itemId: '家园币', num: 777 }] } });
    assert.equal((await readHomeland(f.client, h.config, f.options)).coins, 777);

    f.client.emit('message', { seq: 0, name: 'SCUpdateResource', body: { list: [{ res: 8, amount: 42 }] } });
    assert.equal((await readHomeland(f.client, h.config, f.options)).stamina, 42);

    f.client.emit('message', { seq: 0, name: 'SCCounterUpdate', body: { info: { type: 'HOMELAND_COIN', num: 555, updateTime: 1 } } });
    assert.equal((await readHomeland(f.client, h.config, f.options)).spent, 555);

    f.client.emit('message', { seq: 0, name: 'SCDualCombineRemoveOrder', body: { slots: [0], finishOrderCount: 5 } });
    assert.equal((await readHomeland(f.client, h.config, f.options)).orders.length, 0);
    f.client.emit('message', { seq: 0, name: 'SCDualCombineUpdateOrders', body: {
      slotCount: 6,
      orders: [{ slot: 0, orderId: 11, kind: 2, orderType: 0, expireTs: 0, reqs: [{ pieceCfgId: '鱼1', count: 1 }] }],
    } });
    const orders = await readHomeland(f.client, h.config, f.options);
    assert.equal(orders.orders.length, 1);
    assert.equal(orders.orders[0].slot, 0);
    assert.equal(f.state.calls.length, calls, '推送更新后仍不应触发读取');
  });

  await test('重连登录会清空缓存，下一次读取重新拉取完整状态', async () => {
    const f = h.fixture();
    instrument(f.client);
    await readHomeland(f.client, h.config, f.options);
    const calls = f.state.calls.length;
    assert.equal((await readHomeland(f.client, h.config, f.options)).available, true);
    assert.equal(f.state.calls.length, calls);
    f.client.emit('login', {});
    await readHomeland(f.client, h.config, f.options);
    assert(f.state.calls.length > calls, '登录后缓存应失效并重新读取');
  });

  await test('自动合成用动作回执确认且不读快照；缺少推送时回退真实读取并恢复缓存', async () => {
    const f = h.fixture();
    f.state.cells = [
      { cellId: 0, state: 2, piece: { uid: 1, pieceCfgId: '鱼1' } },
      { cellId: 1, state: 2, piece: { uid: 2, pieceCfgId: '鱼1' } },
    ];
    f.state.orders = [{ slot: 0, orderId: 100, reqs: [{ pieceCfgId: '鱼2', count: 1 }] }];
    f.state.warehouse = [];
    Object.assign(f.settings.homeland, { enabled: true, submitOrders: true });
    instrument(f.client);
    await readHomeland(f.client, h.config, f.options);
    const seeded = f.state.calls.length;

    const merged = await runHomeland(f.client, h.config, { ...f.options, maxActions: 1 });
    assert(merged.some(entry => entry.status === 'confirmed'), JSON.stringify(merged));
    assert.equal(f.state.cells[0].piece, undefined);
    assert.equal(f.state.cells[1].piece?.pieceCfgId, '鱼2');
    const afterMerge = f.state.calls.slice(seeded);
    assert.deepEqual(afterMerge, ['DualCombineMoveRequest'], '合成只用动作回执与推送，不再读快照');

    // 交单动作没有模拟服务端推送；缓存不能确认时必须回退真实读取，不能误判 pending。
    f.client.serverClockOffsetMs += 2000;
    const writesBeforeSubmit = f.state.writes.length;
    const submitted = await runHomeland(f.client, h.config, { ...f.options, maxActions: 1 });
    assert(submitted.some(entry => entry.status === 'confirmed'), JSON.stringify(submitted));
    assert.equal(f.state.orders.length, 0);
    const afterSubmit = f.state.calls.slice(seeded + afterMerge.length);
    assert(f.state.writes.slice(writesBeforeSubmit).some(row => row.name === 'DualCombineSubmitOrderRequest'));
    assert(afterSubmit.includes('DualCombineInfoRequest'), '推送缺失时应回退完整快照');
    const refreshed = f.state.calls.length;
    f.client.emit('message', { seq: 0, name: 'SCUpdateItem', body: { items: [{ itemId: '家园币', num: 888 }] } });
    assert.equal((await readHomeland(f.client, h.config, f.options)).coins, 888);
    assert.equal(f.state.calls.length, refreshed, '回退读取后缓存重新生效');
  });

  console.log(`家园推送状态缓存专项 ${passed}/${passed} 通过`);
} finally {
  await h.close();
}
