// 2026 双旦活动的免费领取任务。只读取活动状态或领取已达标/已解锁的奖励，
// 不进行充值、抽奖、抽卡、合并、生产这类会消耗资源的操作。
import { automationWireId, createActionGuard, exactAutomationId } from './automation-policy.mjs';
import { clock, dayOf, hasReward, natural, read, table, waiting } from './activity-actions.mjs';
import { claimOnce } from './extra-free-rewards.mjs';
import { adAccess, takeAdSlot, prepareAd, coolAd, AD_PACED_REASON, AD_NOT_FINISHED_REASON, AD_PAUSED_REASON } from './ad-shop.mjs';
import { rowsForSeason, seasonOf } from './season-config.mjs';
import { festivalTaskWindow } from './activity-availability.mjs';
import { DOUBLE_DAN_TYPE, STOCKING_CROP_ID, STOCKING_SEED_ID } from './double-dan-tasks.mjs';
import { farmInventory } from './farm-planting.mjs';
import { claimPass } from './seasonal-activities.mjs';
import { normalize } from './worlds.mjs';

const freshRow = (client, row) => {
  const id = exactAutomationId(row?.activityId);
  if (!id) return null;
  return (client.festivals ?? []).find(candidate => candidate?.type === DOUBLE_DAN_TYPE
    && exactAutomationId(candidate.activityId) === id
    && candidate.openTime === row.openTime && candidate.startTime === row.startTime) ?? null;
};

const openWindow = (row, sub, now) => {
  const window = festivalTaskWindow(row, sub);
  return window && window.startTime <= now && now < window.endTime ? window : null;
};

const openSub = (row, type, now, instanceId) => (row?.subActivity ?? []).find(sub => {
  if (Number(sub?.subActivityType) !== type) return false;
  if (instanceId !== undefined && Number(sub.instanceId) !== Number(instanceId)) return false;
  return Boolean(openWindow(row, sub, now));
}) ?? null;

function selectEvent(client, activityId) {
  const rows = (client.festivals ?? []).filter(row => row?.type === DOUBLE_DAN_TYPE
    && exactAutomationId(row.activityId));
  if (activityId) return rows.find(row => 'festival:' + exactAutomationId(row.activityId) === activityId) ?? null;
  return rows.length === 1 ? rows[0] : null;
}

function deferNextDay(ctx, row, sub) {
  const scheduler = ctx.scheduler;
  if (!scheduler?.defer || typeof scheduler.nextDay !== 'function') return;
  const window = festivalTaskWindow(row, sub);
  const next = scheduler.nextDay();
  scheduler.defer(ctx.key, window && Number.isFinite(window.endTime) ? Math.min(next, window.endTime) : next);
}

function wait(ctx, reason) { return waiting(ctx, reason); }

// 登录快照后客户端只在本地下发跨日重置；工具维护一份单独的游标，避免与旧联动任务共用状态。
function rolloverDay(client) {
  const today = dayOf(clock(client));
  if (client.doubleDanDay === today) return;
  const previous = client.doubleDanDay;
  client.doubleDanDay = today;
  if (previous === undefined) return;
  for (const row of client.festivals ?? []) {
    if (row?.type !== DOUBLE_DAN_TYPE) continue;
    for (const sub of row.subActivity ?? []) {
      if (sub?.dailyCombGift) sub.dailyCombGift.boughtGiftId = [];
      if (sub?.dailySelectGift) sub.dailySelectGift.boughtTimes = {};
    }
  }
}

function list(value) { return Array.isArray(value) ? value : null; }

async function claimSign(client, config, row, ctx) {
  const now = clock(client), sub = openSub(row, 11, now);
  if (!sub) return wait(ctx, '每日签到当前未开放');
  const detail = sub.dailyActive, checked = list(detail?.checkInId);
  if (!detail || !checked) return wait(ctx, '签到状态未同步');
  const openTime = Number(row.openTime) > 0 ? row.openTime : row.startTime;
  const signDay = dayOf(now) - dayOf(openTime) + 1;
  const cfg = table(config, 'YuanDanSignCfg').find(item => item.signDay === signDay);
  if (!cfg) return wait(ctx, '今天的签到配置未同步');
  if (checked.includes(cfg.rewardId)) {
    deferNextDay(ctx, row, sub);
    return wait(ctx, '今天已经签到');
  }
  const today = dayOf(now), id = exactAutomationId(row.activityId);
  const allowed = () => ctx.enabled() && dayOf(clock(client)) === today
    && Boolean(openSub(freshRow(client, row), 11, clock(client)));
  // 早于当天的签到是付费补签；只发当天 rewardId。
  const reply = await claimOnce(client, {
    ledger: ctx.ledger,
    key: 'double-dan-sign:' + id + ':' + signDay + ':' + cfg.rewardId,
    title: ctx.label,
    report: ctx.report,
    request: 'ClaimActivityDailyCheckInRewardRequest',
    response: 'ClaimActivityDailyCheckInRewardResponse',
    body: { activityId: automationWireId(id), checkId: cfg.rewardId },
    enabled: allowed,
    verify: response => Array.isArray(response?.checkId) && response.checkId.includes(cfg.rewardId),
  });
  if (reply && allowed()) {
    detail.checkInId = Array.isArray(reply.checkId) ? [...reply.checkId] : [...checked, cfg.rewardId];
    deferNextDay(ctx, row, sub);
  }
  return reply;
}

