// 双旦活动免费领取：活动页、可用时间和写请求的离线回归。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-double-dan-'));
process.env.CW_DATA_DIR = folder;

const { createUsageLedger } = await import('../src/usage-ledger.mjs');
const { defaultSettings, validateSettings } = await import('../src/automation-settings.mjs');
const { loadProtocol } = await import('../src/proto.mjs');
const { doubleDanActivity, doubleDanStatus } = await import('../src/double-dan-activities.mjs');
const { doubleDanFoodTargets, doubleDanTaskGroups, doubleDanTaskKeys, doubleDanWishTargets } = await import('../src/double-dan-tasks.mjs');
const { activityEntries, runActivity } = await import('../src/activities.mjs');
const { isActivityTaskAvailable } = await import('../src/activity-availability.mjs');
const { activityAutomationControl, activityAutomationFields, activityTaskEnabled } = await import('../src/activity-automation.mjs');
const { nativePreferenceEnabled, automationWireId } = await import('../src/automation-policy.mjs');
const { stepObservation } = await import('../src/runtime-progress.mjs');
const { beginAdRound, takeAdSlot, AD_PACED_REASON, AD_NOT_FINISHED_REASON, AD_PAUSED_REASON } = await import('../src/ad-shop.mjs');

const protocol = loadProtocol();
let passed = 0;
const test = async (name, run) => { await run(); passed++; console.log('通过：' + name); };

const config = {
  tables: {
    YuanDanSignCfg: { data: [{ rewardId: 1, signDay: 1, rewards: [['RUBY', 10]] }] },
    YuanDanActiveRewardCfg: { data: [
      { rewardId: 1, score: 80, reward: [['RUBY', 1]] },
      { rewardId: 2, score: 160, reward: [['RUBY', 1]] },
      { rewardId: 3, score: 240, reward: [['RUBY', 1]] },
    ] },
    YuanDanDailyDealCfg: { data: [
      { instanceId: 1, packId: 1000, season: 1, price: 0, name: '每日赠礼' },
      { instanceId: 1, packId: 1001, season: 1, price: 6, name: '付费礼包' },
      { instanceId: 2, packId: 1000, season: 1, price: 0, name: '每日赠礼' },
      { instanceId: 2, packId: 1001, season: 1, price: 6, name: '付费礼包' },
    ] },
    YuanDanLimitPackCfg: { data: [
      { instanceId: 1, packId: 1000, price: 0, dailyLimitCount: 1, name: '免费圣诞星愿礼包' },
      { instanceId: 1, packId: 1001, price: 30, dailyLimitCount: 1, name: '付费礼包' },
      { instanceId: 2, packId: 2000, price: 0, dailyLimitCount: 1, name: '免费盛宴狂欢礼包' },
    ] },
    YuanDanFoodCfg: { data: [
      { id: 1, name: '推荐菜', ingredients: [['食材A', 1], ['食材B', 1]] },
      { id: 2, name: '普通菜', ingredients: [['食材A', 1], ['食材C', 1]] },
    ] },
    YuanDanFoodScoreRewardCfg: { data: [
      { id: 1, score: 50, rewards: [['RUBY', 1]] },
      { id: 2, score: 100, rewards: [['RUBY', 2]] },
      { id: 3, score: 200, rewards: [['RUBY', 3]] },
    ] },
    YuanDanFoodPassCfg: { data: [
      { rwdId: 1, reqScore: 50, freeReward: [['RUBY', 1]], payReward: [['RUBY', 2]] },
      { rwdId: 2, reqScore: 100, freeReward: [['RUBY', 1]], payReward: [['RUBY', 2]] },
    ] },
    YuanDanFoodRankCfg: { data: [
      { season: 1, rank: 1, rewards: [['RUBY', 1]] },
      { season: 1, rank: 10, rewards: [['RUBY', 1]] },
    ] },
    YuanDanCakeLotteryCfg: { data: [
      { id: 20, choiceRewardId: 0, fixedReward: [['活动26双旦_货币', 2]] },
      { id: 21, choiceRewardId: 1001, fixedReward: [] },
    ] },
    YuanDanSelectRewardLibCfg: { data: [
      { libId: 1001, rewardId: 100101, season: 2, selectCount: 0, reward: ['未来赛季奖励', 1] },
      { libId: 1001, rewardId: 100102, season: 1, selectCount: 1, reward: ['限定奖励', 1] },
      { libId: 1001, rewardId: 100103, season: 1, selectCount: 0, reward: ['通用奖励', 1] },
    ] },
    MergePartyPieceCfg: { data: [
      { pieceId: 'p1', groupId: 'g1', name: '甲' },
      { pieceId: 'p2', groupId: 'g1', name: '乙' },
    ] },
    MergePartyAtlasCfg: { data: [{ groupId: 'g1' }] },
    MergePartyProgressCfg: { data: [{ count: 1 }, { count: 2 }] },
    MergePartyBattlePassCfg: { data: [
      { rwdId: 1, reqScore: 2, freeReward: [['RUBY', 1]], payReward: [['RUBY', 2]] },
      { rwdId: 2, reqScore: 4, freeReward: [['RUBY', 1]], payReward: [['RUBY', 2]] },
    ] },
    BuildingUnlockCfg: { data: [{ buildingId: '1农田', buildingType: '农田' }] },
    BuildingCfg: { data: [{ buildingType: '农田', name: '农田' }] },
    FarmlandPlantCfg: { data: [{ id: '活动26双旦_圣诞袜', time: 5400, produceNum: 1, res: 'Christmas',
      limitType: '2026双旦活动', material: ['活动26双旦_圣诞种子', 1] }] },
  },
};
// 圣诞星愿广告礼包：同一 instanceId=1 的 price<0 档，需要广告渠道、等级与首充权益查询的配置。
const adConfig = {
  ...config,
  tables: {
    ...config.tables,
    AdvChannelCfg: { data: [{ key: '1400', isOpen: true }] },
    ModuleOpenCfg: { data: [{ moduleId: '广告', playerLevel: 10 }] },
    VipLevelCfg: { data: [{ level: 0, effects: [] }] },
    YuanDanLimitPackCfg: { data: [
      ...config.tables.YuanDanLimitPackCfg.data,
      { instanceId: 1, packId: 1006, price: -1, dailyLimitCount: 1, name: '免费圣诞星愿礼包·广告' },
      { instanceId: 2, packId: 2006, price: -1, dailyLimitCount: 1, name: '免费盛宴狂欢礼包·广告' },
    ] },
  },
};

const reward = () => ({ reward: { asset: [{ id: 'RUBY', num: 1 }] } });
const now = () => Math.floor(Date.now() / 1000);
const player = { playerId: '9007199254740993', worldId: '1001001' };
const wire = { low: 20261201, high: 0, unsigned: false };
const cakeCost = '活动26双旦_抽奖券';
const makeCakeDetail = (overrides = {}) => ({
  cakeScore: 100, claimedId: 0, times: 3, cost: { id: cakeCost, num: 1 },
  minScore: 30, maxScore: 50, layer: 2, selectUsed: {}, topTimes: 0, ...overrides,
});
const makeFoodDetail = (overrides = {}) => ({
  score: 0, claimedId: 0, todayFood: [1, 2, 3], makeTimes: 0,
  normalScore: 40, recommendScore: 50, dailyAskLimit: 10, dailyAid: 0, aidScorePerItem: 10,
  recommendReward: { type: 1, id: '活动26双旦_货币', num: 5 },
  normalReward: { type: 1, id: '活动26双旦_货币', num: 4 },
  ...overrides,
});

function makeFestival(extra = {}) {
  const at = now();
  const dayStart = Math.floor((at + 28800) / 86400) * 86400 - 28800;
  const window = { openTime: dayStart, closeTime: dayStart + 15 * 86400 };
  const sub = (subActivityType, fields = {}) => ({ subActivityType, ...window, ...fields });
  return {
    type: '双旦活动', activityId: 20261201,
    startTime: dayStart - 86400, endTime: dayStart + 16 * 86400,
    openTime: dayStart, closeTime: dayStart + 15 * 86400,
    limitTimeItem: [{ item: '2026双旦活动', openTime: dayStart, closeTime: dayStart + 15 * 86400 }],
    subActivity: [
      sub(11, { dailyActive: { checkInId: [], activeScore: 0, claimedRewardId: 0 } }),
      sub(6, { instanceId: 1, dailyCombGift: { boughtGiftId: [] } }),
      sub(6, { instanceId: 2, dailyCombGift: { boughtGiftId: [] } }),
      sub(10, { instanceId: 1, dailySelectGift: { boughtTimes: {} } }),
      sub(10, { instanceId: 2, dailySelectGift: { boughtTimes: {} } }),
      sub(20, { koiDetail: { today: { ticket: [] }, drawTime: at + 3600 } }),
      sub(31, { mergeParty: { cost: { id: '活动26双旦_采摘篮', num: 1 } } }),
      sub(19, { instanceId: 1, cakeDetail: makeCakeDetail() }),
      sub(21, { foodDetail: makeFoodDetail() }),
    ],
    ...extra,
  };
}

function makeClient(handlers = {}, festivals = [makeFestival()]) {
  const calls = [];
  const client = {
    connected: true, serverClockOffsetMs: 0, festivals,
    async request(name, body, response) {
      assert(protocol[name], name + ' 应存在于真实协议');
      assert(protocol[response], response + ' 应存在于真实协议');
      calls.push({ name, body, response });
      if (handlers[name]) return handlers[name](body, calls);
      throw new Error('未预期的请求 ' + name);
    },
  };
  return { client, calls };
}

const ledgerFor = name => createUsageLedger('double-dan-' + name, { file: path.join(folder, name + '.json') });
function context(key, ledger, rows = [], extra = {}) {
  const base = { key, label: '双旦活动', enabled: () => true, ledger, player, report: entry => rows.push(entry) };
  if (key === 'doubleDanFoodAid' && !Object.hasOwn(extra, 'settings')) base.settings = () => foodAidSettings();
  return { ...base, ...extra };
}

function wishClient(festival, { stock = 0, rank = null, spin = null, offsetMs = 0 } = {}) {
  const calls = [];
  let itemCount = stock;
  const client = {
    connected: true, serverClockOffsetMs: offsetMs, festivals: [festival],
    async request(name, body, response) {
      assert(protocol[name], name + ' 应存在于真实协议');
      assert(protocol[response], response + ' 应存在于真实协议');
      calls.push({ name, body, response });
      if (name === 'AllItemRequest') {
        return { items: itemCount > 0 ? [{ itemId: cakeCost, num: itemCount }] : [] };
      }
      if (name === 'ActivityRankRequest') {
        const value = typeof rank === 'function' ? rank(body, calls) : rank;
        return value == null ? { item: [], page: 1, totalPage: 1 }
          : { item: [], myItem: { rank: value, score: 1000 }, page: 1, totalPage: 1 };
      }
      if (name === 'SpinCakeLotteryRequest') {
        if (spin) {
          const custom = spin(body, calls);
          if (custom?.throwError) throw custom.throwError;
          if (custom) {
            if (Number.isSafeInteger(custom.take)) itemCount = Math.max(0, itemCount - custom.take);
            return custom.reply;
          }
        }
        const detail = festival.subActivity.find(sub => sub.subActivityType === 19).cakeDetail;
        const reply = {
          rewardIds: Array.from({ length: body.num }, () => 1), actualNum: body.num,
          score: detail.cakeScore + 10 * body.num, times: detail.times + body.num,
          layer: detail.layer, topTimes: detail.topTimes,
        };
        itemCount = Math.max(0, itemCount - body.num);
        return reply;
      }
      throw new Error('未预期的请求 ' + name);
    },
  };
  return { client, calls, get stock() { return itemCount; }, setStock(value) { itemCount = value; } };
}

