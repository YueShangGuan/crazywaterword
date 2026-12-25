// 远征扫荡兜底与最终通关奖励自动领取（作为 automationTasks 常规功能接入）。
// 语义对照客户端 ExpeditionUtil / ExpeditionEntryView / ExpeditionStageView：
// - 只有 passedRaid 中的期次才可用 ExpeditionSweepRequest{raidId} 扫荡；
// - 扫荡只指定 raidId，最高关卡由服务端回包 passedStage 决定；
// - isExpeditionEnter() = hero.length > 0 || passedStage > 0；
// - 全部通关且 gotFinal=false 时可领取 ExpeditionGotFinalRewardRequest{raidId}。
import { exactAutomationId } from './automation-policy.mjs';

const rows = (config, name) => config?.tables?.[name]?.data ?? [];
const nowOf = client => Math.floor((Date.now() + (client.serverClockOffsetMs || 0)) / 1000);
const valid = value => Number.isSafeInteger(value) && value >= 0;

export function expeditionRaidName(config, raidId) {
  if (!Number.isSafeInteger(raidId) || raidId <= 0) return '未选择';
  const row = rows(config, 'ExpeditionRaidCfg').find(entry => entry.raidId === raidId);
  if (!row) return '远征期次 ' + raidId;
  const params = Array.isArray(row.dungeonParam) ? row.dungeonParam : [row.dungeonParam];
  return String(row.dungeonName ?? '远征期次 ' + raidId).replace(/\{(\d+)\}/g, (match, index) =>
    index < params.length && params[index] != null ? String(params[index]) : match);
}

const beijingTime = seconds => new Date(seconds * 1000).toLocaleString('zh-CN', {
  timeZone: 'Asia/Shanghai', hour12: false,
});
const leftText = seconds => {
  const total = Math.max(0, Math.floor(seconds));
  const days = Math.floor(total / 86400), hours = Math.floor(total % 86400 / 3600), minutes = Math.floor(total % 3600 / 60);
  return days ? `${days}天${hours}小时` : hours ? `${hours}小时${minutes}分钟` : `${minutes}分钟`;
};

export function describeExpedition(raw, config, now) {
  const fail = error => ({
    ok: false, error, status: 'unknown', expired: false, notStarted: false, started: false,
    gotFinal: false, passedStage: 0, stageOrder: 0, stageCount: 0, allStagesPassed: false,
    finalRewardClaimable: false, progressKnown: false, configMissing: false, passedRaid: [],
    sweepTargetRaidId: null, sweepTargetName: null, raidId: 0, raidName: '未选择', endTime: 0, remainingSeconds: 0,
  });
  if (!raw || typeof raw !== 'object') return fail('未读取到远征信息');
  // 总览/日志展示路径可能经过 normalize()，protobuf 原型上的零值/空数组默认字段会缺省。
  const raidId = raw.raidId ?? 0;
  if (!valid(raidId)) return fail('远征期次无效');
  const passedStage = raw.passedStage ?? 0;
  if (!valid(passedStage)) return fail('远征进度无效');
  const rawEndTime = raw.endTime ?? 0;
  if (!valid(rawEndTime)) return fail('远征结束时间无效');
  const endTime = rawEndTime;
  const hero = raw.hero ?? [];
  const rawPassedRaid = raw.passedRaid ?? [];
  if (!Array.isArray(hero)) return fail('远征英雄列表未同步');
  if (!Array.isArray(rawPassedRaid)) return fail('远征已通关期次未同步');
  const gotFinal = raw.gotFinal === true;
  const stages = raidId > 0
    ? rows(config, 'ExpeditionStageCfg').filter(row => row.raidId === raidId).slice().sort((a, b) => a.stageId - b.stageId)
    : [];
  const stageCount = stages.length;
  const stageIndex = stageCount ? stages.findIndex(row => row.stageId === passedStage) : -1;
  const progressKnown = raidId === 0 || stageCount > 0 && (passedStage === 0 || stageIndex >= 0);
  const allStagesPassed = stageCount > 0 && stageIndex === stageCount - 1;
  // 与客户端 ExpeditionUtil.checkInfoIsExpire 一致；结束时间为零时按未同步处理。
  const expired = endTime > 0 && stageCount > 0 && now > endTime &&
    (stageIndex < stageCount - 1 || (stageIndex === stageCount - 1 && gotFinal));
  const passedRaid = [...new Set(rawPassedRaid.filter(valid).filter(id => id > 0))].sort((a, b) => a - b);
  const knownRaids = new Set(rows(config, 'ExpeditionRaidCfg').map(row => row.raidId));
  const sweepTargetRaidId = passedRaid.filter(id => knownRaids.has(id)).at(-1) ?? null;
  const started = !expired && (hero.length > 0 || passedStage > 0);
  const notStarted = !expired && hero.length === 0 && passedStage === 0;
  const finalRewardClaimable = !expired && !gotFinal && progressKnown && allStagesPassed;
  const remainingSeconds = endTime > now ? endTime - now : 0;
  let status = 'notStarted';
  if (expired) status = 'ended';
  else if (gotFinal) status = 'claimed';
  else if (finalRewardClaimable) status = 'claimable';
  else if (started) status = 'active';
  return {
    ok: true, error: null, raidId, raidName: expeditionRaidName(config, raidId), endTime,
    remainingSeconds, expired, started, notStarted, gotFinal, passedStage,
    stageCount, stageIndex, stageOrder: stageIndex >= 0 ? stageIndex + 1 : 0,
    allStagesPassed, finalRewardClaimable, progressKnown,
    configMissing: raidId > 0 && stageCount === 0,
    passedRaid, sweepTargetRaidId,
    sweepTargetName: sweepTargetRaidId ? expeditionRaidName(config, sweepTargetRaidId) : null,
    status,
  };
}