async function claimActive(client, config, row, ctx) {
  const now = clock(client), sub = openSub(row, 11, now);
  if (!sub) return wait(ctx, '活跃值奖励当前未开放');
  const detail = sub.dailyActive;
  if (!detail || !natural(detail.activeScore) || !natural(detail.claimedRewardId)) return wait(ctx, '活跃值状态未同步');
  const tiers = table(config, 'YuanDanActiveRewardCfg')
    .filter(item => natural(item.rewardId) && natural(item.score))
    .sort((left, right) => left.rewardId - right.rewardId);
  if (!tiers.length) return wait(ctx, '活跃值奖励配置未同步');
  const today = dayOf(now), id = exactAutomationId(row.activityId);
  const allowed = () => ctx.enabled() && dayOf(clock(client)) === today
    && Boolean(openSub(freshRow(client, row), 11, clock(client)));
  let latest = false;
  for (let guard = 0; guard < 100; guard++) {
    const next = tiers.find(item => item.rewardId > detail.claimedRewardId);
    if (!next || detail.activeScore < next.score) break;
    const before = detail.claimedRewardId;
    const reply = await claimOnce(client, {
      ledger: ctx.ledger,
      key: 'double-dan-active:' + id + ':' + today + ':' + before + ':' + next.rewardId,
      title: ctx.label + ' · 第 ' + next.rewardId + ' 档',
      report: ctx.report,
      request: 'ClaimActivityDailyActiveRewardRequest',
      response: 'ClaimActivityDailyActiveRewardResponse',
      body: { activityId: automationWireId(id) },
      enabled: allowed,
      verify: response => natural(response?.claimedId) && response.claimedId > before
        && response.claimedId <= Math.max(...tiers.map(item => item.rewardId)) && hasReward(response),
    });
    if (!reply) return reply;
    detail.claimedRewardId = reply.claimedId;
    latest = true;
  }
  const next = tiers.find(item => item.rewardId > detail.claimedRewardId);
  if (latest) {
    ctx.scheduler?.defer?.(ctx.key, clock(client) + 600);
    return true;
  }
  if (next) {
    ctx.scheduler?.defer?.(ctx.key, clock(client) + 600);
    return wait(ctx, '活跃值 ' + detail.activeScore + '，下一档需 ' + next.score + ' 分');
  }
  deferNextDay(ctx, row, sub);
  return wait(ctx, '活跃值奖励已全部领取');
}

