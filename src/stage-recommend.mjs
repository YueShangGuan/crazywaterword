import fs from 'node:fs';
import path from 'node:path';
import { toNumber } from './client.mjs';
import { uidText } from './hero-equipment.mjs';
import { RECOMMEND_LINEUP_ID, validateEditorFormation } from './saved-lineups.mjs';

// 极限闯关记录：RaidExtremePassRequest{module:1, raidId:当前关卡} 直接返回 3 条
// DispRaidExtremePass{nickname, power, hero:[{heroId, pos}], replayId}——玩家名、
// 战力与英雄站位都在列表里（自由站位，无阵型编号），replayId 可用于观看回放。
// 套用规则（用户定稿）：严格匹配——记录站位必须完整落在某个已解锁阵型的站位集内；
// 没有任何记录匹配得上时，不切阵，用游戏当前阵容尝试进攻。
// 注意：RecommendForm*/RecommendReport* 是另一个"推荐阵容"系统，返回的记录与
// 游戏内极限闯关入口不一致，勿用。

export { RECOMMEND_LINEUP_ID };

export function isRecommendLineup(settings) {
  return settings?.lineups?.mainlinePresetId === RECOMMEND_LINEUP_ID;
}

function recommendRoleKey(player) {
  const playerId = uidText(player?.playerId ?? player?.id);
  const worldId = uidText(player?.bornWorldId || player?.worldId);
  return playerId && worldId ? playerId + '@' + worldId : null;
}

const debugFile = () => path.resolve(process.env.CW_DATA_DIR || path.resolve(import.meta.dirname, '../data'), 'stage-recommend-debug.json');
let lastDumpAt = 0;

// 每次读取都留一份原始数据快照（10 秒节流），用于核对服务器实际返回的记录。
function dumpReadSnapshot(player, records) {
  const now = Date.now();
  if (now - lastDumpAt < 10_000) return;
  lastDumpAt = now;
  try {
    fs.mkdirSync(path.dirname(debugFile()), { recursive: true });
    fs.writeFileSync(debugFile(), JSON.stringify({
      at: new Date().toISOString(), mainlineStage: Number(player?.mainlineStage ?? 0),
      records: records.map(record => ({
        recommendId: record.recommendId, name: record.name, power: record.power,
        stage: record.stage, presetId: record.presetId, slots: record.slots,
      })),
    }, null, 2));
  } catch { /* 诊断快照失败不影响主流程。 */ }
}

// 轮换状态按角色保存在内存：换关（mainlineStage 变化）自动重置回第一条。
const rotationStates = new Map();

function recommendState(player) {
  const key = recommendRoleKey(player);
  if (!key) throw new Error('无法确认角色身份，请重新连接');
  const stage = Number(player?.mainlineStage ?? 0);
  let state = rotationStates.get(key);
  if (!state || state.stage !== stage) {
    state = { stage, records: null, index: 0 };
    rotationStates.set(key, state);
  }
  return state;
}

export async function readStageRecommendRecords(client, config, player) {
  const protocol = client?.protocol;
  if (!protocol?.RaidExtremePassRequest || !protocol?.RaidExtremePassResponse) {
    throw new Error('当前协议缺少极限闯关记录接口');
  }
  const raidId = Number(player?.mainlineStage ?? 0);
  if (!Number.isSafeInteger(raidId) || raidId < 1) throw new Error('尚未同步到有效的主线关卡，无法读取极限闯关记录');
  // module=3 为主线的极限闯关记录（12-07 实测定案；module=1 是超凡英雄，会报
  // "hero raid config missing"）。
  const reply = await client.request('RaidExtremePassRequest', { module: 3, raidId }, 'RaidExtremePassResponse');
  const passes = Array.isArray(reply?.pass) ? reply.pass : [];
  const records = passes.map((pass, index) => {
    const slots = (Array.isArray(pass?.hero) ? pass.hero : [])
      .filter(hero => hero?.heroId && hero?.pos
        && Number.isSafeInteger(hero.pos.x) && Number.isSafeInteger(hero.pos.y))
      .map(hero => ({ heroId: hero.heroId, pos: { x: hero.pos.x, y: hero.pos.y } }));
    return {
      recommendId: uidText(pass?.replayId) || String(index + 1),
      name: String(pass?.nickname ?? '').trim() || '玩家' + (index + 1),
      power: toNumber(pass?.power ?? 0),
      stage: raidId,
      presetId: null,
      slots,
      reason: slots.length ? '' : '记录没有英雄站位',
    };
  });
  // 与游戏界面一致：最多取前 3 条。
  const kept = records.slice(0, 3);
  dumpReadSnapshot(player, kept);
  return kept;
}

