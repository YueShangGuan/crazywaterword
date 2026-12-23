// 全渠道在线礼包：虚拟时钟、内存协议响应和隔离账本，不连接真实游戏。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-online-gift-'));
process.env.CW_DATA_DIR = temporary;
process.env.CW_CONFIG_PACK = path.join(temporary, 'config.json');
process.env.CW_RESOURCE_DIR = path.join(temporary, 'resources');
process.env.CW_RESOURCE_AUTO_UPDATE = '0';
fs.writeFileSync(process.env.CW_CONFIG_PACK, '[]');

const {
  readOnlineGift, claimOnlineGift, onlineGiftKey,
} = await import('../src/online-gift.mjs');
const {
  defaultSettings, validateSettings, importAutomationSettings, createUsageLedger,
} = await import('../src/automation-settings.mjs');

let serial = 0;
const base = Date.parse('2026-12-17T10:00:00+08:00') / 1000;
function fixture({ times = [1, 120, 180] } = {}) {
  const id = ++serial;
  const now = base + id * 100000;
  const player = { worldId: String(100000 + id), playerId: String(9007199254740000n + BigInt(id)), level: 10 };
  const config = { tables: { AliPayOnlineRewardCfg: { data: times.map((time, index) => ({
    id: '全渠道在线奖励' + (index + 1), time,
  })) } } };
  const state = { rewards: new Map(), reads: 0, writes: [], fail: '', duplicate: false, onRead: null };
  const client = { connected: true, serverClockOffsetMs: now * 1000 - Date.now(),
    async request(name) {
      state.reads++;
      await client.onRead?.(name);
      assert.equal(name, 'ChannelRewardInfoRequest');
      if (state.fail === 'read') throw new Error('模拟断线');
      const rewardInfo = [];
      for (const row of config.tables.AliPayOnlineRewardCfg.data) {
        const got = state.rewards.get(row.id);
        if (got) rewardInfo.push({ rewardId: row.id, received: true, gotTs: got.gotTs });
        else rewardInfo.push({ rewardId: row.id, received: false, gotTs: 0 });
      }
      if (state.duplicate) rewardInfo.push({ ...rewardInfo[0] });
      return { rewardInfo };
    },
    async sendWatch(name, body, { beforeSend }) {
      assert.equal(name, 'GotChannelRewardRequest');
      beforeSend();
      state.writes.push(body.rewardId);
      if (state.fail === 'reject') throw Object.assign(new Error('模拟明确拒绝'), { prompt: {}, request: name });
      if (state.fail === 'unknown') throw new Error('模拟结果未知');
      if (state.fail === 'stale') return;
      state.rewards.set(body.rewardId, { gotTs: clock() });
    },
  };
  const file = path.join(temporary, 'usage-' + id + '.json');
  const ledger = createUsageLedger('online-gift-qa', { file });
  const clock = () => Math.floor((Date.now() + client.serverClockOffsetMs) / 1000);
  return { id, player, config, state, client, ledger, file,
    now: clock,
    advance: seconds => { client.serverClockOffsetMs += seconds * 1000; },
    run: options => claimOnlineGift(client, config, player, { ledger, ...options }),
  };
}