async function claimDeal(client, config, row, ctx) {
  const now = clock(client), today = dayOf(now), id = exactAutomationId(row.activityId);
  const subs = (row.subActivity ?? []).filter(sub => Number(sub?.subActivityType) === 6 && openWindow(row, sub, now));
  if (!subs.length) return wait(ctx, '每日特惠当前未开放');
  let opened = false, failed = false, synced = false, reason = '';
  const freePacks = sub => rowsForSeason(table(config, 'YuanDanDailyDealCfg')
    .filter(item => Number(item.instanceId) === Number(sub.instanceId)), seasonOf(ctx.player))
    .filter(item => Number(item.price) === 0);
  for (const sub of subs) {
    const detail = sub.dailyCombGift;
    if (!detail || !Array.isArray(detail.boughtGiftId)) { reason = '每日特惠领取状态未同步'; continue; }
    synced = true;
    const instanceId = Number(sub.instanceId);
    for (const cfg of freePacks(sub)) {
      if (detail.boughtGiftId.includes(cfg.packId)) continue;
      const allowed = () => ctx.enabled() && dayOf(clock(client)) === today
        && Boolean(openSub(freshRow(client, row), 6, clock(client), instanceId));
      const reply = await claimOnce(client, {
        ledger: ctx.ledger,
        key: 'double-dan-deal:' + id + ':' + today + ':' + instanceId + ':' + cfg.packId,
        title: ctx.label + ' · ' + (cfg.name ?? cfg.packId),
        report: ctx.report,
        request: 'ClaimDailyCombGiftRequest',
        body: { activityId: automationWireId(id), giftId: cfg.packId, instanceId },
        enabled: allowed,
      });
      if (!reply) { failed = true; continue; }
      opened = true;
      if (!detail.boughtGiftId.includes(cfg.packId)) detail.boughtGiftId.push(cfg.packId);
    }
  }
  if (!failed) {
    const remaining = subs.some(sub => {
      const ids = sub.dailyCombGift?.boughtGiftId;
      if (!Array.isArray(ids)) return true;
      return freePacks(sub).some(cfg => !ids.includes(cfg.packId));
    });
    if (!remaining && synced) {
      deferNextDay(ctx, row, subs[0]);
      return opened ? true : wait(ctx, '当前的免费每日特惠礼包已领');
    }
  }
  if (opened) return true;
  return wait(ctx, reason || (failed ? '每日特惠领取结果待确认' : '没有新的免费每日特惠礼包'));
}

async function claimWish(client, config, row, ctx) {
  const now = clock(client), today = dayOf(now), id = exactAutomationId(row.activityId);
  const sub = openSub(row, 10, now, 1);
  if (!sub) return wait(ctx, '圣诞星愿每日礼包当前未开放');
  const detail = sub.dailySelectGift;
  if (!detail || !detail.boughtTimes || typeof detail.boughtTimes !== 'object') return wait(ctx, '圣诞星愿礼包领取状态未同步');
  // price=0 是免费档；price<0（且没有 chargeId）是看广告领取的同类礼包，走 ADV_FESTIVAL_GIFT=3。
  const packs = table(config, 'YuanDanLimitPackCfg')
    .filter(item => Number(item.instanceId) === 1 && !item.chargeId && Number(item.price) <= 0);
  if (!packs.length) return wait(ctx, '圣诞星愿礼包配置未同步');
  const limitOf = cfg => natural(cfg.dailyLimitCount) ? cfg.dailyLimitCount : 1;
  const boughtOf = cfg => Number(detail.boughtTimes[cfg.packId] ?? 0);
  const missing = cfg => boughtOf(cfg) < limitOf(cfg);
  let opened = false, failed = false, blocked = '';
  for (const cfg of packs) {
    if (!missing(cfg)) continue;
    const allowed = () => ctx.enabled() && dayOf(clock(client)) === today
      && Boolean(openSub(freshRow(client, row), 10, clock(client), 1));
    if (Number(cfg.price) === 0) {
      const reply = await claimOnce(client, {
        ledger: ctx.ledger,
        key: 'double-dan-wish:' + id + ':' + today + ':' + cfg.packId,
        title: ctx.label + ' · ' + (cfg.name ?? cfg.packId),
        report: ctx.report,
        request: 'ClaimFreeSelectGiftRequest',
        body: { activityId: automationWireId(id), giftId: cfg.packId },
        enabled: allowed,
      });
      if (!reply) { failed = true; continue; }
      opened = true;
      detail.boughtTimes[cfg.packId] = boughtOf(cfg) + 1;
      continue;
    }
    // price<0：和客户端一样先申请广告（type=3=ADV_FESTIVAL_GIFT），等待后发领奖请求。
    if (blocked) continue;
    const key = 'double-dan-wish:' + id + ':' + today + ':' + cfg.packId;
    if (!ctx.ledger || ctx.ledger.hasKey(key)) {
      // 已确认或前次结果待确认时先让 claimOnce 报告并占用失败分支，避免白看一次广告。
      await claimOnce(client, { ledger: ctx.ledger, key, title: ctx.label + ' · ' + (cfg.name ?? cfg.packId) + '（看广告）',
        report: ctx.report, request: 'GotAdvRewardRequest', body: { type: 3, id: cfg.packId },
        enabled: allowed, verify: hasReward });
      failed = true;
      continue;
    }
    const access = await adAccess(client, config.tables, { ...ctx, settings: ctx.settings?.() });
    if (access.reason) { blocked = access.reason; continue; }
    const target = 'pack:3:' + cfg.packId;
    if (!takeAdSlot(client, access, { manual: ctx.manual, target })) { blocked = AD_PACED_REASON; continue; }
    if (!(await prepareAd(client, access, { type: 3, id: cfg.packId }, allowed))) { blocked = AD_PAUSED_REASON; continue; }
    let rejected = false, notFinished = false;
    const reply = await claimOnce(client, {
      ledger: ctx.ledger,
      key,
      title: ctx.label + ' · ' + (cfg.name ?? cfg.packId) + '（看广告）',
      report: entry => {
        rejected = entry.status === 'rejected';
        notFinished = rejected && /adv not finished/.test(entry.error ?? '');
        ctx.report(notFinished ? { label: ctx.label, skipped: true, reason: AD_NOT_FINISHED_REASON } : entry);
      },
      request: 'GotAdvRewardRequest',
      body: { type: 3, id: cfg.packId },
      enabled: allowed,
      verify: hasReward,
    });
    if (reply) {
      opened = true;
      detail.boughtTimes[cfg.packId] = boughtOf(cfg) + 1;
      continue;
    }
    if (notFinished) {
      coolAd(client, target);
      blocked = AD_NOT_FINISHED_REASON;
    } else if (rejected) {
      // dailySelectGift 只在登录/重连快照下发；服务器拒绝说明今天已在游戏内领过，不再反复申请广告。
      detail.boughtTimes[cfg.packId] = boughtOf(cfg) + 1;
    } else failed = true;
  }
  const remaining = packs.some(missing);
  if (!failed && !remaining) {
    deferNextDay(ctx, row, sub);
    return opened ? true : wait(ctx, '今天的圣诞星愿每日礼包已领');
  }
  if (opened) {
    if (blocked) wait(ctx, blocked);
    return true;
  }
  return wait(ctx, blocked || (failed ? '圣诞星愿每日礼包领取记录待确认' : '圣诞星愿每日礼包领取结果待确认'));
}