function foodClient(festival, { stock = {}, rank = null, make = null } = {}) {
  const calls = [];
  const detail = festival.subActivity.find(sub => sub.subActivityType === 21).foodDetail;
  const items = { ...stock };
  const client = {
    connected: true, serverClockOffsetMs: 0, festivals: [festival],
    async request(name, body, response) {
      assert(protocol[name], name + ' 应存在于真实协议');
      assert(protocol[response], response + ' 应存在于真实协议');
      calls.push({ name, body, response });
      if (name === 'QueryFoodDetailRequest') return { detail };
      if (name === 'AllItemRequest') {
        return { items: Object.entries(items).map(([itemId, num]) => ({ itemId, num })) };
      }
      if (name === 'ActivityRankRequest') {
        const value = typeof rank === 'function' ? rank(body, calls) : rank;
        return value == null ? { item: [], page: 1, totalPage: 1 }
          : { item: [], myItem: { rank: value, score: detail.score }, page: 1, totalPage: 1 };
      }
      if (name === 'MakeFoodRequest') {
        if (make) {
          const custom = make(body, calls);
          if (custom?.throwError) throw custom.throwError;
          if (custom) return custom.reply;
        }
        const recipe = config.tables.YuanDanFoodCfg.data.find(row => row.id === body.foodId);
        const per = body.foodId === detail.todayFood[0] ? detail.recommendScore : detail.normalScore;
        for (const [itemId, need] of recipe.ingredients) items[itemId] = (items[itemId] ?? 0) - need * body.count;
        detail.score += per * body.count;
        detail.makeTimes += body.count;
        return { activityId: wire, score: detail.score, gained: per * body.count,
          isRecommended: body.foodId === detail.todayFood[0], reward: { asset: [] } };
      }
      throw new Error('未预期的请求 ' + name);
    },
  };
  return { client, calls, detail, get stock() { return items; } };
}

function foodAidClient(festival, {
  stock = {}, asks = [], mine = [], score = 0, dailyAid = mine.length, dailyAskLimit = 10, aidScore = 10, onHelp = null,
} = {}) {
  const calls = [];
  const detail = festival.subActivity.find(sub => sub.subActivityType === 21).foodDetail;
  detail.score = score;
  detail.dailyAid = dailyAid;
  detail.dailyAskLimit = dailyAskLimit;
  detail.aidScorePerItem = aidScore;
  const items = { ...stock };
  const askList = asks.map(row => ({ ...row }));
  const myList = mine.map(row => ({ ...row }));
  let nextReqId = 9000;
  const client = {
    connected: true, serverClockOffsetMs: 0, festivals: [festival],
    async request(name, body, response) {
      const names = Array.isArray(response) ? response : [response];
      assert(protocol[name], name + ' 应存在于真实协议');
      for (const one of names) assert(protocol[one], one + ' 应存在于真实协议');
      calls.push({ name, body, response });
      if (name === 'QueryFoodDetailRequest') return { detail };
      if (name === 'AllItemRequest') return { items: Object.entries(items).map(([itemId, num]) => ({ itemId, num })) };
      if (name === 'MyGuildAidRequest') {
        assert.equal(body.type, 1);
        return { aids: myList.map(row => ({ ...row })) };
      }
      if (name === 'GuildAidListRequest') {
        assert.equal(body.type, 1);
        return { askItems: askList.map(row => ({ ...row })), lastReadAskTime: 0 };
      }
      if (name === 'GotMyGuildAidRequest') {
        assert.equal(body.type, 1);
        const ready = myList.filter(row => row.helper);
        const reward = [];
        for (const row of ready) {
          items[row.reqItemId] = (items[row.reqItemId] ?? 0) + 1;
          reward.push({ id: row.reqItemId, num: 1 });
          detail.dailyAid = Math.max(0, detail.dailyAid - 1);
        }
        for (let i = myList.length - 1; i >= 0; i--) if (myList[i].helper) myList.splice(i, 1);
        return { reward: { asset: reward } };
      }
      if (name === 'GuildAidHelpRequest') {
        assert.equal(body.type, 1);
        if (onHelp) {
          const custom = onHelp(body, calls);
          if (custom?.throwError) throw custom.throwError;
          if (custom) return custom.reply;
        }
        for (const id of body.reqId) {
          const reqId = Number(id.low);
          const index = askList.findIndex(row => row.reqId === reqId);
          if (index < 0) continue;
          const [row] = askList.splice(index, 1);
          items[row.reqItemId] = Math.max(0, (items[row.reqItemId] ?? 0) - 1);
          detail.score += detail.aidScorePerItem;
        }
        return { reward: { asset: [] } };
      }
      throw new Error('未预期的请求 ' + name);
    },
    async sendWatch(name, body) {
      calls.push({ name, body, watch: true });
      assert.equal(name, 'GuildAidAskRequest');
      assert(protocol[name], name + ' 应存在于真实协议');
      assert.equal(body.type, 1);
      myList.push({ reqId: nextReqId++, reqItemId: body.reqItemId, endTime: now() + 3600, askTime: now() });
      detail.dailyAid += 1;
      return { sent: nextReqId, name };
    },
  };
  return { client, calls, detail, items, asks: askList, mine: myList };
}

const foodAidSettings = (extra = {}) => ({ eventActions: {
  doubleDanFoodRequestMaterial: '', doubleDanFoodRequestCount: 10, doubleDanFoodHelpMode: 'all',
  doubleDanFoodHelpCount: 20, doubleDanFoodHelpMembers: [], ...extra,
} });

function beijingNightScheduler(serverNow, deferred = []) {
  const next = Math.floor((serverNow + 28800) / 86400) * 86400 - 28800 + 86400;
  return {
    nextDay: () => next,
    defer: (key, until) => deferred.push({ key, until }),
    deferred,
  };
}

function beijingClockOffset(hour, minute = 0, second = 0) {
  const actual = Math.floor(Date.now() / 1000);
  const dayStart = Math.floor((actual + 28800) / 86400) * 86400 - 28800;
  const serverNow = dayStart + hour * 3600 + minute * 60 + second;
  return { offsetMs: (serverNow - actual) * 1000, serverNow };
}

function openFestivalAt(festival, serverNow) {
  const open = serverNow - 3600, close = serverNow + 86400;
  Object.assign(festival, { startTime: open, endTime: close, openTime: open, closeTime: close });
  for (const sub of festival.subActivity) Object.assign(sub, { openTime: open, closeTime: close });
  for (const item of festival.limitTimeItem) Object.assign(item, { openTime: open, closeTime: close });
  return festival;
}