function headline(state, now) {
  if (!state?.ok) return '';
  const end = state.endTime > 0
    ? beijingTime(state.endTime) + (state.expired || now >= state.endTime ? '（已结束）' : `（剩余 ${leftText(state.endTime - now)}）`)
    : '结束时间未同步';
  const progress = state.raidId === 0
    ? '未选择期次'
    : state.stageCount === 0
      ? '关卡配置未同步'
      : state.passedStage > 0
        ? (state.stageOrder >= state.stageCount ? `已通过全部 ${state.stageCount} 关` : `已通过 ${state.stageOrder}/${state.stageCount} 关`)
        : `尚未开始（共 ${state.stageCount} 关）`;
  return `本期结束：${end}；期次：${state.raidName || '未同步'}；${progress}`;
}

const withHeadline = (state, now, text) => {
  const base = headline(state, now);
  return base ? base + '；' + text : text;
};

const sweepKey = (worldId, playerId, raidId, endTime) => `expeditionSweep:${worldId}:${playerId}:${raidId}:${endTime}`;
const finalKey = (worldId, playerId, raidId, endTime) => `expeditionFinal:${worldId}:${playerId}:${raidId}:${endTime}`;

function sweepPlan(state, settings, now) {
  if (!settings?.sweepFallback) return { eligible: false, reason: '远征扫荡兜底未开启', state: 'disabled' };
  if (!state.ok) return { eligible: false, reason: state.error || '远征信息未同步', state: 'error' };
  if (state.expired) return { eligible: false, reason: '本期远征已结束，等待新一期', state: 'waiting' };
  if (state.gotFinal) return { eligible: false, reason: '本期最终奖励已领取，不触发扫荡', state: 'waiting' };
  if (!state.notStarted) return { eligible: false, reason: state.started ? '本期远征已开始，不触发扫荡' : '本期远征状态未同步', state: 'waiting' };
  if (!state.progressKnown) return { eligible: false, reason: '远征关卡配置未同步', state: 'error' };
  if (!state.sweepTargetRaidId) return { eligible: false, reason: '没有已通关可扫荡的远征期次', state: 'waiting' };
  if (!(state.endTime > 0)) return { eligible: false, reason: '本期远征结束时间未同步', state: 'waiting' };
  if (now >= state.endTime) return { eligible: false, reason: '本期远征已结束，等待新一期', state: 'waiting' };
  const leadSeconds = settings.sweepLeadMinutes * 60;
  if (state.remainingSeconds > leadSeconds) {
    return { eligible: false, reason: `尚未到结束前 ${settings.sweepLeadMinutes} 分钟`, state: 'waiting', nextCheckAt: state.endTime - leadSeconds };
  }
  return { eligible: true, raidId: state.sweepTargetRaidId };
}