async function claimKoi(client, config, row, ctx) {
  const now = clock(client), sub = openSub(row, 20, now);
  if (!sub) return wait(ctx, '天选锦鲤当前未开放');
  const id = exactAutomationId(row.activityId), today = dayOf(now);
  const state = await read(client, 'QueryKoiDetail', { activityId: automationWireId(id) });
  const detail = state.detail;
  if (!detail) return wait(ctx, '锦鲤详情未同步');
  const tickets = Array.isArray(detail.today?.ticket) ? detail.today.ticket : [];
  if (natural(detail.drawTime) && detail.drawTime > 0 && now >= detail.drawTime) return wait(ctx, '今日号码已过开奖时间');
  if (tickets.some(ticket => Number(ticket.source) === 1)) {
    deferNextDay(ctx, row, sub);
    return wait(ctx, '今天已经领过免费号码');
  }
  const allowed = () => ctx.enabled() && dayOf(clock(client)) === today
    && Boolean(openSub(freshRow(client, row), 20, clock(client)));
  const reply = await claimOnce(client, {
    ledger: ctx.ledger,
    key: 'double-dan-koi:' + id + ':' + today,
    title: ctx.label,
    report: ctx.report,
    request: 'DrawKoiTicketRequest',
    response: 'DrawKoiTicketResponse',
    body: { activityId: automationWireId(id) },
    enabled: allowed,
    verify: response => response?.ticket && Number(response.ticket.source) === 1
      && natural(response.ticket.number),
  });
  if (reply && allowed()) {
    // 更新本地快照，让活动页的状态行立即可见；下一次仍会用 QueryKoiDetailRequest 重读。
    if (sub.koiDetail) {
      sub.koiDetail.today ??= { ticket: [] };
      sub.koiDetail.today.ticket ??= [];
      sub.koiDetail.today.ticket.push(reply.ticket);
    }
    deferNextDay(ctx, row, sub);
  }
  return reply;
}

