import { uidText } from './hero-equipment.mjs';
import { RECOMMEND_LINEUP_ID, readLineupEditor, validateEditorFormation } from './saved-lineups.mjs';
import { resolveStageRecommendLineup, stageRecommendLabel } from './stage-recommend.mjs';
import { withTemporaryLineup } from './lineup-runtime.mjs';

function optionalRole(player) {
  const playerId = uidText(player?.playerId ?? player?.id);
  const worldId = uidText(player?.bornWorldId || player?.worldId);
  return playerId && worldId ? { playerId, worldId } : null;
}

export function lineupRole(player) {
  const role = optionalRole(player);
  if (!role) throw new Error('无法确认阵容所属角色与区服，请重新连接');
  return role;
}

export function selectedSavedLineup(settings, { mode, raidId, presetId, player } = {}) {
  const lineups = settings?.lineups;
  let selected = presetId;
  if (selected === undefined) {
    if (mode === 'trial') {
      const multi = trialMultiSelection(settings, player, raidId);
      selected = multi ? multi.id
        : lineups?.trialPresets?.find(binding => binding.raidId === String(raidId))?.presetId ?? '';
    } else {
      const multi = mainlineMultiSelection(settings, player);
      selected = multi ? multi.id : lineups?.mainlinePresetId ?? '';
    }
  }
  if (typeof selected !== 'string') throw new Error('请选择有效的保存阵容');
  if (!selected) return null;
  if (selected === RECOMMEND_LINEUP_ID) return { id: RECOMMEND_LINEUP_ID, name: '极限闯关阵容', recommend: true };
  const preset = lineups?.presets?.find(item => item.id === selected);
  if (!preset) throw new Error('所选阵容已删除，请重新选择');
  return structuredClone(preset);
}

// ---- 主线多阵容轮换 -------------------------------------------------------
// 与极限闯关记录的轮换规则一致：状态按角色保存在内存，换关（mainlineStage 变化）
// 或所选列表变化时重置回第一条；失败预算耗尽由 challenge-automation 调 advance。
const mainlineRotations = new Map();

export function mainlineSelectionIds(settings) {
  const lineups = settings?.lineups;
  if (Array.isArray(lineups?.mainlinePresetIds)) return lineups.mainlinePresetIds;
  // 兼容未经校验流程的设置对象（旧存档直读）。
  const legacy = lineups?.mainlinePresetId;
  return legacy ? [legacy] : [];
}

function rotationRoleKey(player) {
  const playerId = uidText(player?.playerId ?? player?.id);
  const worldId = uidText(player?.bornWorldId || player?.worldId);
  return playerId && worldId ? playerId + '@' + worldId : null;
}

function mainlineRotationState(settings, player) {
  const ids = mainlineSelectionIds(settings).filter(id => id !== RECOMMEND_LINEUP_ID);
  if (ids.length < 2) return null;
  const key = rotationRoleKey(player);
  if (!key) throw new Error('无法确认角色身份，请重新连接');
  const stage = Number(player?.mainlineStage ?? 0);
  const signature = ids.join('\n');
  let state = mainlineRotations.get(key);
  if (!state || state.stage !== stage || state.signature !== signature) {
    state = { stage, signature, ids, index: 0 };
    mainlineRotations.set(key, state);
  }
  return state;
}

function mainlineMultiSelection(settings, player) {
  const state = mainlineRotationState(settings, player);
  return state ? { id: state.ids[state.index], index: state.index, total: state.ids.length } : null;
}

// 失败预算耗尽时切换到下一条；没有下一条返回 false，由调用方决定停止。
export function advanceMainlinePreset(player) {
  const state = mainlineRotations.get(rotationRoleKey(player));
  if (!state || state.index + 1 >= state.ids.length) return false;
  state.index += 1;
  return true;
}

export function resetMainlinePreset(player) {
  const state = mainlineRotations.get(rotationRoleKey(player));
  if (state) state.index = 0;
}

export function mainlinePresetLabel(player) {
  const state = mainlineRotations.get(rotationRoleKey(player));
  if (!state?.ids?.length) return '';
  return '第 ' + (state.index + 1) + '/' + state.ids.length + ' 条';
}