function finalPlan(state, settings) {
  if (!settings?.finalReward) return { eligible: false, reason: '自动领取通关奖励未开启', state: 'disabled' };
  if (!state.ok) return { eligible: false, reason: state.error || '远征信息未同步', state: 'error' };
  if (state.gotFinal) return { eligible: false, reason: '本期通关奖励已领取', state: 'ok' };
  if (state.expired) return { eligible: false, reason: '本期远征已结束，等待新一期', state: 'waiting' };
  if (state.finalRewardClaimable) {
    if (!(state.endTime > 0)) return { eligible: false, reason: '本期远征结束时间未同步', state: 'waiting' };
    return { eligible: true, raidId: state.raidId };
  }
  return { eligible: false, reason: '本期尚未通关，暂无可领取奖励', state: 'waiting' };
}

function beforeSendOk(enabled) {
  try { return enabled() === true; } catch { return false; }
}

// 明确拒绝或未产生进度不是“结果未知”：保留本期防重键，同时清理待确认预留。
function rejectKey(ledger, key, details) {
  try {
    const current = ledger.keyRecords?.()[key];
    if (current && typeof ledger.retireUnknownKey === 'function') {
      ledger.updateKeyDetails(key, details, current);
      const updated = ledger.keyRecords()[key];
      if (ledger.retireUnknownKey(key, updated)) return;
    }
  } catch { /* 回退到普通未确认记录，仍会阻止本期重复发送。 */ }
  ledger.resolveKey(key, false, details);
}