async function claimParty(client, config, row, ctx) {
  const now = clock(client), sub = openSub(row, 31, now);
  if (!sub) return wait(ctx, '圣诞派对当前未开放');
  const id = exactAutomationId(row.activityId), scope = id + ':' + exactAutomationId(row.startTime);
  const response = await read(client, 'MergePartyInfo');
  const state = response.state;
  if (!state || !Array.isArray(state.collection)) return wait(ctx, '圣诞派对状态未完整返回');
  const pieces = new Map(table(config, 'MergePartyPieceCfg').map(item => [item.pieceId, item]));
  const atlas = new Set(table(config, 'MergePartyAtlasCfg').map(item => item.groupId));
  const progress = [...table(config, 'MergePartyProgressCfg')].sort((left, right) => left.count - right.count);
  if (!atlas.size || !progress.length) return wait(ctx, '圣诞派对配置未同步');
  const allowed = () => ctx.enabled() && Boolean(openSub(freshRow(client, row), 31, clock(client)));
  let claimed = false;
  const collection = state.collection.filter(item => item && typeof item.pieceId === 'string');
  for (const item of collection) {
    if (item.claimed) continue;
    const cfg = pieces.get(item.pieceId);
    if (!cfg || !atlas.has(cfg.groupId)) continue;
    const reply = await claimOnce(client, {
      ledger: ctx.ledger,
      key: 'double-dan-party-piece:' + scope + ':' + item.pieceId,
      title: ctx.label + ' · 图鉴 ' + (cfg.name ?? item.pieceId),
      report: ctx.report,
      request: 'MergePartyClaimPieceRequest',
      body: { pieceId: item.pieceId },
      enabled: allowed,
    });
    if (!reply) return reply;
    item.claimed = true;
    claimed = true;
  }
  const groups = new Map();
  for (const cfg of pieces.values()) {
    if (!atlas.has(cfg.groupId)) continue;
    if (!groups.has(cfg.groupId)) groups.set(cfg.groupId, []);
    groups.get(cfg.groupId).push(cfg);
  }
  const collectionMap = new Map(collection.map(item => [item.pieceId, item]));
  const claimedGroups = new Set(Array.isArray(state.claimedGroup) ? state.claimedGroup : []);
  for (const [groupId, cfgs] of groups) {
    if (claimedGroups.has(groupId) || !cfgs.length || cfgs.some(cfg => !collectionMap.get(cfg.pieceId)?.claimed)) continue;
    const reply = await claimOnce(client, {
      ledger: ctx.ledger,
      key: 'double-dan-party-group:' + scope + ':' + groupId,
      title: ctx.label + ' · 图鉴组 ' + groupId,
      report: ctx.report,
      request: 'MergePartyClaimGroupRequest',
      body: { groupId },
      enabled: allowed,
    });
    if (!reply) return reply;
    claimedGroups.add(groupId);
    claimed = true;
  }
  state.claimedGroup = [...claimedGroups];
  const unlockedCount = new Set(collection.filter(item => {
    const cfg = pieces.get(item.pieceId);
    return cfg && atlas.has(cfg.groupId);
  }).map(item => item.pieceId)).size;
  if (!natural(state.progressClaimed)) return wait(ctx, '圣诞派对进度状态未同步');
  for (let guard = 0; guard < 100; guard++) {
    const tier = progress.find(item => item.count > state.progressClaimed);
    if (!tier || unlockedCount < tier.count) break;
    const reply = await claimOnce(client, {
      ledger: ctx.ledger,
      key: 'double-dan-party-progress:' + scope + ':' + tier.count,
      title: ctx.label + ' · 进度 ' + tier.count + ' 件',
      report: ctx.report,
      request: 'MergePartyClaimProgressRequest',
      body: { tier: tier.count },
      enabled: allowed,
    });
    if (!reply) return reply;
    state.progressClaimed = tier.count;
    claimed = true;
  }
  ctx.scheduler?.defer?.(ctx.key, clock(client) + 1800);
  if (claimed) return true;
  const nextTier = progress.find(item => item.count > state.progressClaimed);
  return wait(ctx, '图鉴 ' + unlockedCount + ' 件 · 进度已领至 ' + state.progressClaimed
    + (nextTier ? '，下一档需 ' + nextTier.count + ' 件' : '，当前没有可领取的圣诞派对奖励'));
}

async function claimPartyPass(client, config, row, ctx) {
  const sub = openSub(row, 31, clock(client));
  if (!sub) return wait(ctx, '圣诞派对战令当前未开放');
  const id = exactAutomationId(row.activityId);
  await claimPass(client, ctx, {
    type: 12,
    tiers: table(config, 'MergePartyBattlePassCfg'),
    scope: id + ':' + exactAutomationId(row.startTime),
    allowed: () => Boolean(openSub(freshRow(client, row), 31, clock(client))),
  });
  ctx.scheduler?.defer?.(ctx.key, clock(client) + 1800);
}

function buildingTypeOf(config, buildingId) {
  const unlocked = table(config, 'BuildingUnlockCfg').find(row => row.buildingId === buildingId);
  if (unlocked?.buildingType) return unlocked.buildingType;
  const types = [...new Set(table(config, 'BuildingCfg').map(row => row.buildingType).filter(Boolean))]
    .sort((left, right) => right.length - left.length);
  return types.find(type => typeof buildingId === 'string' && buildingId.endsWith(type)) ?? null;
}

