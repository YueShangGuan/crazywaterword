// 全渠道在线礼包：按配置顺序解锁，领取后等待服务器记录的领取时间再解锁下一档。
// v80 的 ChannelRewardInfo 增加 gotTs；不使用游戏客户端本地 cookie 作为计时依据。
import { exactAutomationId } from './automation-policy.mjs';
import { createHash } from 'node:crypto';

const taskKey = 'onlineGiftRewards';
const active = new WeakSet();
const anchors = new Map();
const nowOf = client => Math.floor((Date.now() + (client.serverClockOffsetMs || 0)) / 1000);
const valid = n => Number.isSafeInteger(n) && n >= 0;
const retrySeconds = 15;
const settleAfterAll = 6 * 3600;
const settleAfterUnknownState = 60;

export function onlineGiftKey(player, state) {
  const world = exactAutomationId(player?.worldId), owner = exactAutomationId(player?.playerId);
  return world && owner && typeof state?.rewardId === 'string' && state.rewardId
    ? `onlineGift:${world}:${owner}:${createHash('sha256').update(state.rewardId).digest('hex').slice(0, 24)}` : null;
}

function rowsOf(config) {
  const rows = config?.tables?.AliPayOnlineRewardCfg?.data;
  // 客户端按配置表顺序逐档检查前序 received；这里不重排，避免把序号顺序改掉。
  if (!Array.isArray(rows) || !rows.length || rows.length > 100) return null;
  if (rows.some(row => typeof row?.id !== 'string' || !row.id || !valid(row.time))) return null;
  if (new Set(rows.map(row => row.id)).size !== rows.length) return null;
  return rows;
}

function anchorKey(player, rewardId) {
  const world = exactAutomationId(player?.worldId), owner = exactAutomationId(player?.playerId);
  return world && owner ? `${world}:${owner}:${rewardId}` : '';
}

function firstSeenAt(player, rewardId, now) {
  const key = anchorKey(player, rewardId);
  if (!key) return now;
  const seen = anchors.get(key);
  if (valid(seen) && seen > 0) return seen;
  anchors.set(key, now);
  return now;
}

export async function readOnlineGift(client, config, player) {
  const state = {
    ready: false, rewardId: null, stage: null, stageSeconds: null, claimed: null, total: null,
    startTime: null, nextAt: null, receivedIds: [], updatedAt: null, reason: '',
  };
  const rows = rowsOf(config);
  if (!rows) return { ...state, reason: '在线礼包档位配置未确认' };
  state.total = rows.length;
  if (!Number.isInteger(player?.level)) return { ...state, reason: '角色等级未确认，暂不领取在线礼包' };
  if (player.level < 2) return { ...state, reason: '角色达到 2 级后开放在线礼包' };
  try {
    const reply = await client.request('ChannelRewardInfoRequest', {}, 'ChannelRewardInfoResponse');
    const rewards = reply?.rewardInfo;
    if (!Array.isArray(rewards)) throw new Error('未返回在线礼包领取记录');
    const byId = new Map();
    for (const row of rewards) {
      if (typeof row?.rewardId !== 'string' || !row.rewardId) throw new Error('在线礼包记录缺少奖励编号');
      if (byId.has(row.rewardId)) throw new Error('在线礼包领取记录重复');
      const gotTs = row.gotTs ?? 0;
      if (!valid(gotTs)) throw new Error('在线礼包领取时间无效');
      byId.set(row.rewardId, { received: row.received === true, gotTs });
    }
    state.receivedIds = rows.filter(row => byId.get(row.id)?.received).map(row => row.id);
    let claimed = 0;
    while (claimed < rows.length && byId.get(rows[claimed].id)?.received) claimed++;
    state.claimed = claimed;
    const now = nowOf(client);
    state.updatedAt = now;
    if (claimed >= rows.length) return { ...state, nextAt: null, reason: '在线礼包已全部领取' };
    const next = rows[claimed];
    const previous = claimed > 0 ? rows[claimed - 1] : null;
    const previousGotTs = previous ? byId.get(previous.id)?.gotTs ?? 0 : 0;
    // 只有服务器已经返回上一档领取时间时才使用它；缺失或旧协议没有 gotTs 时，
    // 从本进程第一次看到该档开始计时，绝不让 nextAt 随每次读取向后漂移。
    const anchor = previous && valid(previousGotTs) && previousGotTs > 0
      ? previousGotTs : firstSeenAt(player, next.id, now);
    state.rewardId = next.id;
    state.stage = claimed + 1;
    state.stageSeconds = next.time;
    state.startTime = anchor;
    state.nextAt = anchor + next.time;
    state.ready = now >= state.nextAt;
    state.reason = state.ready ? '' : `第 ${state.stage} 档在线礼包还需等待 ${state.nextAt - now} 秒`;
    return state;
  } catch (error) {
    return { ...state, ready: false, reason: '在线礼包状态未确认：' + error.message };
  }
}

function nextCheck(state, now) {
  if (valid(state.nextAt) && state.nextAt > now) return state.nextAt;
  if (state.claimed !== null && state.total !== null && state.claimed >= state.total) return now + settleAfterAll;
  return now + settleAfterUnknownState;
}

