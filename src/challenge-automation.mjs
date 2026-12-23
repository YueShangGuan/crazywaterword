import { runStages } from './stages.mjs';
import { runTrialStages } from './trials.mjs';
import { pirateAutoDay, runPirateAdvance } from './pirate-advance.mjs';
import { pirateHuntEnabled } from './pirates.mjs';
import { checkFleetSettlement } from './fleet-settlement.mjs';
import { advanceStageRecommend, isRecommendLineup, stageRecommendLabel } from './stage-recommend.mjs';
import { advanceMainlinePreset, mainlinePresetLabel, mainlineSelectionIds, resetMainlinePreset,
  advanceTrialPreset, trialPresetLabel, trialSelectionIds, resetTrialPreset } from './lineup-execution.mjs';

// 断线重连沿用本次进度。重开挂机时主线和试炼重新计数，海盗先检查当日轮次。
export function createChallengeRun() { return { mainline: {}, trials: {}, pirate: {} }; }

export async function runChallengeRound(client, config, { player, getSettings, state, ledger,
  enabled = () => true, isStageBusy = () => false, isTrialBusy = () => false, isPirateBusy = () => false,
  report = () => {}, signal, wait, executeBattle = work => work(), prepareDispatch = async () => {}, mode = 'all' } = {}) {
  const current = () => enabled() && !signal?.aborted && client.connected !== false;
  const prefs = getSettings()?.progression;
  const battle = async (key, label, progress, allowed, busy, run, rotate = null) => {
    if (!allowed() || !current()) return;
    const finish = entry => report({ key, label, ...entry });
    if (!progress.halted && (progress.failures ?? 0) >= getSettings().progression.maxFailures) {
      // 极限闯关记录与主线多阵容：单条耗尽失败预算先换下一条，全部耗尽才停止。
      if (rotate?.advance()) {
        progress.failures = 0;
        progress.reason = '当前' + rotate.noun + '已达到失败停止次数，切换下一条' + (rotate.label() ? '（' + rotate.label() + '）' : '');
      } else {
        progress.halted = true;
        progress.reason = '已达到当前失败停止次数' + (rotate ? '，' + rotate.noun + '已全部尝试' : '') + '，本次挂机停止该挑战；重新开始挂机可重试';
      }
    }
    if (progress.halted) return finish({ skipped: true, reason: progress.reason });
    if (busy()) return finish({ skipped: true, reason: '手动挑战进行中，本轮跳过' });
    let sent = false, settled = false;
    const live = () => current() && allowed() && !busy();
    const beforeBattle = () => { if (!live()) throw new Error('推关已暂停，未发送挑战'); sent = true; };
    const onLineupPhase = ({ phase }) => {
      progress.lineupPhase = phase;
      progress.lineupRestorePending = phase === 'pending' || phase === 'conflict';
    };
    const onBattle = ({ stage, level = stage, won }) => {
      settled = true;
      if (progress.stage !== stage) progress.failures = 0;
      progress.stage = stage;
      progress.wins = (progress.wins ?? 0) + (won ? 1 : 0);
      progress.failures = won ? 0 : (progress.failures ?? 0) + 1;
      const limit = getSettings().progression.maxFailures;
      progress.halted = progress.failures >= limit;
      if (!won && progress.halted && rotate?.advance()) {
        progress.failures = 0; progress.halted = false;
        progress.reason = `第 ${level} 关战败 ${limit} 次，切换下一条${rotate.noun}` + (rotate.label() ? `（${rotate.label()}）` : '');
      } else {
        const stopped = progress.halted ? (rotate ? `，${rotate.noun}已全部尝试，已停止；重新开始挂机可重试` : '，已停止；重新开始挂机可重试') : '，下轮重试';
        progress.reason = won ? `第 ${level} 关已通关，下轮继续`
          : `第 ${level} 关连续战败 ${progress.failures}/${limit} 次` + stopped;
      }
      // 通关进入下一关后从第一条阵容重新开始轮换。
      if (won) rotate?.reset?.();
      finish({ ok: won, skipped: !won, reason: progress.reason });
    };
    try {
      const result = await run({ beforeBattle, onBattle, enabled: live, onLineupPhase, executeBattle });
      if (!settled) { progress.reason = result.reason; finish({ skipped: true, reason: result.reason }); }
    } catch (error) {
      const rejected = error.prompt && error.request === (key === 'stageAuto' ? 'ChallengeStageRequest' : 'TrialRaidChallengeRequest');
      const unknown = sent && !settled && !error.notSent && !rejected;
      if (unknown) progress.resultUnknown = true;
      if (error.lineupRestorePending) {
        progress.lineupRestorePending = true;
        if (progress.lineupPhase !== 'conflict') progress.lineupPhase = 'pending';
        progress.halted = true;
        const reason = error.lineupRecovery?.reason || error.lineupRestoreError?.message || error.message;
        progress.reason = reason + '；阵容待恢复，恢复后请重新开始挂机';
        return finish({ ok: false, error: progress.reason });
      }
      if (busy() && (!sent || error.notSent)) return finish({ skipped: true, reason: '手动挑战进行中，本轮跳过' });
      if (rejected) {
        progress.reason = error.message + '；服务器明确拒绝，本次不计战败，下轮再检查';
        return finish({ skipped: true, reason: progress.reason });
      }
      // 超时和不匹配战报不能当作战败，也不能下一轮盲目重试。
      if (unknown) progress.halted = true;
      progress.reason = error.message + (unknown ? '；结果未确认，本次挂机停止该挑战' : '');
      finish({ skipped: !live(), ok: false, error: progress.reason });
    }
  };
  if (mode !== 'pirate' && prefs?.enabled) {
    // 极限闯关记录与主线多阵容共用同一轮换协议：失败预算耗尽换下一条，换关自动回到第一条。
    const recommendRotate = isRecommendLineup(getSettings())
      ? { advance: () => advanceStageRecommend(player), label: () => stageRecommendLabel(player), noun: '极限闯关记录' }
      : mainlineSelectionIds(getSettings()).length > 1
        ? { advance: () => advanceMainlinePreset(player), label: () => mainlinePresetLabel(player), reset: () => resetMainlinePreset(player), noun: '阵容' }
        : null;
    await battle('stageAuto', '主线 / 闯关', state.mainline,
      () => getSettings()?.progression?.enabled && getSettings().progression.mainline, isStageBusy,
      options => runStages(client, player, config, { ...options, allowMutate: true, maxFailures: 1, maxWins: 1,
        signal, wait, onBattle: event => { if (event.won) player.mainlineStage = event.stage + 1; options.onBattle(event); } }),
      recommendRotate);
    for (const id of prefs.raidIds) {
      const raidId = Number(id), name = config?.tables?.TrialRaidCfg?.data?.find(row => row.raidId === raidId)?.title ?? '试炼 ' + id;
      // 副本多阵容：与主线共用轮换协议，失败预算耗尽换下一条，通关回到第一条。
      const trialRotate = trialSelectionIds(getSettings(), raidId).length > 1
        ? { advance: () => advanceTrialPreset(player, raidId), label: () => trialPresetLabel(player, raidId),
            reset: () => resetTrialPreset(player, raidId), noun: '阵容' }
        : null;
      await battle('trialAuto:' + id, name, state.trials[id] ??= {},
        () => getSettings()?.progression?.enabled && getSettings().progression.trials && getSettings().progression.raidIds.includes(id),
        () => isTrialBusy(raidId), options => runTrialStages(client, player, config, raidId, { ...options, signal, wait, maxFailures: 1, maxWins: 1 }),
        trialRotate);
    }
  }
  const pirateEnabled = () => pirateHuntEnabled(getSettings());
  if (mode !== 'progression' && pirateEnabled() && current()) {
    if (isPirateBusy()) { report({ key: 'pirateAuto', label: '海盗首杀', skipped: true, reason: '手动首杀推进中，本轮跳过' }); return; }
    try {
      const dailyRun = pirateAutoDay(ledger, player, state.pirate);
      state.pirate = dailyRun.checkpoint;
      if (dailyRun.reason) {
        await checkFleetSettlement(client, player, ledger);
        report({ key: 'pirateAuto', label: '海盗首杀', skipped: true, reason: dailyRun.reason });
        return;
      }
      const spentBefore = state.pirate.state?.spent ?? 0, winsBefore = state.pirate.state?.wins ?? 0;
      const result = await runPirateAdvance({ client, config, player, ledger, checkpoint: state.pirate, dailyRun, oneCheck: true,
        options: structuredClone(getSettings().pirateHunt), getSettings, signal, prepareDispatch,
        enabled: () => current() && pirateEnabled() && !isPirateBusy() });
      const advanced = result.wins > winsBefore, dispatched = result.spent > spentBefore;
      report({ key: 'pirateAuto', label: '海盗首杀', ok: advanced || dispatched, skipped: !advanced && !dispatched,
        reason: result.reason + `（本次首杀 ${result.wins} 次，连续战败 ${result.failures ?? 0} 次，已用汽油 ${result.spent}）` });
    } catch (error) { report({ key: 'pirateAuto', label: '海盗首杀', ok: false, error: error.message }); }
  }
}