function stockingWindow(row, limitType, now) {
  return (Array.isArray(row.limitTimeItem) ? row.limitTimeItem : []).find(window => {
    if (window?.item !== limitType) return false;
    const start = Number(window.openTime), end = Number(window.closeTime);
    return Number.isFinite(start) && Number.isFinite(end) && start > 0 && end >= start && start <= now && now <= end;
  }) ?? null;
}

async function plantStocking(client, config, row, ctx) {
  const at = clock(client);
  const crop = table(config, 'FarmlandPlantCfg').find(item => item.id === STOCKING_CROP_ID);
  if (!crop) return wait(ctx, '缺少圣诞袜作物配置');
  if (!Array.isArray(crop.material) || crop.material[0] !== STOCKING_SEED_ID
    || !natural(crop.material[1]) || crop.material[1] < 1) return wait(ctx, '圣诞袜作物配置未同步');
  const limitType = typeof crop.limitType === 'string' ? crop.limitType : '';
  if (!limitType || !stockingWindow(row, limitType, at)) return wait(ctx, '种袜得礼当前未开放');
  if (!ctx.player) return wait(ctx, '无法确认播种账号');
  let water;
  try { water = normalize(await client.request('OnWaterRequest', {}, 'OnWaterResponse')); }
  catch (error) { return wait(ctx, '农田状态读取失败：' + error.message); }
  if (!Array.isArray(water?.building)) return wait(ctx, '农田状态未同步');
  if (water.autoFarming === true) return wait(ctx, '游戏内自动种植已开启，暂不自动种圣诞袜');
  const plots = water.building.filter(building => buildingTypeOf(config, building.buildingId) === '农田'
    && natural(building.level) && building.level > 0 && !(building.buildStartTime > 0) && !(building.buildFinishTime > 0)
    && !building.farm?.productId);
  if (!plots.length) return wait(ctx, '没有空农田可种圣诞袜');
  let stock;
  try { stock = farmInventory(normalize(await client.request('AllItemRequest', {}, 'AllItemResponse'))); }
  catch (error) { return wait(ctx, '种子库存读取失败：' + error.message); }
  const have = stock.get(crop.material[0]) ?? 0;
  if (have < crop.material[1]) return wait(ctx, '没有圣诞袜种子');
  const rawSettings = typeof ctx.settings === 'function' ? ctx.settings() : ctx.settings;
  // 活动开关独立于农田自动化的总开关；只借用它的播种预算检查与播种结果核对。
  const guardSettings = rawSettings ? { ...rawSettings, farm: { ...rawSettings.farm, enabled: true, autoPlant: true } } : null;
  const stillOpen = () => {
    const fresh = freshRow(client, row);
    return Boolean(fresh && stockingWindow(fresh, limitType, clock(client)));
  };
  let planted = 0, seeds = have;
  for (const plot of plots) {
    if (seeds < crop.material[1]) break;
    if (!ctx.enabled() || !stillOpen()) break;
    const step = { kind: 'farm', request: 'FarmPlantRequest', response: 'OkResponse',
      body: { args: [{ buildingId: plot.buildingId, productId: crop.id }] },
      costs: [{ id: crop.material[0], num: crop.material[1] }],
      label: ctx.label + ' · 种圣诞袜 ' + plot.buildingId };
    const guard = createActionGuard(client, () => guardSettings, ctx.ledger,
      { player: ctx.player, config, enabled: () => ctx.enabled() && stillOpen() });
    let ticket;
    try { ticket = await guard.before(step); }
    catch (error) {
      ctx.report({ label: step.label, skipped: true, reason: error.message });
      break;
    }
    if (!ctx.enabled() || !stillOpen()) {
      await guard.cancel(step, ticket, { notSent: true });
      break;
    }
    let dispatched = false, writePending = false;
    try {
      dispatched = writePending = true;
      await client.request('FarmPlantRequest', step.body, 'OkResponse', 15000, () => {
        if (!ctx.enabled() || !stillOpen()) throw Object.assign(new Error('开关或活动时间已变化'), { notSent: true });
      });
      writePending = false;
      const outcome = { ok: true };
      await guard.after(step, ticket, outcome);
      if (!outcome.ok) {
        ctx.report({ label: step.label, ok: false, status: outcome.status ?? 'unknown', error: outcome.reason || '播种结果待确认' });
        break;
      }
      planted++;
      seeds -= crop.material[1];
      ctx.report({ label: step.label, ok: true, status: 'confirmed' });
    } catch (error) {
      const notSent = !dispatched || (writePending && error.notSent === true);
      await guard.cancel(step, ticket, { notSent, error });
      ctx.report({ label: step.label, ok: false,
        status: notSent || (error.prompt && error.request === 'FarmPlantRequest') ? 'rejected' : 'unknown',
        error: error.message });
      break;
    }
  }
  if (planted) return true;
  return wait(ctx, '本轮没有种下圣诞袜');
}