// ---- 副本多阵容轮换 -------------------------------------------------------
// 与主线一致：状态按角色+副本保存在内存；所选列表变化重置回第一条，
// 通关（battle 的 rotate.reset）也回到第一条。
const trialRotations = new Map();

export function trialSelectionIds(settings, raidId) {
  const binding = Array.isArray(settings?.lineups?.trialPresets)
    ? settings.lineups.trialPresets.find(item => item.raidId === String(raidId))
    : null;
  if (Array.isArray(binding?.presetIds)) return binding.presetIds;
  return binding?.presetId ? [binding.presetId] : [];
}

function trialRotationState(settings, player, raidId) {
  const ids = trialSelectionIds(settings, raidId);
  if (ids.length < 2) return null;
  const key = rotationRoleKey(player);
  if (!key) throw new Error('无法确认角色身份，请重新连接');
  const signature = ids.join('\n');
  const mapKey = key + '#' + raidId;
  let state = trialRotations.get(mapKey);
  if (!state || state.signature !== signature) {
    state = { signature, ids, index: 0 };
    trialRotations.set(mapKey, state);
  }
  return state;
}

function trialMultiSelection(settings, player, raidId) {
  const state = trialRotationState(settings, player, raidId);
  return state ? { id: state.ids[state.index], index: state.index, total: state.ids.length } : null;
}

export function advanceTrialPreset(player, raidId) {
  const state = trialRotations.get(rotationRoleKey(player) + '#' + raidId);
  if (!state || state.index + 1 >= state.ids.length) return false;
  state.index += 1;
  return true;
}

export function resetTrialPreset(player, raidId) {
  const state = trialRotations.get(rotationRoleKey(player) + '#' + raidId);
  if (state) state.index = 0;
}

export function trialPresetLabel(player, raidId) {
  const state = trialRotations.get(rotationRoleKey(player) + '#' + raidId);
  if (!state?.ids?.length) return '';
  return '第 ' + (state.index + 1) + '/' + state.ids.length + ' 条';
}

// Call within the caller's account queue. Both console and CLI use this path.
export function createLineupExecutor(client, {
  accountId, getPlayer, getSettings, getConfig, presetId,
  enabled = () => client.connected !== false, onPhase = () => {},
}) {
  return async (work, context = {}) => {
    const current = () => enabled() && !context.signal?.aborted && context.enabled?.() !== false;
    const notify = event => {
      try { context.onLineupPhase?.(event); } catch { /* State observers cannot interrupt cleanup. */ }
      try { onPhase(event); } catch { /* Logs cannot interrupt cleanup. */ }
    };
    if (!current()) throw new Error('挑战已停止，未切换阵容');
    // presetId 支持函数形式：手动挑战页多阵容轮换时每次战斗取当前下标对应的阵容。
    const preset = selectedSavedLineup(getSettings(), {
      ...context,
      presetId: typeof presetId === 'function' ? presetId() : presetId,
      player: getPlayer(),
    });
    const player = getPlayer();
    if (!preset) {
      // Runtime checks pending recovery after acquiring account ownership. Even
      // a default-lineup battle must not cross another task's snapshot window.
      return withTemporaryLineup(client, {
        accountId, role: optionalRole(player), formation: null, enabled: current, onPhase: notify,
      }, work);
    }
    const role = lineupRole(player);
    const editor = await readLineupEditor(client, getConfig(), player);
    if (preset.recommend) {
      const resolved = await resolveStageRecommendLineup(client, { config: getConfig(), player, editor });
      // 没有任何记录匹配得上：按规则不切阵，用游戏当前阵容尝试进攻。
      if (resolved.fallback) {
        return withTemporaryLineup(client, {
          accountId, role, formation: null, enabled: current, onPhase: notify,
        }, work);
      }
      const label = '极限闯关记录 ' + (stageRecommendLabel(player) || '第 ' + (resolved.index + 1) + '/' + resolved.total + ' 条');
      return withTemporaryLineup(client, {
        accountId, role, formation: resolved.formation, enabled: current,
        onPhase: event => notify({ ...event, lineupId: preset.id, lineupName: label }),
      }, work);
    }
    const formation = validateEditorFormation(preset.formation, editor);
    return withTemporaryLineup(client, {
      accountId, role, formation, enabled: current,
      onPhase: event => notify({ ...event, lineupId: preset.id, lineupName: preset.name }),
    }, work);
  };
}