try {
  await test('双旦活动页只产生一个入口，包含圣诞派对战令和自动种圣诞袜并由双旦总开关门控', () => {
    const festival = makeFestival();
    const client = { festivals: [festival], serverClockOffsetMs: 0 };
    const entries = activityEntries(client, [], client.festivals);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].id, 'festival:20261201');
    assert.equal(entries[0].name, '双旦活动');
    assert.deepEqual(entries[0].taskKeys, [...doubleDanTaskKeys]);
    const control = activityAutomationControl(entries[0]);
    assert.equal(control.label, '双旦活动');
    assert.equal(control.key, 'activityAutomation.doubleDan');
    assert.deepEqual([...control.taskKeys], [...doubleDanTaskKeys]);
    assert.equal(activityAutomationControl({ ...entries[0], id: 'archive:x', sourceId: 'festival:20261201' })?.label, '双旦活动');
  });

  await test('采摘篮优先子开关属于双旦活动，旧的家园位置字段会被清理', () => {
    const settings = defaultSettings();
    assert.equal(settings.activityAutomation.doubleDanBasketOrders, false);
    assert(activityAutomationFields.find(field => field.key === 'activityAutomation.doubleDan')?.fields
      ?.some(field => field.key === 'activityAutomation.doubleDanBasketOrders'));
    const legacy = structuredClone(settings);
    legacy.homeland.preferBasketOrders = true;
    assert(!Object.hasOwn(validateSettings(legacy).homeland, 'preferBasketOrders'), '旧的错误位置开关应被清理');
  });

  await test('双旦活动内全部自动开关都受活动总开关控制，关闭总开关不改细项保存值', () => {
    const settings = defaultSettings();
    for (const key of doubleDanTaskKeys) settings.schedule[key] = true;
    const before = structuredClone(settings.schedule);
    settings.activityAutomation.doubleDan = false;
    for (const key of doubleDanTaskKeys) {
      assert.equal(activityTaskEnabled(settings, key), false, key);
      assert.equal(nativePreferenceEnabled(settings, key), false, key);
    }
    assert.deepEqual(settings.schedule, before);
    settings.activityAutomation.doubleDan = true;
    for (const key of doubleDanTaskKeys) {
      assert.equal(activityTaskEnabled(settings, key), true, key);
      assert.equal(nativePreferenceEnabled(settings, key), true, key);
    }
  });

  await test('每个任务都要等到对应子活动窗口开放，普通节日不能冒充双旦', async () => {
    const festival = makeFestival();
    for (const key of doubleDanTaskKeys) assert(isActivityTaskAvailable(key, { festivals: [festival] }), key);
    assert(isActivityTaskAvailable('doubleDanSign'));
    assert(!isActivityTaskAvailable('doubleDanSign', { festivals: [] }));
    for (const key of doubleDanTaskKeys) assert(!isActivityTaskAvailable(key, { festivals: [{ ...festival, type: '优惠活动' }] }), key);
    const noWish1 = makeFestival();
    noWish1.subActivity = noWish1.subActivity.filter(sub => !(sub.subActivityType === 10 && Number(sub.instanceId) === 1));
    assert(!isActivityTaskAvailable('doubleDanWish', { festivals: [noWish1] }));
    assert(isActivityTaskAvailable('doubleDanSign', { festivals: [noWish1] }));
    const closed = makeFestival();
    closed.subActivity[0].closeTime = now() - 1;
    assert(!isActivityTaskAvailable('doubleDanSign', { festivals: [closed] }));
  });

  await test('每日签到只发当天 rewardId，已签后不再发请求', async () => {
    const festival = makeFestival();
    const { client, calls } = makeClient({ ClaimActivityDailyCheckInRewardRequest: body => {
      assert.deepEqual(body, { activityId: wire, checkId: 1 });
      return { checkId: [1], ...reward() };
    } }, [festival]);
    const ledger = ledgerFor('sign'), rows = [];
    await doubleDanActivity(client, config, context('doubleDanSign', ledger, rows));
    assert.equal(calls.filter(call => call.name === 'ClaimActivityDailyCheckInRewardRequest').length, 1);
    assert.deepEqual(festival.subActivity[0].dailyActive.checkInId, [1]);
    await doubleDanActivity(client, config, context('doubleDanSign', ledger, rows));
    assert.equal(calls.filter(call => call.name === 'ClaimActivityDailyCheckInRewardRequest').length, 1);
    assert(rows.some(entry => entry.skipped && /已经签到/.test(entry.reason)));
  });

  await test('活跃值按档位依次领取，只领达到 activeScore 的档位', async () => {
    const festival = makeFestival();
    festival.subActivity[0].dailyActive = { checkInId: [1], activeScore: 240, claimedRewardId: 0 };
    let claimed = 0;
    const { client, calls } = makeClient({ ClaimActivityDailyActiveRewardRequest: () => {
      claimed++;
      return { claimedId: claimed, ...reward() };
    } }, [festival]);
    const ledger = ledgerFor('active'), rows = [];
    await doubleDanActivity(client, config, context('doubleDanActive', ledger, rows));
    assert.equal(calls.filter(call => call.name === 'ClaimActivityDailyActiveRewardRequest').length, 3);
    assert.equal(festival.subActivity[0].dailyActive.claimedRewardId, 3);
    await doubleDanActivity(client, config, context('doubleDanActive', ledger, rows));
    assert.equal(calls.filter(call => call.name === 'ClaimActivityDailyActiveRewardRequest').length, 3);
  });

  await test('每日特惠按 instanceId 分开领免费包，不碰付费包', async () => {
    const festival = makeFestival();
    const { client, calls } = makeClient({ ClaimDailyCombGiftRequest: body => {
      assert.equal(body.giftId, 1000);
      assert(body.instanceId === 1 || body.instanceId === 2);
      return reward();
    } }, [festival]);
    const ledger = ledgerFor('deal'), rows = [];
    await doubleDanActivity(client, config, context('doubleDanDeal', ledger, rows));
    const deal = calls.filter(call => call.name === 'ClaimDailyCombGiftRequest');
    assert.equal(deal.length, 1);
    assert.deepEqual(deal.map(call => call.body.instanceId), [1]);
    assert.deepEqual(festival.subActivity.filter(sub => sub.subActivityType === 6).map(sub => sub.dailyCombGift.boughtGiftId), [[1000], []]);
    await doubleDanActivity(client, config, context('doubleDanDeal', ledger, rows));
    assert.equal(calls.filter(call => call.name === 'ClaimDailyCombGiftRequest').length, 1);
    await doubleDanActivity(client, config, context('doubleDanFeastDeal', ledger, rows));
    const feastDeal = calls.filter(call => call.name === 'ClaimDailyCombGiftRequest');
    assert.equal(feastDeal.length, 2);
    assert.deepEqual(feastDeal.map(call => call.body.instanceId), [1, 2]);
    assert.deepEqual(festival.subActivity.filter(sub => sub.subActivityType === 6).map(sub => sub.dailyCombGift.boughtGiftId), [[1000], [1000]]);
    await doubleDanActivity(client, config, context('doubleDanFeastDeal', ledger, rows));
    assert.equal(calls.filter(call => call.name === 'ClaimDailyCombGiftRequest').length, 2);
  });

  await test('圣诞星愿每日礼包只领 instanceId=1 的免费包，不领盛宴狂欢包', async () => {
    const festival = makeFestival();
    const { client, calls } = makeClient({ ClaimFreeSelectGiftRequest: body => {
      assert.deepEqual(body, { activityId: wire, giftId: 1000 });
      return reward();
    } }, [festival]);
    const ledger = ledgerFor('wish'), rows = [];
    await doubleDanActivity(client, config, context('doubleDanWish', ledger, rows));
    assert.equal(calls.filter(call => call.name === 'ClaimFreeSelectGiftRequest').length, 1);
    const groups = festival.subActivity.filter(sub => sub.subActivityType === 10);
    assert.equal(groups[0].dailySelectGift.boughtTimes[1000], 1);
    assert.deepEqual(groups[1].dailySelectGift.boughtTimes, {});
    await doubleDanActivity(client, config, context('doubleDanWish', ledger, rows));
    assert.equal(calls.filter(call => call.name === 'ClaimFreeSelectGiftRequest').length, 1);
  });

  const adPlayer = { ...player, level: 61 };
  const adSettings = () => ({ ads: { waitSeconds: 0.001 } });
  const adContext = (key, ledger, rows, extra = {}) => ({
    ...context(key, ledger, rows), player: adPlayer, settings: adSettings,
    clientInfo: { appId: '14021170', channelId: '1400', originVersion: '81' }, ...extra,
  });
  const wishGroup = festival => festival.subActivity.find(sub => sub.subActivityType === 10 && Number(sub.instanceId) === 1);
  const rejectWith = (name, text) => Object.assign(new Error('server prompt: ' + text),
    { prompt: { prompt: 5, args: [text], style: 1 }, request: name });

  await test('圣诞星愿每日礼包含看广告礼包：免费包后按 ADV_FESTIVAL_GIFT 申请广告并领取，不买付费包', async () => {
    const festival = makeFestival();
    const { client, calls } = makeClient({
      ClaimFreeSelectGiftRequest: body => {
        assert.deepEqual(body, { activityId: wire, giftId: 1000 });
        return reward();
      },
      FirstChargeRequest: () => ({ firstCharge: { record: [] } }),
      WatchAdvRequest: body => {
        assert.deepEqual(body, { type: 3, id: 1006 });
        return {};
      },
      GotAdvRewardRequest: body => {
        assert.deepEqual(body, { type: 3, id: 1006 });
        return reward();
      },
    }, [festival]);
    const ledger = ledgerFor('wish-ad'), rows = [];
    const ctx = adContext('doubleDanWish', ledger, rows);
    await doubleDanActivity(client, adConfig, ctx);
    assert.deepEqual(calls.map(call => call.name),
      ['ClaimFreeSelectGiftRequest', 'FirstChargeRequest', 'WatchAdvRequest', 'GotAdvRewardRequest']);
    assert.deepEqual(wishGroup(festival).dailySelectGift.boughtTimes, { 1000: 1, 1006: 1 });
    assert.deepEqual(festival.subActivity.find(sub => sub.subActivityType === 10 && sub.instanceId === 2).dailySelectGift.boughtTimes, {});
    assert.equal(calls.filter(call => call.name === 'ClaimFreeSelectGiftRequest').length, 1,
      '广告礼包不能误发免费领取请求');
    const records = ledger.keyRecords();
    const adKeys = Object.keys(records).filter(key => key.startsWith('double-dan-wish:') && key.endsWith(':1006'));
    assert.equal(adKeys.length, 1);
    assert.equal(records[adKeys[0]].confirmed, true);
    assert.equal(records[adKeys[0]].details.request, 'GotAdvRewardRequest');
    const before = calls.length;
    await doubleDanActivity(client, adConfig, ctx);
    assert.equal(calls.length, before, '两种礼包都领完后不再申请广告');
  });

  await test('圣诞星愿广告礼包未看完会冷却且不算已领；冷却期间不重复申请', async () => {
    const festival = makeFestival();
    wishGroup(festival).dailySelectGift.boughtTimes = { 1000: 1 };
    let watches = 0;
    const { client } = makeClient({
      FirstChargeRequest: () => ({ firstCharge: { record: [] } }),
      WatchAdvRequest: () => { watches++; return {}; },
      GotAdvRewardRequest: () => { throw rejectWith('GotAdvRewardRequest', 'adv not finished'); },
    }, [festival]);
    const ledger = ledgerFor('wish-ad-unfinished'), rows = [];
    const ctx = adContext('doubleDanWish', ledger, rows);
    await doubleDanActivity(client, adConfig, ctx);
    assert.equal(watches, 1);
    assert(rows.some(entry => entry.skipped && entry.reason === AD_NOT_FINISHED_REASON));
    assert.equal(wishGroup(festival).dailySelectGift.boughtTimes[1006], undefined, '广告未看完不能算已领');
    assert(!Object.keys(ledger.keyRecords()).some(key => key.endsWith(':1006')), '未看完不保留已确认或待确认记录');
    await doubleDanActivity(client, adConfig, ctx);
    assert.equal(watches, 1, '冷却期间不重复申请广告');
    assert(rows.some(entry => entry.skipped && entry.reason === AD_PACED_REASON));
  });

  await test('圣诞星愿广告礼包被服务器以已领拒绝时，今天不再反复申请广告', async () => {
    const festival = makeFestival();
    wishGroup(festival).dailySelectGift.boughtTimes = { 1000: 1 };
    let watches = 0;
    const { client, calls } = makeClient({
      FirstChargeRequest: () => ({ firstCharge: { record: [] } }),
      WatchAdvRequest: () => { watches++; return {}; },
      GotAdvRewardRequest: () => { throw rejectWith('GotAdvRewardRequest', 'already claimed'); },
    }, [festival]);
    const ledger = ledgerFor('wish-ad-rejected'), rows = [];
    await doubleDanActivity(client, adConfig, adContext('doubleDanWish', ledger, rows));
    assert.equal(watches, 1);
    assert(rows.some(entry => entry.status === 'rejected'));
    assert.equal(wishGroup(festival).dailySelectGift.boughtTimes[1006], 1, '拒绝后按今日已处理');
    const before = calls.length;
    await doubleDanActivity(client, adConfig, adContext('doubleDanWish', ledger, rows));
    assert.equal(calls.length, before);
    assert.equal(watches, 1);
  });

  await test('圣诞星愿广告礼包结果不明时保留账本，下次不会为同一礼包重看广告', async () => {
    const festival = makeFestival();
    wishGroup(festival).dailySelectGift.boughtTimes = { 1000: 1 };
    let watches = 0, sends = 0;
    const { client } = makeClient({
      FirstChargeRequest: () => ({ firstCharge: { record: [] } }),
      WatchAdvRequest: () => { watches++; return {}; },
      GotAdvRewardRequest: () => { sends++; throw new Error('timeout'); },
    }, [festival]);
    const ledger = ledgerFor('wish-ad-unknown'), rows = [];
    const ctx = adContext('doubleDanWish', ledger, rows);
    await doubleDanActivity(client, adConfig, ctx);
    assert.equal(sends, 1);
    assert.equal(watches, 1);
    assert.equal(wishGroup(festival).dailySelectGift.boughtTimes[1006], undefined);
    assert(Object.keys(ledger.keyRecords()).some(key => key.endsWith(':1006') && ledger.keyRecords()[key].confirmed === false));
    await doubleDanActivity(client, adConfig, ctx);
    assert.equal(sends, 1, '未知结果不能重发领取');
    assert.equal(watches, 1, '未知结果也不能再次申请广告');
  });

  await test('圣诞星愿广告等待中关闭开关则不发送领奖请求', async () => {
    const festival = makeFestival();
    wishGroup(festival).dailySelectGift.boughtTimes = { 1000: 1 };
    let open = true;
    const { client, calls } = makeClient({
      FirstChargeRequest: () => ({ firstCharge: { record: [] } }),
      WatchAdvRequest: () => { setTimeout(() => { open = false; }, 2); return {}; },
    }, [festival]);
    const ledger = ledgerFor('wish-ad-paused'), rows = [];
    await doubleDanActivity(client, adConfig, adContext('doubleDanWish', ledger, rows,
      { enabled: () => open, settings: () => ({ ads: { waitSeconds: 0.04 } }) }));
    assert.equal(calls.filter(call => call.name === 'GotAdvRewardRequest').length, 0);
    assert(rows.some(entry => entry.skipped && entry.reason === AD_PAUSED_REASON));
    assert.equal(wishGroup(festival).dailySelectGift.boughtTimes[1006], undefined);
    assert(!Object.keys(ledger.keyRecords()).some(key => key.endsWith(':1006')));
  });

  await test('圣诞星愿广告礼包与其它等待式广告共用每轮 1 次额度，活动状态行显示免费与广告可领', async () => {
    const festival = makeFestival();
    wishGroup(festival).dailySelectGift.boughtTimes = { 1000: 1 };
    const { client, calls } = makeClient({
      FirstChargeRequest: () => ({ firstCharge: { record: [] } }),
    }, [festival]);
    const ledger = ledgerFor('wish-ad-paced'), rows = [];
    beginAdRound(client);
    assert.equal(takeAdSlot(client, { waitMs: 1 }), true);
    await doubleDanActivity(client, adConfig, adContext('doubleDanWish', ledger, rows));
    assert.equal(calls.some(call => call.name === 'WatchAdvRequest'), false);
    assert(rows.some(entry => entry.skipped && entry.reason === AD_PACED_REASON));

    const status = await doubleDanStatus(client, adConfig, festival, player);
    assert(status.ready === true);
    assert(status.lines.some(line => line.includes('圣诞星愿每日礼包') && line.includes('广告 1 个')));
  });

  await test('活动页手动执行圣诞星愿也会带上渠道信息并领取广告礼包', async () => {
    const festival = makeFestival();
    const { client, calls } = makeClient({
      ClaimFreeSelectGiftRequest: () => reward(),
      FirstChargeRequest: () => ({ firstCharge: { record: [] } }),
      WatchAdvRequest: () => ({}),
      GotAdvRewardRequest: () => reward(),
    }, [festival]);
    const ledger = ledgerFor('manual-wish-ad');
    await runActivity(client, adConfig, { activityId: 'festival:20261201', taskKey: 'doubleDanWish',
      enabled: () => true, player: adPlayer, ledger, report: () => {},
      getSettings: () => ({ ads: { waitSeconds: 0.001 } }),
      channel: { clientInfo: { channelId: '1400' } } });
    assert(calls.some(call => call.name === 'GotAdvRewardRequest' && call.body.id === 1006));
    assert.deepEqual(wishGroup(festival).dailySelectGift.boughtTimes, { 1000: 1, 1006: 1 });
  });

  await test('每天领一个号码先读详情，当天已领免费号码后不再抽', async () => {
    const festival = makeFestival();
    let drawn = false;
    const { client, calls } = makeClient({
      QueryKoiDetailRequest: body => {
        assert.deepEqual(body, { activityId: wire });
        return { detail: { today: { ticket: drawn ? [{ source: 1, number: 12345 }] : [] }, drawTime: now() + 3600 } };
      },
      DrawKoiTicketRequest: body => {
        assert.deepEqual(body, { activityId: wire });
        drawn = true;
        return { activityId: wire, ticket: { source: 1, number: 12345, prize: 5 } };
      },
    }, [festival]);
    const ledger = ledgerFor('koi'), rows = [];
    await doubleDanActivity(client, config, context('doubleDanKoi', ledger, rows));
    assert.equal(calls.filter(call => call.name === 'DrawKoiTicketRequest').length, 1);
    await doubleDanActivity(client, config, context('doubleDanKoi', ledger, rows));
    assert.equal(calls.filter(call => call.name === 'DrawKoiTicketRequest').length, 1);
    assert.equal(calls.filter(call => call.name === 'QueryKoiDetailRequest').length, 2);
  });

  await test('圣诞派对只领已解锁图鉴、图鉴组和已达到的进度，不移动或生产棋子', async () => {
    const festival = makeFestival();
    const state = {
      collection: [{ pieceId: 'p1', claimed: false }, { pieceId: 'p2', claimed: false }],
      claimedGroup: [], progressClaimed: 0,
    };
    const { client, calls } = makeClient({
      MergePartyInfoRequest: () => ({ state }),
      MergePartyClaimPieceRequest: body => {
        state.collection.find(item => item.pieceId === body.pieceId).claimed = true;
        return reward();
      },
      MergePartyClaimGroupRequest: body => { state.claimedGroup.push(body.groupId); return reward(); },
      MergePartyClaimProgressRequest: body => { state.progressClaimed = body.tier; return reward(); },
    }, [festival]);
    const ledger = ledgerFor('party'), rows = [];
    await doubleDanActivity(client, config, context('doubleDanParty', ledger, rows));
    assert.deepEqual(calls.map(call => call.name), [
      'MergePartyInfoRequest',
      'MergePartyClaimPieceRequest', 'MergePartyClaimPieceRequest',
      'MergePartyClaimGroupRequest',
      'MergePartyClaimProgressRequest', 'MergePartyClaimProgressRequest',
    ]);
    assert.deepEqual(calls.slice(1).map(call => call.body), [
      { pieceId: 'p1' }, { pieceId: 'p2' }, { groupId: 'g1' }, { tier: 1 }, { tier: 2 },
    ]);
    assert.equal(state.progressClaimed, 2);
    assert.deepEqual(state.claimedGroup, ['g1']);
    assert(state.collection.every(item => item.claimed));
    const before = calls.length;
    await doubleDanActivity(client, config, context('doubleDanParty', ledger, rows));
    assert.equal(calls.length, before + 1, '只应新增一次只读查询');
    assert.equal(calls.at(-1).name, 'MergePartyInfoRequest');
  });

  await test('圣诞派对战令只领取已达标档位，并在已购通行证时一并领取付费奖励', async () => {
    const festival = makeFestival();
    let state = { got: [], activePay: true, score: 2, endTime: now() + 3600 };
    const { client, calls } = makeClient({
      BattlePassRequest: body => {
        assert.deepEqual(body, { type: 12 });
        return state;
      },
      BattlePassGotRewardRequest: body => {
        assert.deepEqual(body, { type: 12 });
        state = { ...state, got: [{ id: 1, freeGot: true, payGot: true }] };
        return { got: state.got, ...reward() };
      },
    }, [festival]);
    const ledger = ledgerFor('party-pass'), rows = [];
    await doubleDanActivity(client, config, context('doubleDanPartyPass', ledger, rows));
    assert.equal(calls.filter(call => call.name === 'BattlePassGotRewardRequest').length, 1);
    await doubleDanActivity(client, config, context('doubleDanPartyPass', ledger, rows));
    assert.equal(calls.filter(call => call.name === 'BattlePassGotRewardRequest').length, 1);
  });

  await test('领取结果不明时保留账本记录，同一期同一礼包不重复发送', async () => {
    const festival = makeFestival();
    festival.subActivity = festival.subActivity.filter(sub => sub.subActivityType === 10 && Number(sub.instanceId) === 1);
    let sends = 0;
    const { client, calls } = makeClient({
      ClaimFreeSelectGiftRequest: () => { sends++; throw new Error('timeout'); },
    }, [festival]);
    const ledger = ledgerFor('unknown'), rows = [];
    await doubleDanActivity(client, config, context('doubleDanWish', ledger, rows));
    assert.equal(sends, 1);
    await doubleDanActivity(client, config, context('doubleDanWish', ledger, rows));
    assert.equal(sends, 1);
    assert.equal(calls.filter(call => call.name === 'ClaimFreeSelectGiftRequest').length, 1);
    assert(festival.subActivity[0].dailySelectGift.boughtTimes[1000] === undefined);
    assert(rows.some(entry => entry.status === 'unknown' || entry.ok === false));
  });

  await test('活动页的手动执行走同一套双旦领取逻辑', async () => {
    const festival = makeFestival();
    const { client, calls } = makeClient({ ClaimActivityDailyCheckInRewardRequest: () => ({ checkId: [1], ...reward() }) }, [festival]);
    const ledger = ledgerFor('manual'), rows = [];
    const result = await runActivity(client, config, { activityId: 'festival:20261201', taskKey: 'doubleDanSign',
      enabled: () => true, player, ledger, report: entry => rows.push(entry) });
    assert.equal(calls.filter(call => call.name === 'ClaimActivityDailyCheckInRewardRequest').length, 1);
    assert(result.results.some(entry => entry.ok));
    assert(rows.length > 0);
  });

  await test('状态行区分可领与待同步，并提示双旦的活跃值、号码和圣诞派对进度', async () => {
    const festival = makeFestival();
    const state = { collection: [{ pieceId: 'p1', claimed: false }, { pieceId: 'p2', claimed: false }], claimedGroup: [], progressClaimed: 0 };
    const { client } = makeClient({
      MergePartyInfoRequest: () => ({ state }),
      BattlePassRequest: () => ({ got: [], activePay: false, score: 2, endTime: now() + 3600 }),
    }, [festival]);
    const status = await doubleDanStatus(client, config, festival, player);
    assert.equal(status.ready, true);
    assert(status.lines.some(line => line.includes('每日签到')));
    assert(status.lines.some(line => line.includes('活跃值')));
    assert(status.lines.some(line => line.includes('每日特惠')));
    assert(status.lines.some(line => line.includes('圣诞星愿每日礼包')));
    assert(status.lines.some(line => line.includes('今日号码')));
    assert(status.lines.some(line => line.includes('圣诞派对')));
    assert(status.lines.some(line => line.includes('圣诞派对战令')));
    assert(status.lines.some(line => line.includes('美食盛宴')));
    assert(status.lines.some(line => line.includes('美食积分奖励')));
    assert(status.lines.some(line => line.includes('美食战令')));
    assert(status.lines.some(line => line.includes('美食今日排名')));
    assert(status.lines.some(line => line.includes('超值礼包')));
    assert(status.lines.some(line => line.includes('美食互助') && line.includes('0/10')));
  });

  await test('已结束的圣诞派对战令不会再被状态行标成可领', async () => {
    for (const endTime of [now() - 1, 0, undefined]) {
      const festival = makeFestival();
      festival.subActivity = festival.subActivity.filter(sub => sub.subActivityType === 31);
      const { client } = makeClient({
        MergePartyInfoRequest: () => ({ state: { collection: [], claimedGroup: [], progressClaimed: 2 } }),
        BattlePassRequest: () => ({ got: [], activePay: true, score: 2, endTime }),
      }, [festival]);
      const status = await doubleDanStatus(client, config, festival, player);
      assert.equal(status.ready, false, 'endTime=' + endTime);
      assert(status.lines.some(line => line.includes('圣诞派对战令') && /未开放|已结束/.test(line)));
      assert(!status.lines.some(line => line.includes('圣诞派对战令') && line.includes('可领')));
    }
  });

  await test('开启圣诞袜自动种植后，有种子会种到空农田且不会重复占用已种地块', async () => {
    const festival = makeFestival();
    let planted = false;
    const sent = [];
    const { client, calls } = makeClient({
      OnWaterRequest: () => ({
        autoFarming: false,
        building: [{ buildingId: '1农田', level: 1, buildStartTime: 0, buildFinishTime: 0,
          farm: planted ? { productId: '活动26双旦_圣诞袜', ripeTime: now() + 5400, plantTime: now() }
            : { productId: '', ripeTime: 0, plantTime: 0 } }],
      }),
      AllItemRequest: () => ({ items: [{ itemId: '活动26双旦_圣诞种子', num: planted ? 0 : 2 }] }),
      FarmPlantRequest: body => {
        sent.push(body);
        planted = true;
        return {};
      },
    }, [festival]);
    const ledger = ledgerFor('plant'), rows = [];
    await doubleDanActivity(client, config, context('doubleDanPlant', ledger, rows));
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0], { args: [{ buildingId: '1农田', productId: '活动26双旦_圣诞袜' }] });
    assert(planted);
    assert(rows.some(entry => entry.ok && /种圣诞袜/.test(entry.label)));
    const before = calls.filter(call => call.name === 'FarmPlantRequest').length;
    await doubleDanActivity(client, config, context('doubleDanPlant', ledger, rows));
    assert.equal(calls.filter(call => call.name === 'FarmPlantRequest').length, before);
  });

  await test('圣诞袜自动种植没有种子或活动窗口未开时不发播种请求', async () => {
    const festival = makeFestival();
    const { client: noSeed, calls: noSeedCalls } = makeClient({
      OnWaterRequest: () => ({ autoFarming: false, building: [{ buildingId: '1农田', level: 1,
        buildStartTime: 0, buildFinishTime: 0, farm: { productId: '' } }] }),
      AllItemRequest: () => ({ items: [{ itemId: '活动26双旦_圣诞种子', num: 0 }] }),
    }, [festival]);
    const ledger = ledgerFor('plant-no-seed'), rows = [];
    await doubleDanActivity(noSeed, config, context('doubleDanPlant', ledger, rows));
    assert.equal(noSeedCalls.filter(call => call.name === 'FarmPlantRequest').length, 0);
    assert(rows.some(entry => entry.skipped && /没有圣诞袜种子/.test(entry.reason)));

    const closed = makeFestival();
    closed.limitTimeItem = [{ item: '2026双旦活动', openTime: now() - 3600, closeTime: now() - 1 }];
    const { client, calls } = makeClient({}, [closed]);
    const closedRows = [];
    await doubleDanActivity(client, config, context('doubleDanPlant', ledgerFor('plant-closed'), closedRows));
    assert.equal(calls.length, 0);
    assert(closedRows.some(entry => entry.skipped && /未开放/.test(entry.reason)));
    assert(!isActivityTaskAvailable('doubleDanPlant', { festivals: [closed] }));
    assert(isActivityTaskAvailable('doubleDanPlant', { festivals: [festival] }));
  });

  await test('圣诞星愿自动许愿目标默认不许愿，旧存档补默认值，策略同步控制任务开关且非法值被拒绝', () => {
    const settings = defaultSettings();
    assert.equal(settings.eventActions.doubleDanWishTarget, 'none');
    assert.equal(settings.schedule.doubleDanMakeWish, false);
    assert.deepEqual([...doubleDanWishTargets], ['none', 'all', '1', '2', '3', '10', '20', '50', '100']);
    for (const target of doubleDanWishTargets) {
      settings.eventActions.doubleDanWishTarget = target;
      const validated = validateSettings(settings);
      assert.equal(validated.eventActions.doubleDanWishTarget, target);
      assert.equal(validated.schedule.doubleDanMakeWish, target !== 'none');
    }
    const legacy = structuredClone(settings);
    delete legacy.eventActions.doubleDanWishTarget;
    delete legacy.schedule.doubleDanMakeWish;
    assert.equal(validateSettings(legacy).eventActions.doubleDanWishTarget, 'none');
    assert.equal(validateSettings(legacy).schedule.doubleDanMakeWish, false);
    legacy.eventActions.doubleDanWishTarget = '20';
    assert.equal(validateSettings(legacy).eventActions.doubleDanWishTarget, '20');
    assert.equal(validateSettings(legacy).schedule.doubleDanMakeWish, true);
    settings.eventActions.doubleDanWishTarget = 'not-a-target';
    assert.throws(() => validateSettings(settings), /有效选项/);
  });

  await test('圣诞星愿自动许愿全部使用会按客户端 50/10/1 批量耗尽礼券并选定当前赛季自选大奖', async () => {
    const festival = makeFestival();
    const detail = festival.subActivity.find(sub => sub.subActivityType === 19).cakeDetail;
    const wish = wishClient(festival, { stock: 57 });
    const ledger = ledgerFor('cake-all'), rows = [];
    await doubleDanActivity(wish.client, config, context('doubleDanMakeWish', ledger, rows, {
      settings: () => ({ eventActions: { doubleDanWishTarget: 'all' } }),
    }));
    const spins = wish.calls.filter(call => call.name === 'SpinCakeLotteryRequest');
    assert.deepEqual(spins.map(call => call.body.num), [50, 1, 1, 1, 1, 1, 1, 1]);
    assert(spins.every(call => JSON.stringify(call.body.activityId) === JSON.stringify(automationWireId('20261201'))));
    assert(spins.every(call => call.body.selectedReward[21] === 100102), '选择当前赛季可用且未达已选上限的首个奖励');
    assert.equal(detail.times, 60);
    assert.equal(detail.cakeScore, 670);
    assert.equal(wish.stock, 0);
    assert.equal(wish.calls.filter(call => call.name === 'ActivityRankRequest').length, 1);
    assert.equal(rows.filter(entry => entry.ok && entry.status === 'confirmed').length, 9);
    assert.match(rows.at(-1).reason, /已使用全部许愿券（共 57 张），当前未上榜/);
  });

  await test('圣诞星愿自选大奖达到 selectCount 上限后会换用下一个可用奖励', async () => {
    const festival = makeFestival();
    const detail = festival.subActivity.find(sub => sub.subActivityType === 19).cakeDetail;
    detail.selectUsed = { 100102: 1 };
    const wish = wishClient(festival, { stock: 10 });
    const rows = [];
    await doubleDanActivity(wish.client, config, context('doubleDanMakeWish', ledgerFor('cake-choice'), rows, {
      settings: () => ({ eventActions: { doubleDanWishTarget: 'all' } }),
    }));
    const spins = wish.calls.filter(call => call.name === 'SpinCakeLotteryRequest');
    assert.equal(spins.length, 1);
    assert.equal(spins[0].body.num, 10);
    assert.deepEqual(spins[0].body.selectedReward, { 21: 100103 });
    assert.equal(detail.times, 13);
  });

  await test('圣诞星愿排名目标未达成时逐张许愿并复查排行榜，达标后停止并不再消耗剩余礼券', async () => {
    const festival = makeFestival();
    const detail = festival.subActivity.find(sub => sub.subActivityType === 19).cakeDetail;
    const ranks = [5, 2];
    const scheduler = beijingNightScheduler(now());
    const wish = wishClient(festival, { stock: 5, rank: () => ranks.shift() });
    const rows = [];
    await doubleDanActivity(wish.client, config, context('doubleDanMakeWish', ledgerFor('cake-rank'), rows, {
      settings: () => ({ eventActions: { doubleDanWishTarget: '3' } }), scheduler,
    }));
    const spins = wish.calls.filter(call => call.name === 'SpinCakeLotteryRequest');
    assert.equal(spins.length, 1);
    assert.equal(spins[0].body.num, 1);
    assert.equal(wish.calls.filter(call => call.name === 'ActivityRankRequest').length, 2);
    assert(wish.calls.filter(call => call.name === 'ActivityRankRequest')
      .every(call => call.body.type === 4 && call.body.page === 1
        && JSON.stringify(call.body.activityId) === JSON.stringify(automationWireId('20261201'))));
    assert.equal(detail.times, 4);
    assert.equal(wish.stock, 4, '达到目标后剩余礼券保留');
    assert.equal(scheduler.deferred.length, 1);
    assert.equal(scheduler.deferred[0].key, 'doubleDanMakeWish');
    assert.equal(scheduler.deferred[0].until, scheduler.nextDay());
    assert(rows.some(entry => entry.ok && entry.status === 'confirmed'));
    assert.match(rows.at(-1).reason, /已达到排名前3目标，当前排名第 2 名（积分 1000）/);
    assert.deepEqual(stepObservation(rows.at(-1)).state, 'ok');
    assert.match(stepObservation(rows.at(-1)).text, /当前排名第 2 名（积分 1000）/);
  });

  await test('圣诞星愿排名目标开始时已达标则不用礼券，未上榜时先用一张再复查', async () => {
    const already = makeFestival();
    const scheduler = beijingNightScheduler(now());
    const wish = wishClient(already, { stock: 10, rank: 8 });
    const rows = [];
    await doubleDanActivity(wish.client, config, context('doubleDanMakeWish', ledgerFor('cake-rank-met'), rows, {
      settings: () => ({ eventActions: { doubleDanWishTarget: '10' } }), scheduler,
    }));
    assert.equal(wish.calls.filter(call => call.name === 'SpinCakeLotteryRequest').length, 0);
    assert.equal(wish.stock, 10);
    assert(rows.some(entry => entry.skipped && /第 8/.test(entry.reason) && /排名前10/.test(entry.reason)));
    assert.equal(scheduler.deferred.length, 1);

    const unranked = makeFestival();
    const detail = unranked.subActivity.find(sub => sub.subActivityType === 19).cakeDetail;
    const ranks = [null, 95];
    const second = wishClient(unranked, { stock: 2, rank: () => ranks.shift() });
    const secondRows = [];
    await doubleDanActivity(second.client, config, context('doubleDanMakeWish', ledgerFor('cake-unranked'), secondRows, {
      settings: () => ({ eventActions: { doubleDanWishTarget: '100' } }), scheduler: beijingNightScheduler(now()),
    }));
    const spins = second.calls.filter(call => call.name === 'SpinCakeLotteryRequest');
    assert.equal(spins.length, 1);
    assert.equal(spins[0].body.num, 1);
    assert.equal(second.calls.filter(call => call.name === 'ActivityRankRequest').length, 2);
    assert.equal(detail.times, 4);
    assert.equal(second.stock, 1);
  });

  await test('北京时间 23:00–24:00 结算期间不使用许愿券并把下次检查排到次日零点', async () => {
    const { offsetMs, serverNow } = beijingClockOffset(23, 10);
    const festival = openFestivalAt(makeFestival(), serverNow);
    const scheduler = beijingNightScheduler(serverNow);
    const wish = wishClient(festival, { stock: 10, offsetMs, rank: 99 });
    const rows = [];
    await doubleDanActivity(wish.client, config, context('doubleDanMakeWish', ledgerFor('cake-night'), rows, {
      settings: () => ({ eventActions: { doubleDanWishTarget: 'all' } }), scheduler,
    }));
    assert.equal(wish.calls.filter(call => call.name === 'SpinCakeLotteryRequest').length, 0);
    assert.equal(wish.stock, 10);
    assert(rows.some(entry => entry.skipped && /23:00/.test(entry.reason) && /结算/.test(entry.reason)));
    assert.match(rows.at(-1).reason, /当前排名第 99 名（积分 1000）/);
    assert.equal(scheduler.deferred.length, 1);
    assert.equal(scheduler.deferred[0].until, scheduler.nextDay());
  });

  await test('排名模式许愿过程中跨入 23 点会立即停止后续用券', async () => {
    const start = beijingClockOffset(22, 55);
    const night = beijingClockOffset(23, 5);
    const festival = openFestivalAt(makeFestival(), start.serverNow);
    const wish = wishClient(festival, { stock: 5, offsetMs: start.offsetMs, rank: 200 });
    const original = wish.client.request.bind(wish.client);
    let spins = 0;
    wish.client.request = async (name, body, response) => {
      const reply = await original(name, body, response);
      if (name === 'SpinCakeLotteryRequest') {
        spins++;
        wish.client.serverClockOffsetMs = night.offsetMs;
      }
      return reply;
    };
    const scheduler = beijingNightScheduler(start.serverNow);
    const rows = [];
    await doubleDanActivity(wish.client, config, context('doubleDanMakeWish', ledgerFor('cake-cross-night'), rows, {
      settings: () => ({ eventActions: { doubleDanWishTarget: '10' } }), scheduler,
    }));
    assert.equal(spins, 1);
    assert.equal(festival.subActivity.find(sub => sub.subActivityType === 19).cakeDetail.times, 4);
    assert.equal(scheduler.deferred.length, 1);
    assert(scheduler.deferred[0].until >= night.serverNow);
    assert(rows.some(entry => entry.ok && entry.status === 'confirmed'));
    assert.match(rows.at(-1).reason, /23:00–24:00 排行榜结算，不使用许愿券，当前排名第 200 名/);
  });

  await test('圣诞星愿许愿结果未知时保留账本，状态未变不重复发送，重新读到进度后确认并继续', async () => {
    const festival = makeFestival();
    const detail = festival.subActivity.find(sub => sub.subActivityType === 19).cakeDetail;
    let timeout = true;
    const wish = wishClient(festival, {
      stock: 1,
      spin: () => {
        if (timeout) { timeout = false; return { throwError: new Error('请求超时') }; }
        return null;
      },
    });
    const ledger = ledgerFor('cake-unknown'), rows = [];
    const run = () => doubleDanActivity(wish.client, config,
      context('doubleDanMakeWish', ledger, rows, { settings: () => ({ eventActions: { doubleDanWishTarget: 'all' } }) }));
    await run();
    assert.equal(wish.calls.filter(call => call.name === 'SpinCakeLotteryRequest').length, 1);
    assert(rows.some(entry => entry.ok === false && entry.status === 'unknown'));
    await run();
    assert.equal(wish.calls.filter(call => call.name === 'SpinCakeLotteryRequest').length, 1, '结果待确认时不重复许愿');
    // 模拟重连后服务器快照显示前次许愿已到账，同时账号又获得一张新礼券。
    detail.times += 1;
    detail.cakeScore += 10;
    await run();
    assert.equal(wish.calls.filter(call => call.name === 'SpinCakeLotteryRequest').length, 2);
    assert.equal(detail.times, 5);
    assert(rows.some(entry => entry.reason === '已回读确认前次操作'));
    assert(!Object.values(ledger.keyRecords()).some(record => !record.confirmed && !record.expired));
  });

  await test('圣诞星愿可用子活动未开放时自动许愿任务不可用也不发送请求', async () => {
    const festival = makeFestival();
    festival.subActivity = festival.subActivity.filter(sub => sub.subActivityType !== 19);
    assert(!isActivityTaskAvailable('doubleDanMakeWish', { festivals: [festival] }));
    assert(isActivityTaskAvailable('doubleDanWish', { festivals: [festival] }));
    const wish = wishClient(festival, { stock: 10 });
    const rows = [];
    await doubleDanActivity(wish.client, config, context('doubleDanMakeWish', ledgerFor('cake-closed'), rows));
    assert.equal(wish.calls.length, 0);
    assert(rows.some(entry => entry.skipped && /未开放/.test(entry.reason)));
    const open = makeFestival();
    const none = wishClient(open, { stock: 10 });
    const noneRows = [];
    await doubleDanActivity(none.client, config, context('doubleDanMakeWish', ledgerFor('cake-none'), noneRows));
    assert.equal(none.calls.length, 0, '默认不许愿不发送任何请求');
    assert(noneRows.some(entry => entry.skipped && /不许愿/.test(entry.reason)));
  });

  await test('活动页圣诞星愿许愿目标控件显示全部选项并保存到对应账号接口', async () => {
    const script = fs.readFileSync(new URL('../src/ui/activities.js', import.meta.url), 'utf8');
    const start = script.indexOf('function wishTargetSelect(');
    const end = script.indexOf('\nfunction syncActivityTask(', start);
    assert(start >= 0 && end > start);
    const calls = [], errors = [];
    const select = {
      value: '', disabled: false, options: [],
      appendChild(option) { this.options.push(option); return option; },
      setAttribute() {},
    };
    let rejectCall = false;
    const context = {
      activitiesData: { doubleDanWishTarget: 'none' }, activitiesAccount: 'acc',
      savingDoubleDanWishTargets: new Set(),
      component(tag) {
        assert.equal(tag, 'ui-select');
        return { classList: { add() {} }, querySelector: name => { assert.equal(name, 'select'); return select; } };
      },
      el(tag, cls, text) { return { tag, cls, text, value: '', appendChild() {} }; },
      async call(url, options) {
        calls.push({ url, method: options.method, body: JSON.parse(options.body) });
        if (rejectCall) throw new Error('保存失败');
        return { doubleDanWishTarget: JSON.parse(options.body).doubleDanWishTarget };
      },
      mutateConsoleValue(slice, key, change) {
        assert.equal(slice, 'activities'); assert.equal(key, 'activitiesData'); change(context.activitiesData);
      },
      reportError(error) { errors.push(error.message); },
    };
    const wishTargetSelect = vm.runInNewContext(script.slice(start, end) + '\nwishTargetSelect;', context);
    const wrapper = wishTargetSelect('acc');
    assert.deepEqual(select.options.map(option => [option.value, option.text]),
      [['none', '不许愿'], ['all', '全部使用'], ['1', '排名第一'], ['2', '排名前2'], ['3', '排名前3'],
        ['10', '排名前10'], ['20', '排名前20'], ['50', '排名前50'], ['100', '排名前100']]);
    assert.equal(select.value, 'none');
    select.value = '20';
    await select.onchange();
    assert.deepEqual(calls[0], { url: '/api/loop/double-dan-wish-target?account=acc', method: 'POST', body: { doubleDanWishTarget: '20' } });
    assert.equal(context.activitiesData.doubleDanWishTarget, '20');
    assert.equal(select.disabled, false);
    assert.equal(context.savingDoubleDanWishTargets.size, 0);
    rejectCall = true;
    select.value = '50';
    await select.onchange();
    assert.equal(select.value, '20');
    assert.equal(context.activitiesData.doubleDanWishTarget, '20');
    assert.equal(errors[0], '保存失败');
    assert.equal(context.savingDoubleDanWishTargets.size, 0);
    assert(wrapper);
    assert(script.includes("task.key !== 'doubleDanMakeWish'"), '自动许愿任务不渲染独立的自动运行开关');
  });

  await test('双旦活动任务分为圣诞狂欢、破浪迎新、圣诞星愿三组且覆盖全部任务', () => {
    assert.deepEqual(doubleDanTaskGroups.map(group => group.label), ['圣诞狂欢', '破浪迎新', '圣诞星愿']);
    const grouped = doubleDanTaskGroups.flatMap(group => group.taskKeys);
    assert.deepEqual([...grouped].sort(), [...doubleDanTaskKeys].sort());
    assert.equal(new Set(grouped).size, grouped.length);
    const newYear = doubleDanTaskGroups.find(group => group.key === 'newYear');
    for (const key of ['doubleDanMakeFood', 'doubleDanFeastPack', 'doubleDanFoodPass', 'doubleDanFoodScore', 'doubleDanFeastDeal']) {
      assert(newYear.taskKeys.includes(key), key);
    }
  });

  await test('美食盛宴做菜目标默认不做菜，旧存档补默认值，策略同步控制任务开关且非法值被拒绝', () => {
    const settings = defaultSettings();
    assert.equal(settings.eventActions.doubleDanFoodTarget, 'none');
    assert.equal(settings.schedule.doubleDanMakeFood, false);
    assert.deepEqual([...doubleDanFoodTargets], ['none', 'daily', '1', '2', '3', '10', '20', '50', '100']);
    for (const target of doubleDanFoodTargets) {
      settings.eventActions.doubleDanFoodTarget = target;
      const validated = validateSettings(settings);
      assert.equal(validated.eventActions.doubleDanFoodTarget, target);
      assert.equal(validated.schedule.doubleDanMakeFood, target !== 'none');
    }
    const legacy = structuredClone(settings);
    delete legacy.eventActions.doubleDanFoodTarget;
    delete legacy.schedule.doubleDanMakeFood;
    assert.equal(validateSettings(legacy).eventActions.doubleDanFoodTarget, 'none');
    assert.equal(validateSettings(legacy).schedule.doubleDanMakeFood, false);
    legacy.eventActions.doubleDanFoodTarget = '20';
    assert.equal(validateSettings(legacy).eventActions.doubleDanFoodTarget, '20');
    assert.equal(validateSettings(legacy).schedule.doubleDanMakeFood, true);
    settings.eventActions.doubleDanFoodTarget = 'not-a-target';
    assert.throws(() => validateSettings(settings), /有效选项/);
  });

  await test('破浪迎新任务按 instanceId=2 判断可用，圣诞狂欢任务按 instanceId=1', () => {
    const festival = makeFestival();
    assert(isActivityTaskAvailable('doubleDanFeastPack', { festivals: [festival] }));
    assert(isActivityTaskAvailable('doubleDanFeastDeal', { festivals: [festival] }));
    assert(isActivityTaskAvailable('doubleDanMakeFood', { festivals: [festival] }));
    const noFeast = makeFestival();
    noFeast.subActivity = noFeast.subActivity.filter(sub => !(sub.subActivityType === 10 && Number(sub.instanceId) === 2));
    assert(!isActivityTaskAvailable('doubleDanFeastPack', { festivals: [noFeast] }));
    assert(isActivityTaskAvailable('doubleDanWish', { festivals: [noFeast] }));
    const noCarnival = makeFestival();
    noCarnival.subActivity = noCarnival.subActivity.filter(sub => !(sub.subActivityType === 10 && Number(sub.instanceId) === 1));
    assert(!isActivityTaskAvailable('doubleDanWish', { festivals: [noCarnival] }));
    assert(isActivityTaskAvailable('doubleDanFeastPack', { festivals: [noCarnival] }));
    const noCarnivalDeal = makeFestival();
    noCarnivalDeal.subActivity = noCarnivalDeal.subActivity.filter(sub => !(sub.subActivityType === 6 && Number(sub.instanceId) === 1));
    assert(!isActivityTaskAvailable('doubleDanDeal', { festivals: [noCarnivalDeal] }));
    assert(isActivityTaskAvailable('doubleDanFeastDeal', { festivals: [noCarnivalDeal] }));
    const noFeastDeal = makeFestival();
    noFeastDeal.subActivity = noFeastDeal.subActivity.filter(sub => !(sub.subActivityType === 6 && Number(sub.instanceId) === 2));
    assert(!isActivityTaskAvailable('doubleDanFeastDeal', { festivals: [noFeastDeal] }));
    assert(isActivityTaskAvailable('doubleDanDeal', { festivals: [noFeastDeal] }));
    const noFood = makeFestival();
    noFood.subActivity = noFood.subActivity.filter(sub => sub.subActivityType !== 21);
    for (const key of ['doubleDanMakeFood', 'doubleDanFoodPass', 'doubleDanFoodScore']) {
      assert(!isActivityTaskAvailable(key, { festivals: [noFood] }), key);
    }
  });

  await test('美食盛宴每天只做推荐菜品，按食材上限制作且不碰普通菜', async () => {
    const festival = makeFestival();
    const food = foodClient(festival, { stock: { 食材A: 5, 食材B: 2 } });
    const ledger = ledgerFor('food-daily'), rows = [];
    await doubleDanActivity(food.client, config, context('doubleDanMakeFood', ledger, rows, {
      settings: () => ({ eventActions: { doubleDanFoodTarget: 'daily' } }),
    }));
    const makes = food.calls.filter(call => call.name === 'MakeFoodRequest');
    assert.equal(makes.length, 1);
    assert.equal(makes[0].body.foodId, 1, '只做 todayFood[0] 推荐菜');
    assert.equal(makes[0].body.count, 2, '按食材上限制作');
    assert.equal(food.detail.score, 100);
    assert.equal(food.detail.makeTimes, 2);
    await doubleDanActivity(food.client, config, context('doubleDanMakeFood', ledger, rows, {
      settings: () => ({ eventActions: { doubleDanFoodTarget: 'daily' } }),
    }));
    assert.equal(food.calls.filter(call => call.name === 'MakeFoodRequest').length, 1, '食材不足后不再制作');
  });

  await test('美食盛宴排名目标逐份做菜并复查日榜，达标后停止', async () => {
    const festival = makeFestival();
    let rank = 20;
    const food = foodClient(festival, {
      stock: { 食材A: 10, 食材B: 10 },
      rank: () => rank,
      make: () => { rank = 8; return null; },
    });
    const ledger = ledgerFor('food-rank'), rows = [];
    const deferred = [];
    await doubleDanActivity(food.client, config, context('doubleDanMakeFood', ledger, rows, {
      settings: () => ({ eventActions: { doubleDanFoodTarget: '10' } }),
      scheduler: { nextDay: () => now() + 86400, defer: (key, until) => deferred.push({ key, until }) },
    }));
    const makes = food.calls.filter(call => call.name === 'MakeFoodRequest');
    assert.equal(makes.length, 1);
    assert.equal(makes[0].body.foodId, 1);
    assert.equal(makes[0].body.count, 1);
    assert.equal(food.detail.score, 50);
    assert(deferred.some(item => item.key === 'doubleDanMakeFood' && item.until === now() + 86400));
    assert(food.calls.filter(call => call.name === 'ActivityRankRequest').length >= 2, '做菜后复查排名');

    const reached = makeFestival();
    const already = foodClient(reached, { stock: { 食材A: 10, 食材B: 10 }, rank: 5 });
    const reachedRows = [];
    await doubleDanActivity(already.client, config, context('doubleDanMakeFood', ledgerFor('food-rank-met'), reachedRows, {
      settings: () => ({ eventActions: { doubleDanFoodTarget: '10' } }),
    }));
    assert.equal(already.calls.filter(call => call.name === 'MakeFoodRequest').length, 0, '已达标不再做菜');
    assert(reachedRows.some(entry => entry.skipped && /已达到/.test(entry.reason)));

    const unranked = makeFestival();
    let unrankedValue = null;
    const first = foodClient(unranked, {
      stock: { 食材A: 10, 食材B: 10 },
      rank: () => unrankedValue,
      make: () => { unrankedValue = 3; return null; },
    });
    await doubleDanActivity(first.client, config, context('doubleDanMakeFood', ledgerFor('food-rank-unranked'), [], {
      settings: () => ({ eventActions: { doubleDanFoodTarget: '10' } }),
    }));
    assert.equal(first.calls.filter(call => call.name === 'MakeFoodRequest').length, 1, '未上榜先做一份再复查');
  });

  await test('美食积分奖励按 claimedId 依次领取并校验 ClaimAccumulateRewardResponse', async () => {
    const festival = makeFestival();
    const detail = festival.subActivity.find(sub => sub.subActivityType === 21).foodDetail;
    detail.score = 120; detail.claimedId = 0;
    const { client, calls } = makeClient({
      QueryFoodDetailRequest: () => ({ detail }),
      ClaimFoodRewardRequest: body => {
        assert.deepEqual(body, { activityId: wire });
        const next = detail.claimedId + 1;
        detail.claimedId = next;
        return { claimedId: next, reward: { asset: [{ id: 'RUBY', num: 1 }] } };
      },
    }, [festival]);
    const ledger = ledgerFor('food-score'), rows = [];
    await doubleDanActivity(client, config, context('doubleDanFoodScore', ledger, rows));
    const claims = calls.filter(call => call.name === 'ClaimFoodRewardRequest');
    assert.equal(claims.length, 2);
    assert(claims.every(call => call.response === 'ClaimAccumulateRewardResponse'));
    assert.equal(detail.claimedId, 2);
    await doubleDanActivity(client, config, context('doubleDanFoodScore', ledger, rows));
    assert.equal(calls.filter(call => call.name === 'ClaimFoodRewardRequest').length, 2, '120 分不能领 200 分档');
  });

  await test('美食战令按 type=8 领取已达标档位，已购通行证时一并领取付费奖励', async () => {
    const festival = makeFestival();
    const state = { got: [], activePay: true, score: 120, endTime: now() + 3600 };
    const { client, calls } = makeClient({
      BattlePassRequest: body => { assert.equal(body.type, 8); return state; },
      BattlePassGotRewardRequest: body => {
        assert.equal(body.type, 8);
        state.got = [
          { id: 1, freeGot: true, payGot: true },
          { id: 2, freeGot: true, payGot: true },
        ];
        return { got: state.got, reward: { asset: [{ id: 'RUBY', num: 1 }] } };
      },
    }, [festival]);
    const ledger = ledgerFor('food-pass'), rows = [];
    await doubleDanActivity(client, config, context('doubleDanFoodPass', ledger, rows));
    const claims = calls.filter(call => call.name === 'BattlePassGotRewardRequest');
    assert.equal(claims.length, 1);
    assert.equal(claims[0].body.type, 8);
    assert.equal(claims[0].response, 'BattlePassGotRewardResponse');
  });

  await test('破浪迎新超值礼包只领 instanceId=2 的免费与广告礼包', async () => {
    const festival = makeFestival();
    const group = festival.subActivity.find(sub => sub.subActivityType === 10 && Number(sub.instanceId) === 2);
    const other = festival.subActivity.find(sub => sub.subActivityType === 10 && Number(sub.instanceId) === 1);
    const { client, calls } = makeClient({
      ClaimFreeSelectGiftRequest: body => {
        assert.deepEqual(body, { activityId: wire, giftId: 2000 });
        return reward();
      },
      FirstChargeRequest: () => ({ firstCharge: { record: [] } }),
      WatchAdvRequest: body => { assert.deepEqual(body, { type: 3, id: 2006 }); return {}; },
      GotAdvRewardRequest: body => {
        assert.deepEqual(body, { type: 3, id: 2006 });
        return reward();
      },
    }, [festival]);
    const ledger = ledgerFor('feast-pack'), rows = [];
    await doubleDanActivity(client, adConfig, adContext('doubleDanFeastPack', ledger, rows));
    assert.equal(calls.filter(call => call.name === 'ClaimFreeSelectGiftRequest').length, 1);
    assert.equal(calls.filter(call => call.name === 'WatchAdvRequest').length, 1);
    assert.equal(calls.filter(call => call.name === 'GotAdvRewardRequest').length, 1);
    assert.equal(group.dailySelectGift.boughtTimes[2000], 1);
    assert.equal(group.dailySelectGift.boughtTimes[2006], 1);
    assert.deepEqual(other.dailySelectGift.boughtTimes, {}, '不碰圣诞星愿 instanceId=1');
  });

  await test('活动页美食做菜目标控件显示全部选项并保存到对应账号接口', async () => {
    const script = fs.readFileSync(new URL('../src/ui/activities.js', import.meta.url), 'utf8');
    const start = script.indexOf('function foodTargetSelect(');
    const end = script.indexOf('\nfunction syncActivityTask(', start);
    assert(start >= 0 && end > start);
    const calls = [], errors = [];
    const select = {
      value: '', disabled: false, options: [],
      appendChild(option) { this.options.push(option); return option; },
      setAttribute() {},
    };
    let rejectCall = false;
    const context = {
      activitiesData: { doubleDanFoodTarget: 'none' }, activitiesAccount: 'acc',
      savingDoubleDanFoodTargets: new Set(),
      component(tag) {
        assert.equal(tag, 'ui-select');
        return { classList: { add() {} }, querySelector: name => { assert.equal(name, 'select'); return select; } };
      },
      el(tag, cls, text) { return { tag, cls, text, value: '', appendChild() {} }; },
      async call(url, options) {
        calls.push({ url, method: options.method, body: JSON.parse(options.body) });
        if (rejectCall) throw new Error('保存失败');
        return { doubleDanFoodTarget: JSON.parse(options.body).doubleDanFoodTarget };
      },
      mutateConsoleValue(slice, key, change) {
        assert.equal(slice, 'activities'); assert.equal(key, 'activitiesData'); change(context.activitiesData);
      },
      reportError(error) { errors.push(error.message); },
    };
    const foodTargetSelect = vm.runInNewContext(script.slice(start, end) + '\nfoodTargetSelect;', context);
    const wrapper = foodTargetSelect('acc');
    assert.deepEqual(select.options.map(option => [option.value, option.text]),
      [['none', '不做菜'], ['daily', '每天只做推荐菜品'], ['1', '排名第一'], ['2', '排名前2'], ['3', '排名前3'],
        ['10', '排名前10'], ['20', '排名前20'], ['50', '排名前50'], ['100', '排名前100']]);
    assert.equal(select.value, 'none');
    select.value = 'daily';
    await select.onchange();
    assert.deepEqual(calls[0], { url: '/api/loop/double-dan-food-target?account=acc', method: 'POST', body: { doubleDanFoodTarget: 'daily' } });
    assert.equal(context.activitiesData.doubleDanFoodTarget, 'daily');
    assert.equal(select.disabled, false);
    assert.equal(context.savingDoubleDanFoodTargets.size, 0);
    rejectCall = true;
    select.value = '20';
    await select.onchange();
    assert.equal(select.value, 'daily');
    assert.equal(context.activitiesData.doubleDanFoodTarget, 'daily');
    assert.equal(errors[0], '保存失败');
    assert.equal(context.savingDoubleDanFoodTargets.size, 0);
    assert(wrapper);
    assert(script.includes("task.key !== 'doubleDanMakeFood'"), '自动做菜任务不渲染独立的自动运行开关');
    assert(script.includes('function renderActivityTasks('), '活动页按三组折叠渲染双旦任务');
    assert(script.includes('doubleDanGroups'), '活动页使用服务器下发的分组');
  });

  await test('活动页把双旦任务渲染为三个可折叠分组并保持任务顺序', () => {
    const script = fs.readFileSync(new URL('../src/ui/activities.js', import.meta.url), 'utf8');
    const start = script.indexOf('function renderActivityTasks(');
    const end = script.indexOf('\nfunction renderActivityTask(', start);
    assert(start >= 0 && end > start);
    const el = (tag, cls, text) => ({
      tag, cls, text, children: [], dataset: {}, open: false,
      addEventListener(type, handler) { this['on' + type] = handler; },
      appendChild(child) { this.children.push(child); return child; },
    });
    const tasks = doubleDanTaskKeys.map(key => ({ key, label: key }));
    const rendered = [];
    const box = el('div');
    const context = {
      activitiesData: { doubleDanGroups: doubleDanTaskGroups },
      activitiesAccount: 'acc',
      expandedDoubleDanGroups: new Map(),
      el,
      renderActivityTask(container, row, task) { rendered.push({ container, task }); },
    };
    const renderActivityTasks = vm.runInNewContext(script.slice(start, end) + '\nrenderActivityTasks;', context);
    renderActivityTasks(box, { taskKeys: doubleDanTaskKeys }, tasks);
    const groups = box.children.filter(child => child.tag === 'details');
    assert.equal(groups.length, 3);
    assert.deepEqual(groups.map(group => group.dataset.doubleDanGroup), ['carnival', 'newYear', 'wish']);
    assert.deepEqual(groups.map(group => group.children[0].text), ['圣诞狂欢', '破浪迎新', '圣诞星愿']);
    assert.equal(rendered.length, doubleDanTaskKeys.length);
    for (const group of groups) {
      assert.equal(group.children.filter(child => child.tag === 'summary').length, 1);
      const definition = doubleDanTaskGroups.find(entry => entry.key === group.dataset.doubleDanGroup);
      assert.deepEqual(rendered.filter(item => item.container === group).map(item => item.task.key), definition.taskKeys);
    }
    groups[0].open = true;
    groups[0].ontoggle();
    const box2 = el('div');
    renderActivityTasks(box2, { taskKeys: doubleDanTaskKeys }, tasks);
    const groups2 = box2.children.filter(child => child.tag === 'details');
    assert.equal(groups2[0].open, true, '分组展开状态在重绘后保留');
    assert.equal(groups2[1].open, false);
  });

  await test('食材互助任务只在联盟内且美食盛宴开放时执行', async () => {
    const festival = makeFestival();
    const state = foodAidClient(festival, { stock: { 食材C: 1 } });
    const noGuildRows = [];
    await doubleDanActivity(state.client, config, context('doubleDanFoodAid', ledgerFor('food-aid-noguild'), noGuildRows));
    assert.equal(state.calls.length, 0, '未加入联盟不发送请求');
    assert(noGuildRows.some(entry => entry.skipped && /未加入联盟/.test(entry.reason)));
    const closed = makeFestival();
    closed.subActivity.find(sub => sub.subActivityType === 21).closeTime = now() - 1;
    const closedState = foodAidClient(closed, { stock: { 食材C: 1 } });
    const closedRows = [];
    await doubleDanActivity(closedState.client, config, context('doubleDanFoodAid', ledgerFor('food-aid-closed'), closedRows,
      { player: { ...player, guildId: '123' } }));
    assert.equal(closedState.calls.length, 0, '美食盛宴未开放不发送请求');
    assert(closedRows.some(entry => entry.skipped && /未开放/.test(entry.reason)));
    assert(isActivityTaskAvailable('doubleDanFoodAid', { festivals: [festival] }));
    assert(!isActivityTaskAvailable('doubleDanFoodAid', { festivals: [closed] }));
  });

  await test('食材互助领取已收到食材、用推荐菜余量外的食材帮助盟友并为推荐菜补缺', async () => {
    const festival = makeFestival();
    const state = foodAidClient(festival, {
      stock: { 食材A: 0, 食材B: 0, 食材C: 2 },
      mine: [{ reqId: 701, reqItemId: '食材B', endTime: now() + 3600, askTime: now(),
        helper: { playerId: '9001', nickname: '盟友甲' } }],
      asks: [
        { reqId: 801, reqItemId: '食材C', endTime: now() + 7200, askTime: now(), asker: { playerId: '9002', nickname: '盟友乙' } },
        { reqId: 802, reqItemId: '食材A', endTime: now() + 7200, askTime: now(), asker: { playerId: '9003', nickname: '盟友丙' } },
        { reqId: 803, reqItemId: '食材B', endTime: now() + 7200, askTime: now(), asker: { playerId: '9004', nickname: '盟友丁' } },
      ],
    });
    const ledger = ledgerFor('food-aid'), rows = [];
    const aidContext = () => context('doubleDanFoodAid', ledger, rows, { player: { ...player, guildId: '123' } });
    await doubleDanActivity(state.client, config, aidContext());
    assert.equal(state.calls.filter(call => call.name === 'GotMyGuildAidRequest').length, 1);
    assert(rows.some(entry => entry.label?.includes('今日求助次数') && /游戏今日已求助 1\/10/.test(entry.reason ?? '')), '执行时输出今日求助次数');
    assert.equal(state.detail.score, 10, '帮助一次增加 10 分');
    const helps = state.calls.filter(call => call.name === 'GuildAidHelpRequest');
    assert.equal(helps.length, 1);
    assert.deepEqual(helps[0].body.reqId.map(id => Number(id.low)), [801], '只帮助余量食材，保留推荐菜所需');
    assert.equal(helps[0].body.type, 1);
    const asks = state.calls.filter(call => call.name === 'GuildAidAskRequest');
    assert.equal(asks.length, 1);
    assert.deepEqual(asks[0].body, { reqItemId: '食材A', type: 1 });
    assert.equal(state.items['食材B'], 1, '领取的食材入账');
    assert.equal(state.items['食材C'], 1, '帮助消耗一份食材');
    assert.equal(state.detail.dailyAid, 1);
    assert.equal(state.mine.length, 1);
    assert.equal(state.mine[0].reqItemId, '食材A');
    await doubleDanActivity(state.client, config, aidContext());
    assert.equal(state.calls.filter(call => call.name === 'GuildAidHelpRequest').length, 1, '保留的食材不再赠送');
    assert.equal(state.calls.filter(call => call.name === 'GuildAidAskRequest').length, 1, '已在求助中的食材不重复发布');
  });

  await test('食材求助遵守游戏每日未领取求助上限', async () => {
    const festival = makeFestival();
    const mine = Array.from({ length: 9 }, (_, index) => ({
      reqId: 100 + index, reqItemId: '食材C', endTime: now() + 3600, askTime: now(),
    }));
    const state = foodAidClient(festival, { stock: { 食材B: 1 }, mine, asks: [] });
    const ledger = ledgerFor('food-aid-limit'), rows = [];
    const aidContext = () => context('doubleDanFoodAid', ledger, rows, { player: { ...player, guildId: '123' } });
    await doubleDanActivity(state.client, config, aidContext());
    const asks = state.calls.filter(call => call.name === 'GuildAidAskRequest');
    assert.equal(asks.length, 1, '只剩一个求助名额');
    assert.deepEqual(asks[0].body, { reqItemId: '食材A', type: 1 });
    assert.equal(state.detail.dailyAid, 10);
    await doubleDanActivity(state.client, config, aidContext());
    assert.equal(state.calls.filter(call => call.name === 'GuildAidAskRequest').length, 1, '达到上限后不再求助');
  });

  await test('食材互助赠送结果待确认时保留账本，不重复赠送同一求助', async () => {
    const festival = makeFestival();
    const state = foodAidClient(festival, {
      stock: { 食材C: 1, 食材B: 1 },
      asks: [{ reqId: 811, reqItemId: '食材C', endTime: now() + 7200, askTime: now(),
        asker: { playerId: '9005', nickname: '盟友戊' } }],
      onHelp: () => ({ reply: { reward: { asset: [] } } }),
    });
    const ledger = ledgerFor('food-aid-unknown'), rows = [];
    const aidContext = () => context('doubleDanFoodAid', ledger, rows, { player: { ...player, guildId: '123' } });
    await doubleDanActivity(state.client, config, aidContext());
    assert.equal(state.calls.filter(call => call.name === 'GuildAidHelpRequest').length, 1);
    assert(rows.some(entry => entry.ok === false && entry.status === 'unknown'));
    await doubleDanActivity(state.client, config, aidContext());
    assert.equal(state.calls.filter(call => call.name === 'GuildAidHelpRequest').length, 1, '同一求助不重复赠送');
  });

  await test('食材互助延后检查按秒计算，一次执行后不会长时间不再检查', async () => {
    const festival = makeFestival();
    const state = foodAidClient(festival, { stock: { 食材C: 1 }, asks: [] });
    const ledger = ledgerFor('food-aid-defer'), rows = [], deferred = [];
    const before = Math.floor(Date.now() / 1000);
    await doubleDanActivity(state.client, config, context('doubleDanFoodAid', ledger, rows, {
      player: { ...player, guildId: '123' },
      scheduler: { defer: (key, until) => deferred.push({ key, until }) },
    }));
    const after = Math.floor(Date.now() / 1000);
    assert.equal(deferred.length, 1);
    assert.equal(deferred[0].key, 'doubleDanFoodAid');
    assert(deferred[0].until >= before + 300 && deferred[0].until <= after + 300,
      '下次检查应延后约 300 秒，而不是把 300 秒当成毫秒再乘 1000');
  });

  await test('食材互助配置默认值、旧存档迁移与校验', () => {
    const settings = defaultSettings();
    assert.equal(settings.eventActions.doubleDanFoodRequestMaterial, '');
    assert.equal(settings.eventActions.doubleDanFoodRequestCount, 10);
    assert.equal(settings.eventActions.doubleDanFoodHelpMode, 'all');
    assert.equal(settings.eventActions.doubleDanFoodHelpCount, 20);
    assert.deepEqual(settings.eventActions.doubleDanFoodHelpMembers, []);
    const legacy = structuredClone(settings);
    delete legacy.eventActions.doubleDanFoodRequestMaterial;
    delete legacy.eventActions.doubleDanFoodRequestCount;
    delete legacy.eventActions.doubleDanFoodHelpMode;
    delete legacy.eventActions.doubleDanFoodHelpCount;
    delete legacy.eventActions.doubleDanFoodHelpMembers;
    const migrated = validateSettings(legacy).eventActions;
    assert.equal(migrated.doubleDanFoodRequestMaterial, '');
    assert.equal(migrated.doubleDanFoodRequestCount, 10);
    assert.equal(migrated.doubleDanFoodHelpMode, 'all');
    assert.equal(migrated.doubleDanFoodHelpCount, 20);
    assert.deepEqual(migrated.doubleDanFoodHelpMembers, []);
    const old = structuredClone(legacy);
    old.eventActions.doubleDanFoodRequestMaterials = ['食材A', '食材B'];
    const oldMigrated = validateSettings(old).eventActions;
    assert.equal(oldMigrated.doubleDanFoodRequestMaterial, '食材A', '旧多选求助材料迁移为单选首项');
    assert(!Object.hasOwn(oldMigrated, 'doubleDanFoodRequestMaterials'));
    const good = structuredClone(settings);
    good.eventActions.doubleDanFoodRequestMaterial = '食材A';
    good.eventActions.doubleDanFoodRequestCount = 3;
    good.eventActions.doubleDanFoodHelpMode = 'selected';
    good.eventActions.doubleDanFoodHelpCount = 5;
    good.eventActions.doubleDanFoodHelpMembers = ['9001', '9002'];
    assert.deepEqual(validateSettings(good).eventActions.doubleDanFoodHelpMembers, ['9001', '9002']);
    const badCount = structuredClone(good);
    badCount.eventActions.doubleDanFoodRequestCount = 11;
    assert.throws(() => validateSettings(badCount));
    const badMode = structuredClone(good);
    badMode.eventActions.doubleDanFoodHelpMode = 'x';
    assert.throws(() => validateSettings(badMode));
    const badMember = structuredClone(good);
    badMember.eventActions.doubleDanFoodHelpMembers = ['abc'];
    assert.throws(() => validateSettings(badMember));
  });

  await test('食材互助按指定材料与求助次数补足未领取求助，并遵守游戏上限', async () => {
    const festival = makeFestival();
    const state = foodAidClient(festival, {
      stock: { 食材A: 5, 食材B: 5, 食材C: 5 }, mine: [], asks: [], dailyAid: 0,
    });
    const ledger = ledgerFor('food-aid-selected'), rows = [];
    const aidContext = (extra = {}) => context('doubleDanFoodAid', ledger, rows, {
      player: { ...player, guildId: '123' },
      settings: () => foodAidSettings({ doubleDanFoodRequestMaterial: '食材C', doubleDanFoodRequestCount: 3,
        doubleDanFoodHelpCount: 0, ...extra }),
    });
    await doubleDanActivity(state.client, config, aidContext());
    const asks = state.calls.filter(call => call.name === 'GuildAidAskRequest');
    assert.deepEqual(asks.map(call => call.body.reqItemId), ['食材C', '食材C', '食材C'], '按求助次数连续求助所选材料');
    assert.equal(state.detail.dailyAid, 3);
    assert(rows.some(entry => entry.label?.includes('今日求助次数') && /游戏今日已求助 0\/10/.test(entry.reason ?? '')));
    await doubleDanActivity(state.client, config, aidContext());
    assert.equal(state.calls.filter(call => call.name === 'GuildAidAskRequest').length, 3, '达到求助次数后不再发布');
    await doubleDanActivity(state.client, config, aidContext({ doubleDanFoodRequestCount: 5 }));
    assert.equal(state.calls.filter(call => call.name === 'GuildAidAskRequest').length, 5, '提高目标后只补差额');
    assert.equal(state.detail.dailyAid, 5);
    await doubleDanActivity(state.client, config, aidContext({ doubleDanFoodRequestCount: 20 }));
    assert.equal(state.calls.filter(call => call.name === 'GuildAidAskRequest').length, 10, '不超过游戏每日上限 10');
    assert.equal(state.detail.dailyAid, 10);
    const invalid = foodAidClient(makeFestival(), { stock: {}, mine: [], asks: [], dailyAid: 0 });
    await doubleDanActivity(invalid.client, config, context('doubleDanFoodAid', ledgerFor('food-aid-invalid'), [], {
      player: { ...player, guildId: '123' },
      settings: () => foodAidSettings({ doubleDanFoodRequestMaterial: '不存在', doubleDanFoodRequestCount: 1, doubleDanFoodHelpCount: 0 }),
    }));
    assert.equal(invalid.calls.filter(call => call.name === 'GuildAidAskRequest').length, 0);
  });

  await test('食材互助按帮助对象与帮助次数限制赠送并优先指定盟友', async () => {
    const festival = makeFestival();
    const state = foodAidClient(festival, {
      stock: { 食材C: 5 },
      asks: [
        { reqId: 821, reqItemId: '食材C', endTime: now() + 7200, askTime: now(), asker: { playerId: '9002', nickname: '盟友乙' } },
        { reqId: 822, reqItemId: '食材C', endTime: now() + 7200, askTime: now(), asker: { playerId: '9003', nickname: '盟友丙' } },
        { reqId: 823, reqItemId: '食材C', endTime: now() + 7200, askTime: now(), asker: { playerId: '9004', nickname: '盟友丁' } },
      ],
    });
    const ledger = ledgerFor('food-aid-target'), rows = [];
    const aidContext = (extra = {}) => context('doubleDanFoodAid', ledger, rows, {
      player: { ...player, guildId: '123' },
      settings: () => foodAidSettings({ doubleDanFoodRequestCount: 0, doubleDanFoodHelpCount: 2,
        doubleDanFoodHelpMode: 'selected', doubleDanFoodHelpMembers: ['9003'], ...extra }),
    });
    await doubleDanActivity(state.client, config, aidContext());
    let helps = state.calls.filter(call => call.name === 'GuildAidHelpRequest');
    assert.equal(helps.length, 1);
    assert.deepEqual(helps[0].body.reqId.map(id => Number(id.low)), [822], '只帮助指定盟友');
    assert.equal(ledger.snapshot().counters.doubleDanFoodAidHelps, 1);
    await doubleDanActivity(state.client, config, aidContext());
    assert.equal(state.calls.filter(call => call.name === 'GuildAidHelpRequest').length, 1, '指定盟友的求助已处理完');
    await doubleDanActivity(state.client, config, aidContext({ doubleDanFoodHelpMode: 'all' }));
    helps = state.calls.filter(call => call.name === 'GuildAidHelpRequest');
    assert.equal(helps.length, 2, '全部盟友再帮助一位');
    assert.deepEqual(helps[1].body.reqId.map(id => Number(id.low)), [821]);
    assert.equal(ledger.snapshot().counters.doubleDanFoodAidHelps, 2);
    await doubleDanActivity(state.client, config, aidContext({ doubleDanFoodHelpMode: 'all', doubleDanFoodHelpCount: 2 }));
    assert.equal(state.calls.filter(call => call.name === 'GuildAidHelpRequest').length, 2, '达到每日帮助次数后不再赠送');
    await doubleDanActivity(state.client, config, aidContext({ doubleDanFoodHelpMode: 'all', doubleDanFoodHelpCount: 5 }));
    assert.equal(state.calls.filter(call => call.name === 'GuildAidHelpRequest').length, 3, '提高帮助次数后继续赠送');
    assert.deepEqual(state.calls.filter(call => call.name === 'GuildAidHelpRequest')[2].body.reqId.map(id => Number(id.low)), [823]);
  });

  await test('活动页食材互助配置保存到对应账号接口并在失败时恢复', async () => {
    const script = fs.readFileSync(new URL('../src/ui/activities.js', import.meta.url), 'utf8');
    const helperStart = script.indexOf('function foodAidSettingsView(');
    const helperEnd = script.indexOf('\nfunction foodAidOptionsState(', helperStart);
    const start = script.indexOf('async function saveDoubleDanFoodAid(');
    const end = script.indexOf('\nfunction foodAidSettingsForm(', start);
    assert(helperStart >= 0 && helperEnd > helperStart && start >= 0 && end > start);
    const calls = [], errors = [];
    let rejectCall = false;
    const context = {
      activitiesAccount: 'acc',
      activitiesData: { doubleDanFoodAid: { requestMaterial: '', requestCount: 10, helpMode: 'all', helpCount: 20, helpMembers: [] } },
      savingDoubleDanFoodAid: new Set(),
      async call(url, options) {
        calls.push({ url, method: options.method, body: JSON.parse(options.body) });
        if (rejectCall) throw new Error('保存失败');
        return { doubleDanFoodAid: JSON.parse(options.body) };
      },
      mutateConsoleValue(slice, key, change) {
        assert.equal(slice, 'activities');
        assert.equal(key, 'activitiesData');
        change(context.activitiesData);
      },
      reportError(error) { errors.push(error.message); },
      renderActivityDetail() {},
    };
    const code = script.slice(helperStart, helperEnd) + '\n' + script.slice(start, end) + '\nsaveDoubleDanFoodAid;';
    const save = vm.runInNewContext(code, context);
    const next = { requestMaterial: '食材A', requestCount: 3, helpMode: 'selected', helpCount: 5, helpMembers: ['9001'] };
    await save('acc', next);
    assert.deepEqual(calls[0], { url: '/api/loop/double-dan-food-aid?account=acc', method: 'POST', body: next });
    assert.deepEqual(JSON.parse(JSON.stringify(context.activitiesData.doubleDanFoodAid)), next);
    assert.equal(context.savingDoubleDanFoodAid.size, 0);
    rejectCall = true;
    const changed = { ...next, requestCount: 1 };
    await save('acc', changed);
    assert.deepEqual(calls[1].body, changed);
    assert.deepEqual(JSON.parse(JSON.stringify(context.activitiesData.doubleDanFoodAid)), next, '失败后恢复原配置');
    assert.equal(errors[0], '保存失败');
    assert.equal(context.savingDoubleDanFoodAid.size, 0);
    assert(script.includes('function foodAidSettingsForm('));
    assert(script.includes('function loadFoodAidOptions('));
    assert(script.includes("key: 'doubleDanFoodHelpMembers'"));
    assert(script.includes("selectField('帮助对象'"));
    assert(script.includes("numberField('帮助次数'"));
    assert(script.includes("numberField('求助次数'"));
  });

  console.log('双旦活动免费领取测试 ' + passed + '/' + passed + ' 通过');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