export async function doubleDanActivity(client, config, ctx) {
  rolloverDay(client);
  const event = selectEvent(client, ctx.activityId);
  if (!event) return waiting(ctx, '双旦活动当前未开放');
  switch (ctx.key) {
    case 'doubleDanSign': return claimSign(client, config, event, ctx);
    case 'doubleDanActive': return claimActive(client, config, event, ctx);
    case 'doubleDanDeal': return claimDeal(client, config, event, ctx);
    case 'doubleDanKoi': return claimKoi(client, config, event, ctx);
    case 'doubleDanParty': return claimParty(client, config, event, ctx);
    case 'doubleDanPartyPass': return claimPartyPass(client, config, event, ctx);
    case 'doubleDanWish': return claimWish(client, config, event, ctx);
    case 'doubleDanPlant': return plantStocking(client, config, event, ctx);
    default: return waiting(ctx, '未知的双旦活动操作');
  }
}

// 活动页的只读状态行；不发送写请求。奖品的“可领”判断必须和上面的领取入口一致。
export async function doubleDanStatus(client, config, row, player) {
  const now = clock(client), lines = [], id = exactAutomationId(row.activityId);
  let ready = false;
  const subs = row.subActivity ?? [];
  const sign = openSub(row, 11, now);
  if (sign?.dailyActive) {
    const detail = sign.dailyActive;
    const checked = Array.isArray(detail.checkInId) ? detail.checkInId : [];
    const openTime = Number(row.openTime) > 0 ? row.openTime : row.startTime;
    const day = dayOf(now) - dayOf(openTime) + 1;
    const cfg = table(config, 'YuanDanSignCfg').find(item => item.signDay === day);
    const done = Boolean(cfg && checked.includes(cfg.rewardId));
    lines.push('每日签到：第 ' + day + ' 天 · ' + (done ? '今日已签' : cfg ? '今日可签' : '签到配置未同步'));
    if (cfg && !done) ready = true;
    const claimed = detail.claimedRewardId ?? 0, score = detail.activeScore ?? 0;
    const next = [...table(config, 'YuanDanActiveRewardCfg')].sort((a, b) => a.rewardId - b.rewardId)
      .find(item => item.rewardId > claimed);
    const activeReady = Boolean(next && score >= next.score);
    lines.push('活跃值 ' + score + ' 分 · 已领至第 ' + claimed + ' 档'
      + (next ? ' · 下一档 ' + next.score + ' 分' + (activeReady ? '（可领取）' : '') : ' · 全部领完'));
    if (activeReady) ready = true;
  }
  const dealSubs = subs.filter(sub => Number(sub.subActivityType) === 6 && openWindow(row, sub, now));
  if (dealSubs.length) {
    let total = 0, missing = 0, synced = true;
    for (const sub of dealSubs) {
      const data = sub.dailyCombGift;
      if (!data || !Array.isArray(data.boughtGiftId)) { synced = false; continue; }
      const tier = rowsForSeason(table(config, 'YuanDanDailyDealCfg').filter(item => Number(item.instanceId) === Number(sub.instanceId)), seasonOf(player));
      const free = tier.filter(item => Number(item.price) === 0);
      total += free.length;
      missing += free.filter(item => !data.boughtGiftId.includes(item.packId)).length;
    }
    lines.push(synced ? '每日特惠：免费礼包 ' + (missing ? '可领 ' + missing + ' / ' + total : '今日已领完') : '每日特惠：领取状态待同步');
    if (missing) ready = true;
  }
  const wish = openSub(row, 10, now, 1);
  if (wish?.dailySelectGift?.boughtTimes) {
    const bought = wish.dailySelectGift.boughtTimes;
    const packs = table(config, 'YuanDanLimitPackCfg')
      .filter(item => Number(item.instanceId) === 1 && !item.chargeId && Number(item.price) <= 0);
    const isMissing = item => Number(bought[item.packId] ?? 0) < (natural(item.dailyLimitCount) ? item.dailyLimitCount : 1);
    const missingFree = packs.filter(item => Number(item.price) === 0 && isMissing(item)).length;
    const missingAd = packs.filter(item => Number(item.price) < 0 && isMissing(item)).length;
    lines.push('圣诞星愿每日礼包：' + (missingFree || missingAd
      ? '可领 ' + [missingFree ? '免费 ' + missingFree + ' 个' : '', missingAd ? '广告 ' + missingAd + ' 个' : ''].filter(Boolean).join(' + ')
      : '今日已领完'));
    if (missingFree || missingAd) ready = true;
  }
  const koi = openSub(row, 20, now)?.koiDetail;
  if (koi) {
    const tickets = Array.isArray(koi.today?.ticket) ? koi.today.ticket : [];
    const free = tickets.find(ticket => Number(ticket.source) === 1);
    lines.push(free ? '今日号码：' + free.number + '（免费）' : '今日号码：尚未领取');
    if (!free && !(natural(koi.drawTime) && koi.drawTime > 0 && now >= koi.drawTime)) ready = true;
  }
  const partySub = openSub(row, 31, now);
  if (partySub) {
    try {
      const response = await read(client, 'MergePartyInfo');
      const state = response.state;
      if (state && Array.isArray(state.collection)) {
        const pieces = new Map(table(config, 'MergePartyPieceCfg').map(item => [item.pieceId, item]));
        const atlas = new Set(table(config, 'MergePartyAtlasCfg').map(item => item.groupId));
        const collection = new Map((Array.isArray(state.collection) ? state.collection : [])
          .filter(item => item && typeof item.pieceId === 'string').map(item => [item.pieceId, item]));
        const unlocked = [...collection.values()].filter(item => {
          const cfg = pieces.get(item.pieceId);
          return cfg && atlas.has(cfg.groupId);
        });
        const pendingPieces = unlocked.filter(item => !item.claimed).length;
        const claimedGroups = new Set(Array.isArray(state.claimedGroup) ? state.claimedGroup : []);
        const groups = new Map();
        for (const cfg of pieces.values()) {
          if (!atlas.has(cfg.groupId)) continue;
          if (!groups.has(cfg.groupId)) groups.set(cfg.groupId, []);
          groups.get(cfg.groupId).push(cfg);
        }
        const pendingGroups = [...groups].filter(([groupId, cfgs]) => !claimedGroups.has(groupId)
          && cfgs.length > 0 && cfgs.every(cfg => collection.get(cfg.pieceId)?.claimed)).length;
        const progress = [...table(config, 'MergePartyProgressCfg')].sort((a, b) => a.count - b.count);
        const nextTier = progress.find(item => item.count > (state.progressClaimed ?? 0));
        const pendingProgress = Boolean(nextTier && unlocked.length >= nextTier.count);
        lines.push('圣诞派对：图鉴 ' + unlocked.length + ' 件 · 进度已领至 ' + (state.progressClaimed ?? 0)
          + (pendingPieces || pendingGroups || pendingProgress ? ' · 有可领奖励' : ' · 暂无可领奖励'));
        if (pendingPieces || pendingGroups || pendingProgress) ready = true;
      } else lines.push('圣诞派对：状态待同步');
    } catch (error) {
      lines.push('圣诞派对：状态读取失败（' + error.message + '）');
    }
  }
  if (openSub(row, 31, now)) {
    try {
      const pass = await read(client, 'BattlePass', { type: 12 });
      const tiers = table(config, 'MergePartyBattlePassCfg');
      if (Array.isArray(pass.got) && natural(pass.score) && tiers.length) {
        if (!natural(pass.endTime) || pass.endTime <= now) {
          lines.push('圣诞派对战令：未开放或已结束');
        } else {
          const pending = tiers.filter(tier => tier.reqScore <= pass.score).filter(tier => {
            const got = pass.got.find(item => item.id === tier.rwdId);
            return Boolean(tier.freeReward?.length && !got?.freeGot)
              || Boolean(pass.activePay === true && tier.payReward?.length && !got?.payGot);
          }).length;
          lines.push('圣诞派对战令：' + pass.score + ' 分 · ' + (pending ? '可领 ' + pending + ' 档' : '已领完'));
          if (pending) ready = true;
        }
      } else lines.push('圣诞派对战令：状态待同步');
    } catch (error) {
      lines.push('圣诞派对战令：状态读取失败（' + error.message + '）');
    }
  }
  if (!lines.length) lines.push('双旦活动：当前没有已开放的免费领取项');
  return { lines, ready, badge: '可领', id: 'festival:' + id };
}