function currentPetUid(editor) {
  return editor?.formation?.petUid || '0';
}

// 严格匹配：记录的全部站位必须完整落在某个已解锁阵型的站位集内。
// 多个阵型都能容纳时取容量最贴近的，尽量按记录原样套用。
export function matchRecommendFormation(editor, slots) {
  const definitions = (editor?.formations ?? []).filter(definition =>
    definition.unlocked && Array.isArray(definition.positions) && definition.positions.length >= slots.length);
  const containing = definitions.filter(definition => slots.every(slot =>
    definition.positions.some(position => position.x === slot.pos.x && position.y === slot.pos.y)));
  return containing.sort((left, right) => left.positions.length - right.positions.length)[0] ?? null;
}

// 把一条记录落成当前角色可用的阵容：优先记录自带阵型编号，其次严格匹配已解锁阵型。
// 海兽保留角色当前阵容的，只同步阵型与英雄站位。
export function prepareRecommendFormation(config, editor, record) {
  void config;
  if (!record.slots?.length) return { reason: record.reason || '记录没有英雄站位' };
  if (record.presetId != null) {
    try {
      return { formation: validateEditorFormation({ presetId: record.presetId, heroPositions: record.slots, petUid: currentPetUid(editor) }, editor) };
    } catch (error) { return { reason: error.message }; }
  }
  const definition = matchRecommendFormation(editor, record.slots);
  if (!definition) return { reason: '站位无法匹配任何已解锁阵型' };
  try {
    return { formation: validateEditorFormation({ presetId: definition.presetId, heroPositions: record.slots, petUid: currentPetUid(editor) }, editor) };
  } catch (error) { return { reason: error.message }; }
}

// 只从当前下标向后找可用记录：已耗尽失败次数的记录不会被重新选中。
// 全部记录都匹配不上时返回 fallback（用游戏当前阵容进攻），读取失败才抛错。
export async function resolveStageRecommendLineup(client, { config, player, editor }) {
  const state = recommendState(player);
  if (!state.records) state.records = await readStageRecommendRecords(client, config, player);
  if (!state.records.length) return { formation: null, fallback: true, total: 0 };
  const reasons = [];
  for (let cursor = state.index; cursor < state.records.length; cursor++) {
    const record = state.records[cursor];
    const prepared = prepareRecommendFormation(config, editor, record);
    if (!prepared.formation) { reasons.push('第' + (cursor + 1) + '条（' + record.name + '）' + prepared.reason); continue; }
    state.index = cursor;
    return { formation: prepared.formation, record, index: cursor, total: state.records.length };
  }
  return { formation: null, fallback: true, total: state.records.length, reasons };
}

// 失败预算耗尽时切换到下一条；没有下一条返回 false，由调用方决定停止。
export function advanceStageRecommend(player) {
  const state = recommendState(player);
  if (!state.records?.length || state.index + 1 >= state.records.length) return false;
  state.index += 1;
  return true;
}

export function stageRecommendLabel(player) {
  const key = recommendRoleKey(player);
  const state = key && rotationStates.get(key);
  if (!state?.records?.length) return '';
  return '第 ' + (state.index + 1) + '/' + state.records.length + ' 条';
}

// 查看弹窗用的只读视图：列出全部记录（含不可用原因），不改动轮换状态。
export async function buildStageRecommendView(client, config, player, editor) {
  const records = await readStageRecommendRecords(client, config, player);
  return {
    stage: Number(player?.mainlineStage ?? 0),
    total: records.length,
    records: records.map(record => {
      const prepared = prepareRecommendFormation(config, editor, record);
      return {
        recommendId: record.recommendId, name: record.name, power: record.power, stage: record.stage,
        usable: !!prepared.formation, reason: prepared.formation ? '' : prepared.reason,
        formation: prepared.formation || null,
        // 原始站位始终回传：即使落不到阵型，弹窗也要把记录画在棋盘上。
        slots: record.slots,
      };
    }),
  };
}