export async function runExpeditionAutomation(client, protocol, config, player, {
  getSettings, ledger, enabled = () => true, onEntry = () => {},
} = {}) {
  const results = [];
  const report = entry => { results.push(entry); onEntry(entry); };
  const settingsOf = () => {
    const settings = getSettings();
    return {
      sweepFallback: settings?.schedule?.expeditionSweep === true,
      finalReward: settings?.schedule?.expeditionFinalReward === true,
      sweepLeadMinutes: Number.isSafeInteger(settings?.expedition?.sweepLeadMinutes) ? settings.expedition.sweepLeadMinutes : 30,
    };
  };
  const initialSettings = settingsOf();
  const initialSignature = JSON.stringify(initialSettings);
  const worldId = exactAutomationId(player?.worldId);
  const playerId = exactAutomationId(player?.playerId);
  const observations = {
    expeditionSweep: { text: '未开启', state: 'disabled' },
    expeditionFinalReward: { text: '未开启', state: 'disabled' },
  };
  if (!initialSettings.sweepFallback && !initialSettings.finalReward) {
    return { nextCheckAt: null, state: null, results, observations };
  }
  if (!worldId || !playerId) {
    const error = '区服或角色身份未确认，已跳过远征检查';
    const taskKey = initialSettings.sweepFallback ? 'expeditionSweep' : 'expeditionFinalReward';
    report({ title: '远征检查', taskKey, ok: false, error });
    if (initialSettings.sweepFallback) observations.expeditionSweep = { text: error, state: 'error' };
    if (initialSettings.finalReward) observations.expeditionFinalReward = { text: error, state: 'error' };
    return { nextCheckAt: nowOf(client) + 60, state: null, results, observations };
  }
  const settingsUnchanged = () => JSON.stringify(settingsOf()) === initialSignature;
  const canRun = () => beforeSendOk(enabled) && settingsUnchanged();
  const readState = async () => {
    const raw = await client.request('ExpeditionInfoRequest', {}, 'ExpeditionInfoResponse', 8000);
    return { raw, state: describeExpedition(raw, config, nowOf(client)) };
  };
  let { state } = await readState();
  let now = nowOf(client);
  let retryAt = null;
  let sweepPending = false;

  // 核对上一轮未知结果。只有回读的业务状态达到期望才确认；不把未确认记录算作成功。
  if (ledger && typeof ledger.keyRecords === 'function') {
    try {
      for (const [key, record] of Object.entries(ledger.keyRecords())) {
        if (!record || record.confirmed || record.expired) continue;
        const details = record.details;
        if (!details || details.worldId !== worldId || details.playerId !== playerId) continue;
        if (details.kind === 'expeditionSweep' && state.ok && state.raidId === details.raidId &&
          state.endTime === (details.expected?.endTime ?? details.endTime) &&
          (Number.isSafeInteger(details.expected?.passedStage)
            ? state.passedStage >= details.expected.passedStage
            : Number.isSafeInteger(details.beforePassedStage) && state.passedStage > details.beforePassedStage)) {
          ledger.resolveKey(key, true, { ...details, confirmedBy: '回读确认' });
        }
        if (details.kind === 'expeditionFinal' && state.ok && state.gotFinal &&
          state.raidId === details.raidId && state.endTime === details.endTime) {
          ledger.resolveKey(key, true, { ...details, confirmedBy: '回读确认' });
        }
      }
    } catch (error) {
      report({ title: '远征记录核对', taskKey: initialSettings.sweepFallback ? 'expeditionSweep' : 'expeditionFinalReward', ok: false, error: error.message });
    }
  }

  // 1) 扫荡兜底：仅在本期尚未开始、有已通关期次且进入结束前窗口时触发一次。
  let sweepPlanResult = sweepPlan(state, initialSettings, now);
  if (initialSettings.sweepFallback) {
    let observation = { text: withHeadline(state, now, sweepPlanResult.reason), state: sweepPlanResult.state };
    if (sweepPlanResult.eligible) {
      const key = sweepKey(worldId, playerId, sweepPlanResult.raidId, state.endTime);
      const existing = ledger?.keyRecords?.()[key];
      if (!ledger) {
        observation = { text: withHeadline(state, now, '领取记录不可用，无法安全扫荡'), state: 'error' };
      } else if (existing) {
        observation = existing.confirmed
          ? { text: withHeadline(state, now, '本期兜底扫荡已确认，不重复提交'), state: 'ok' }
          : existing.expired
            ? { text: withHeadline(state, now, '本期兜底扫荡曾被拒绝或没有新进度，本期不再重试'), state: 'waiting' }
            : { text: withHeadline(state, now, '本期兜底扫荡已提交，等待确认，不重复提交'), state: 'pending' };
      } else {
        const fresh = await readState();
        const freshNow = nowOf(client);
        const freshPlan = sweepPlan(fresh.state, initialSettings, freshNow);
        if (!canRun()) {
          observation = { text: withHeadline(fresh.state, freshNow, '扫荡条件或设置已变化，未发送'), state: 'waiting' };
        } else if (!freshPlan.eligible || freshPlan.raidId !== sweepPlanResult.raidId || fresh.state.endTime !== state.endTime) {
          state = fresh.state;
          sweepPlanResult = freshPlan;
          observation = { text: withHeadline(state, freshNow, freshPlan.reason || '发送前远征状态已变化，未发送'), state: freshPlan.state };
        } else {
          const details = { kind: 'expeditionSweep', worldId, playerId, raidId: freshPlan.raidId,
            endTime: fresh.state.endTime, leadMinutes: initialSettings.sweepLeadMinutes,
            beforePassedStage: fresh.state.passedStage };
          let ticket;
          try {
            ticket = ledger.reserve({}, {}, {}, { uniqueKey: key, details });
          } catch (error) {
            observation = { text: withHeadline(fresh.state, freshNow, error.message), state: 'waiting' };
            ticket = null;
          }
          if (ticket) {
            let reply, sent = false;
            try {
              if (!canRun()) {
                ledger.cancel(ticket);
                observation = { text: withHeadline(fresh.state, freshNow, '发送前已暂停或设置已变化，未发送扫荡'), state: 'waiting' };
              } else {
                sent = true;
                reply = await client.request('ExpeditionSweepRequest', { raidId: freshPlan.raidId }, 'ExpeditionSweepResponse', 10000);
              }
            } catch (error) {
              const notSent = error.notSent === true;
              const rejected = !notSent && error.prompt && error.request === 'ExpeditionSweepRequest';
              if (notSent) {
                ledger.cancel(ticket);
                retryAt = Math.min(fresh.state.endTime, nowOf(client) + 30);
                observation = { text: withHeadline(fresh.state, nowOf(client), '扫荡未发送：' + error.message), state: 'waiting' };
                report({ title: '远征扫荡兜底', taskKey: 'expeditionSweep', ok: false, skipped: true, reason: observation.text });
              } else if (rejected) {
                rejectKey(ledger, key, { ...details, outcome: 'rejected', error: error.message });
                observation = { text: withHeadline(fresh.state, nowOf(client), '服务器拒绝扫荡：' + error.message), state: 'waiting' };
                report({ title: '远征扫荡兜底', taskKey: 'expeditionSweep', ok: false, skipped: true, reason: observation.text });
              } else {
                observation = { text: withHeadline(fresh.state, nowOf(client), '扫荡结果未知，已保留记录不重复提交：' + error.message), state: 'pending' };
                report({ title: '远征扫荡兜底', taskKey: 'expeditionSweep', ok: false, pending: true, status: 'pending', error: observation.text });
              }
              sweepPending = sent && !notSent && !rejected;
            }
            if (reply) {
              const replyOk = reply && valid(reply.passedStage) && reply.passedStage > fresh.state.passedStage &&
                valid(reply.endTime) && reply.endTime > 0;
              if (!replyOk) {
                rejectKey(ledger, key, { ...details, outcome: 'no-progress', reply: { passedStage: reply?.passedStage, endTime: reply?.endTime } });
                observation = { text: withHeadline(fresh.state, nowOf(client), '扫荡回包没有新的进度，未计为成功'), state: 'waiting' };
                report({ title: '远征扫荡兜底', taskKey: 'expeditionSweep', ok: false, skipped: true, reason: observation.text });
              } else {
                const expected = { passedStage: reply.passedStage, endTime: reply.endTime };
                try { ledger.updateKeyDetails(key, { ...details, expected }); } catch { /* 记录已写入，确认仍可回读核对 */ }
                observation = { text: withHeadline(fresh.state, nowOf(client), '扫荡已发送，正在回读确认'), state: 'sent' };
                let after = null;
                try { after = await readState(); } catch { after = null; }
                if (after && after.state.ok && after.state.raidId === freshPlan.raidId &&
                  after.state.endTime === reply.endTime && after.state.passedStage >= reply.passedStage &&
                  after.state.passedStage > fresh.state.passedStage) {
                  ledger.resolveKey(key, true, { ...details, expected, confirmedBy: '回读确认' });
                  state = after.state;
                  sweepPending = false;
                  const stageText = after.state.stageOrder ? `，已通过第 ${after.state.stageOrder}/${after.state.stageCount} 关` : '';
                  observation = { text: withHeadline(after.state, nowOf(client), `已扫荡${after.state.raidName}${stageText}`), state: 'ok' };
                  report({ title: '远征扫荡兜底', taskKey: 'expeditionSweep', ok: true,
                    note: observation.text, reward: reply.reward ?? null });
                } else {
                  sweepPending = true;
                  observation = { text: withHeadline(fresh.state, nowOf(client), '扫荡回包已收到但状态尚未同步，保留记录不重复提交'), state: 'pending' };
                  report({ title: '远征扫荡兜底', taskKey: 'expeditionSweep', ok: false, pending: true,
                    status: 'pending', error: observation.text });
                }
              }
            }
          }
        }
      }
    }
    observations.expeditionSweep = observation;
  }

  // 2) 最终通关奖励：只要本期全部通关且尚未领取就独立触发，不要求处于结束前窗口。
  let finalPlanResult = finalPlan(state, initialSettings);
  if (initialSettings.finalReward && !sweepPending) {
    let observation = { text: withHeadline(state, now, finalPlanResult.reason), state: finalPlanResult.state };
    if (finalPlanResult.eligible) {
      const key = finalKey(worldId, playerId, state.raidId, state.endTime);
      const existing = ledger?.keyRecords?.()[key];
      if (!ledger) {
        observation = { text: withHeadline(state, now, '领取记录不可用，无法安全领取通关奖励'), state: 'error' };
      } else if (existing) {
        observation = existing.confirmed
          ? { text: withHeadline(state, now, '本期通关奖励已领取'), state: 'ok' }
          : existing.expired
            ? { text: withHeadline(state, now, '本期通关奖励领取曾被拒绝，本期不再重试'), state: 'waiting' }
            : { text: withHeadline(state, now, '本期通关奖励领取待确认，不重复提交'), state: 'pending' };
      } else {
        const fresh = await readState();
        const freshPlan = finalPlan(fresh.state, initialSettings);
        if (!canRun()) {
          observation = { text: withHeadline(fresh.state, nowOf(client), '领取条件或设置已变化，未发送'), state: 'waiting' };
        } else if (!freshPlan.eligible || fresh.state.raidId !== state.raidId || fresh.state.endTime !== state.endTime ||
          fresh.state.passedStage !== state.passedStage) {
          state = fresh.state;
          finalPlanResult = freshPlan;
          observation = { text: withHeadline(state, nowOf(client), freshPlan.reason || '发送前通关奖励状态已变化，未发送'), state: freshPlan.state };
        } else {
          const details = { kind: 'expeditionFinal', worldId, playerId, raidId: fresh.state.raidId,
            passedStage: fresh.state.passedStage, endTime: fresh.state.endTime };
          let ticket;
          try {
            ticket = ledger.reserve({}, {}, {}, { uniqueKey: key, details });
          } catch (error) {
            observation = { text: withHeadline(fresh.state, nowOf(client), error.message), state: 'waiting' };
            ticket = null;
          }
          if (ticket) {
            let reply, sent = false;
            try {
              if (!canRun()) {
                ledger.cancel(ticket);
                observation = { text: withHeadline(fresh.state, nowOf(client), '发送前已暂停或设置已变化，未发送通关奖励领取'), state: 'waiting' };
              } else {
                sent = true;
                reply = await client.request('ExpeditionGotFinalRewardRequest', { raidId: fresh.state.raidId }, ['GotRewardResponse', 'OkResponse'], 10000);
              }
            } catch (error) {
              const notSent = error.notSent === true;
              const rejected = !notSent && error.prompt && error.request === 'ExpeditionGotFinalRewardRequest';
              if (notSent) {
                ledger.cancel(ticket);
                retryAt = Math.min(retryAt ?? Infinity, nowOf(client) + 30);
                observation = { text: withHeadline(fresh.state, nowOf(client), '通关奖励领取未发送：' + error.message), state: 'waiting' };
                report({ title: '远征通关奖励', taskKey: 'expeditionFinalReward', ok: false, skipped: true, reason: observation.text });
              } else if (rejected) {
                rejectKey(ledger, key, { ...details, outcome: 'rejected', error: error.message });
                observation = { text: withHeadline(fresh.state, nowOf(client), '服务器拒绝领取通关奖励：' + error.message), state: 'waiting' };
                report({ title: '远征通关奖励', taskKey: 'expeditionFinalReward', ok: false, skipped: true, reason: observation.text });
              } else {
                observation = { text: withHeadline(fresh.state, nowOf(client), '通关奖励领取结果未知，已保留记录不重复提交：' + error.message), state: 'pending' };
                report({ title: '远征通关奖励', taskKey: 'expeditionFinalReward', ok: false, pending: true, status: 'pending', error: observation.text });
              }
            }
            if (reply) {
              let after = null;
              try { after = await readState(); } catch { after = null; }
              if (after && after.state.ok && after.state.gotFinal && after.state.raidId === fresh.state.raidId &&
                after.state.endTime === fresh.state.endTime) {
                ledger.resolveKey(key, true, { ...details, confirmedBy: '回读确认' });
                state = after.state;
                observation = { text: withHeadline(after.state, nowOf(client), '已领取远征通关奖励'), state: 'ok' };
                report({ title: '远征通关奖励', taskKey: 'expeditionFinalReward', ok: true, note: observation.text, reward: reply?.reward ?? null });
              } else {
                observation = { text: withHeadline(fresh.state, nowOf(client), '通关奖励领取回包已收到但尚未确认，保留记录不重复提交'), state: 'pending' };
                report({ title: '远征通关奖励', taskKey: 'expeditionFinalReward', ok: false, pending: true, status: 'pending', error: observation.text });
              }
            }
          }
        }
      }
    }
    observations.expeditionFinalReward = observation;
  } else if (initialSettings.finalReward && sweepPending) {
    observations.expeditionFinalReward = { text: withHeadline(state, nowOf(client), '等待远征扫荡回读确认后再检查通关奖励'), state: 'waiting' };
  }

  // 调度建议：窗口前睡到窗口开始；监控最终奖励时按分钟级复查；过期后低频探测新一期。
  const finalNow = nowOf(client);
  let nextCheckAt = finalNow + 60;
  if (state?.ok) {
    if (state.expired) nextCheckAt = finalNow + 300;
    else if (!(state.endTime > 0)) nextCheckAt = finalNow + 300;
    else if (finalNow >= state.endTime) nextCheckAt = finalNow + 300;
    else {
      const leadSeconds = initialSettings.sweepLeadMinutes * 60;
      const windowStart = state.endTime - leadSeconds;
      const candidates = [];
      if (initialSettings.sweepFallback) {
        if (state.notStarted && state.sweepTargetRaidId && state.progressKnown) {
          if (finalNow < windowStart) candidates.push(windowStart);
          else candidates.push(state.endTime + 5);
        } else {
          candidates.push(state.endTime + 5);
        }
      }
      if (initialSettings.finalReward && !state.gotFinal) candidates.push(finalNow + 60);
      if (initialSettings.finalReward && state.gotFinal) candidates.push(state.endTime + 5);
      if (!candidates.length) candidates.push(finalNow + 60);
      nextCheckAt = Math.min(...candidates);
    }
  } else nextCheckAt = finalNow + 60;
  if (retryAt != null) nextCheckAt = Math.min(nextCheckAt, retryAt);
  if (!settingsUnchanged()) nextCheckAt = finalNow;
  return { nextCheckAt, state, results, observations };
}