let passed = 0;
const test = async (name, run) => { await run(); passed++; console.log('通过：' + name); };
async function ready(f) {
  await readOnlineGift(f.client, f.config, f.player);
  f.advance(1);
}
try {
  await test('默认关闭且旧设置缺少开关时补齐 false，显式 true 保留', () => {
    const settings = defaultSettings();
    assert.equal(settings.schedule.onlineGiftRewards, false);
    const legacy = validateSettings(settings);
    delete legacy.schedule.onlineGiftRewards;
    const loaded = importAutomationSettings({ format: 'crazywaterword-automation', version: 1, settings: legacy });
    assert.equal(loaded.schedule.onlineGiftRewards, false);
    settings.schedule.onlineGiftRewards = true;
    assert.equal(validateSettings(settings).schedule.onlineGiftRewards, true);
  });

  await test('等级不足不读取，只读不计写；首档观察满配置秒数后才可领', async () => {
    const f = fixture();
    f.player.level = 1;
    const low = await readOnlineGift(f.client, f.config, f.player);
    assert.equal(low.ready, false);
    assert.match(low.reason, /2 级/);
    assert.equal(f.state.reads, 0, '等级不足时不发协议');
    f.player.level = 10;
    const first = await readOnlineGift(f.client, f.config, f.player);
    assert.equal(first.ready, false);
    assert.equal(first.stage, 1);
    assert.equal(first.rewardId, '全渠道在线奖励1');
    assert.equal(first.claimed, 0);
    assert.equal(first.nextAt, f.now() + 1);
    assert.equal(f.state.writes.length, 0);
    f.advance(1);
    const ready = await readOnlineGift(f.client, f.config, f.player);
    assert.equal(ready.ready, true);
    assert.equal(ready.stage, 1);
    assert.equal(f.state.writes.length, 0, '读取不会领取');
  });

  await test('领取第一档后按服务器 gotTs 等满 120 秒再领第二档，随后等 180 秒', async () => {
    const f = fixture();
    await ready(f);
    const first = await f.run();
    assert.equal(first.ok, true);
    assert.equal(first.stage, 1);
    assert.deepEqual(f.state.writes, ['全渠道在线奖励1']);
    assert.equal(f.state.rewards.get('全渠道在线奖励1').gotTs, f.now());
    const ledgerKey = onlineGiftKey(f.player, { rewardId: '全渠道在线奖励1' });
    assert.equal(f.ledger.keyRecords()[ledgerKey].confirmed, true);
    f.advance(119);
    assert.equal((await f.run()).skipped, true);
    assert.equal(f.state.writes.length, 1);
    f.advance(2);
    const second = await f.run();
    assert.equal(second.ok, true);
    assert.equal(second.stage, 2);
    assert.deepEqual(f.state.writes, ['全渠道在线奖励1', '全渠道在线奖励2']);
    f.advance(179);
    assert.equal((await f.run()).skipped, true);
    assert.equal(f.state.writes.length, 2);
    f.advance(1);
    assert.equal((await f.run()).ok, true);
    assert.equal(f.state.writes.length, 3);
    assert.equal(f.state.writes.at(-1), '全渠道在线奖励3');
    const done = await readOnlineGift(f.client, f.config, f.player);
    assert.equal(done.ready, false);
    assert.equal(done.claimed, 3);
    assert.equal(done.reason, '在线礼包已全部领取');
    assert.equal((await f.run()).skipped, true);
    assert.equal(f.state.writes.length, 3);
  });

  await test('领取前状态已到账会确认旧记录而不补发', async () => {
    const f = fixture();
    await ready(f);
    f.state.fail = 'unknown';
    const pending = await f.run();
    assert.equal(pending.pending, true);
    assert.equal(f.state.writes.length, 1);
    const key = onlineGiftKey(f.player, { rewardId: '全渠道在线奖励1' });
    // 模拟请求已被服务器处理，但客户端没收到确认。重新读取应确认旧记录并进入下一档计时。
    f.state.rewards.set('全渠道在线奖励1', { gotTs: f.now() });
    const secondLedger = createUsageLedger('online-gift-qa', { file: f.file });
    const recovered = await f.run({ ledger: secondLedger });
    assert.equal(recovered.skipped, true);
    assert.match(recovered.reason, /等待/);
    assert.equal(secondLedger.keyRecords()[key].confirmed, true);
    assert.equal(f.state.writes.length, 1, '已到账时不能重发');
    f.state.fail = '';
    f.advance(120);
    assert.equal((await f.run({ ledger: secondLedger })).ok, true);
    assert.equal(f.state.writes.length, 2);
    assert.equal(secondLedger.keyRecords()[onlineGiftKey(f.player, { rewardId: '全渠道在线奖励2' })].confirmed, true);
  });

  await test('结果未知跨账本重建不重发，过退避时点后回读确认再领取', async () => {
    const f = fixture();
    await ready(f);
    f.state.fail = 'unknown';
    assert.equal((await f.run()).pending, true);
    const key = onlineGiftKey(f.player, { rewardId: '全渠道在线奖励1' });
    const rebuilt = createUsageLedger('online-gift-qa', { file: f.file });
    assert.equal((await f.run({ ledger: rebuilt })).pending, true);
    assert.equal(f.state.writes.length, 1);
    f.advance(15);
    f.state.fail = '';
    assert.equal((await f.run({ ledger: rebuilt })).ok, true);
    assert.equal(rebuilt.keyRecords()[key].confirmed, true);
    assert.equal(f.state.writes.length, 2);
    assert.equal((await f.run({ ledger: rebuilt })).skipped, true);
    assert.equal(f.state.writes.length, 2);
  });

  await test('明确拒绝才释放票据；未知态不能伪造成成功', async () => {
    for (const mode of ['reject', 'stale']) {
      const f = fixture();
      await ready(f);
      f.state.fail = mode;
      const result = await f.run();
      assert.equal(result.ok, false, mode);
      if (mode === 'reject') {
        assert.equal(result.pending, undefined);
        assert.deepEqual(Object.keys(f.ledger.keyRecords()), []);
      } else {
        assert.equal(result.pending, true);
        const key = Object.keys(f.ledger.keyRecords())[0];
        assert.equal(f.ledger.keyRecords()[key].confirmed, false);
      }
      f.state.fail = '';
      if (mode === 'stale') {
        f.advance(15);
        assert.equal((await f.run()).ok, true);
        const key = Object.keys(f.ledger.keyRecords())[0];
        assert.equal(f.ledger.keyRecords()[key].confirmed, true);
      } else {
        assert.equal((await f.run()).ok, true);
      }
    }
    const rejected = fixture();
    await ready(rejected);
    rejected.state.fail = 'reject';
    assert.equal((await rejected.run()).pending, undefined);
    assert.deepEqual(Object.keys(rejected.ledger.keyRecords()), []);
    rejected.state.fail = '';
    assert.equal((await rejected.run()).ok, true);
  });

  await test('重复的服务器记录和配置错误不发送领取', async () => {
    const duplicate = fixture();
    await ready(duplicate);
    duplicate.state.duplicate = true;
    assert.match((await readOnlineGift(duplicate.client, duplicate.config, duplicate.player)).reason, /重复/);
    assert.equal((await duplicate.run()).skipped, true);
    assert.equal(duplicate.state.writes.length, 0);
    const bad = fixture();
    bad.config.tables.AliPayOnlineRewardCfg.data[1].time = -1;
    bad.advance(2);
    assert.equal((await bad.run()).skipped, true);
    assert.equal(bad.state.writes.length, 0);
    assert.equal(bad.state.reads, 0);
  });

  await test('并发只发送一次，关闭开关不读取不领取，身份切换不发送', async () => {
    const f = fixture();
    await ready(f);
    const [a, b] = await Promise.all([f.run(), f.run()]);
    assert.equal(f.state.writes.length, 1);
    assert.equal([a, b].filter(entry => entry.success || entry.ok).length, 1);
    const off = fixture();
    off.advance(2);
    await off.run({ enabled: () => false });
    assert.equal(off.state.reads, 0);
    assert.equal(off.state.writes.length, 0);
    const switched = fixture();
    await ready(switched);
    let changed = false;
    switched.client.onRead = () => { if (!changed) { changed = true; switched.player.playerId = '9007199254749999'; } };
    assert.equal((await switched.run()).skipped, true);
    assert.equal(switched.state.writes.length, 0);
  });

  await test('只读读取失败时保留待核对原因，不误报可领取', async () => {
    const f = fixture();
    await ready(f);
    f.state.fail = 'read';
    const state = await readOnlineGift(f.client, f.config, f.player);
    assert.equal(state.ready, false);
    assert.match(state.reason, /在线礼包状态未确认/);
    assert.equal((await f.run()).skipped, true);
    assert.equal(f.state.writes.length, 0);
  });

  await test('在线礼包已接入真实协议的整轮挂机入口', async () => {
    const { runLoop } = await import('../src/loop.mjs');
    const { warForgeFixture } = await import('./fixtures/war-forge.mjs');
    const f = warForgeFixture(), settings = defaultSettings();
    for (const key of Object.keys(settings.schedule)) settings.schedule[key] = false;
    settings.schedule.onlineGiftRewards = true;
    Object.assign(settings.loop, { world: false, tasks: false, dailies: false, heroes: false });
    settings.dailies.enabled = settings.resident.rewards = false;
    f.config.tables.AliPayOnlineRewardCfg = { data: [
      { id: '全渠道在线奖励1', time: 1 }, { id: '全渠道在线奖励2', time: 120 },
    ] };
    f.client.serverClockOffsetMs = Date.parse('2026-12-17T10:00:00+08:00') - Date.now();
    const claimed = [], gotAt = new Map();
    const originalRequest = f.client.request;
    f.client.request = async (name, ...args) => name === 'ChannelRewardInfoRequest'
      ? { rewardInfo: f.config.tables.AliPayOnlineRewardCfg.data.map(row => claimed.includes(row.id)
        ? { rewardId: row.id, received: true, gotTs: gotAt.get(row.id) }
        : { rewardId: row.id, received: false, gotTs: 0 }) }
      : originalRequest(name, ...args);
    f.client.sendWatch = async (name, body, { beforeSend }) => {
      assert.equal(name, 'GotChannelRewardRequest');
      beforeSend();
      claimed.push(body.rewardId);
      gotAt.set(body.rewardId, Math.floor((Date.now() + f.client.serverClockOffsetMs) / 1000));
    };
    await readOnlineGift(f.client, f.config, f.player);
    f.client.serverClockOffsetMs += 1000;
    const ledger = createUsageLedger('online-gift-loop', { file: path.join(temporary, 'loop-ledger.json') });
    await runLoop(f.client, f.protocol, {
      config: f.config, player: f.player, allowMutate: true, rounds: 1, everyMs: 0,
      getSettings: () => settings, isEnabled: key => key === 'onlineGiftRewards',
      usageLedger: ledger,
    });
    assert.deepEqual(claimed, ['全渠道在线奖励1']);
    assert(Object.values(ledger.keyRecords())
      .some(record => record.details?.kind === 'onlineGift' && record.confirmed));
  });

  console.log('在线礼包回归通过 ' + passed + ' 项。');
} finally {
  const resolved = fs.realpathSync(temporary);
  assert.equal(path.dirname(resolved), fs.realpathSync(os.tmpdir()));
  assert(path.basename(resolved).startsWith('cw-online-gift-'));
  fs.rmSync(resolved, { recursive: true, force: true });
}