export async function claimOnlineGift(client, config, player, { ledger, enabled = () => true, scheduler } = {}) {
  const title = '在线礼包';
  if (!enabled() || active.has(client)) return { title, skipped: true, reason: '领取已暂停或正在检查' };
  if (!ledger?.reserve || !ledger?.keyRecords) throw new Error('缺少在线礼包确认记录，未发送领取');
  active.add(client);
  try {
    const world = exactAutomationId(player?.worldId), owner = exactAutomationId(player?.playerId);
    const sameRole = () => exactAutomationId(player?.worldId) === world && exactAutomationId(player?.playerId) === owner;
    if (!world || !owner) return { title, skipped: true, reason: '角色或区服身份未确认' };
    const state = await readOnlineGift(client, config, player);
    if (!sameRole()) return { title, skipped: true, reason: '角色已切换，下次重新核对' };
    const prefix = `onlineGift:${world}:${owner}:`;
    if (valid(state.claimed)) for (const [key, record] of Object.entries(ledger.keyRecords())) {
      if (!key.startsWith(prefix) || record.confirmed) continue;
      const stage = record.details?.stage, rewardId = record.details?.rewardId;
      if ((valid(stage) && stage >= 1 && stage <= state.claimed)
        || (typeof rewardId === 'string' && state.receivedIds.includes(rewardId))) ledger.resolveKey(key, true);
    }
    const now = nowOf(client);
    if (!state.ready) {
      scheduler?.defer(taskKey, nextCheck(state, now));
      return { title, skipped: true, reason: state.reason };
    }
    const key = onlineGiftKey(player, state);
    if (!key) return { title, skipped: true, reason: '在线礼包档位未确认' };
    const record = ledger.keyRecords()[key];
    if (record?.confirmed) {
      scheduler?.defer(taskKey, now + settleAfterUnknownState);
      return { title, skipped: true, reason: '本档已确认领取，等待服务器状态刷新' };
    }
    if (record) {
      const retryAt = record.details?.retryAt ??
        Math.ceil((ledger.reservationTime(key) + (client.serverClockOffsetMs || 0)) / 1000) + retrySeconds;
      if (retryAt > now) {
        scheduler?.defer(taskKey, retryAt);
        return { title, pending: true, skipped: true, reason: '本档领取结果待确认，到时重新核对服务器状态' };
      }
    }
    const fresh = await readOnlineGift(client, config, player);
    if (sameRole() && state.rewardId && fresh.receivedIds.includes(state.rewardId)) {
      if (record) ledger.resolveKey(key, true);
      scheduler?.defer(taskKey, fresh.ready ? nowOf(client) + 1 : nextCheck(fresh, nowOf(client)));
      return { title, skipped: true, reason: `服务器已确认第 ${state.stage} 档在线礼包已领取` };
    }
    if (!enabled() || !client.connected || !sameRole() || !fresh.ready || fresh.rewardId !== state.rewardId ||
        fresh.stage !== state.stage || fresh.claimed !== state.claimed || fresh.nextAt !== state.nextAt) {
      return { title, skipped: true, reason: '领取前状态已变化，下次重新核对' };
    }
    if (record) ledger.cancel({ id: record.id });
    const attempts = (record?.details?.attempts ?? (record ? 1 : 0)) + 1;
    const retryAt = now + Math.min(300, retrySeconds * 2 ** (attempts - 1));
    const details = { kind: 'onlineGift', stage: fresh.stage, rewardId: fresh.rewardId, attempts, retryAt };
    let ticket;
    try {
      ticket = ledger.reserve({}, {}, {}, { uniqueKey: key, details });
    } catch (error) {
      if (ledger.keyRecords()[key]) return { title, skipped: true, reason: '本档已由另一轮处理，等待服务器确认' };
      throw error;
    }
    const beforeSend = () => {
      const now = nowOf(client), current = ledger.keyRecords()[key];
      if (!enabled() || !client.connected || !sameRole() || now < fresh.nextAt || now >= retryAt ||
          current?.id !== ticket.id || current.confirmed) throw new Error('领取前状态已变化，下次重新核对');
    };
    try {
      await client.sendWatch('GotChannelRewardRequest', { rewardId: fresh.rewardId }, { window: 600, beforeSend });
      const after = await readOnlineGift(client, config, player);
      if (sameRole() && after.receivedIds.includes(fresh.rewardId)) {
        ledger.confirm(ticket);
        scheduler?.defer(taskKey, after.ready ? nowOf(client) + 1 : nextCheck(after, nowOf(client)));
        return { title: `在线礼包第 ${fresh.stage} 档已领取`, ok: true, stage: fresh.stage, rewardId: fresh.rewardId };
      }
    } catch (error) {
      if (error.notSent || (error.prompt && error.request === 'GotChannelRewardRequest')) {
        ledger.cancel(ticket);
        return { title, ok: false, error: error.message };
      }
      scheduler?.defer(taskKey, retryAt);
      return { title, ok: false, pending: true, error: error.message };
    }
    scheduler?.defer(taskKey, retryAt);
    return { title, ok: false, pending: true, error: '领取结果待确认，将重新核对在线礼包记录' };
  } finally { active.delete(client); }
}
