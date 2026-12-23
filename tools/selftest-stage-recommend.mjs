import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// lineup-runtime 的恢复记录与文件锁都写在数据目录，测试必须先指向临时目录。
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-stage-recommend-'));
process.env.CW_DATA_DIR = directory;

const { loadProtocol } = await import('../src/proto.mjs');
const { RECOMMEND_LINEUP_ID, readLineupEditor, validateLineupSettings } = await import('../src/saved-lineups.mjs');
const { selectedSavedLineup, createLineupExecutor } = await import('../src/lineup-execution.mjs');
const { readStageRecommendRecords, resolveStageRecommendLineup, advanceStageRecommend, stageRecommendLabel,
  buildStageRecommendView, isRecommendLineup } = await import('../src/stage-recommend.mjs');
const { createChallengeRun, runChallengeRound } = await import('../src/challenge-automation.mjs');
const { wireUid } = await import('../src/hero-equipment.mjs');

const protocol = loadProtocol();
const slots = (id, positions) => positions.map(position => ({ id, position }));
const config = { tables: {
  StageCfg: { data: [{ stage: 5, playerLevel: 1 }] },
  FormationHeroNumCfg: { data: [{ heroNum: 3, mainlineStage: 0 }] },
  FormationTypeUnlockCfg: { data: [{ id: 7, name: '攻速增强' }] },
  FormationTypePositionCfg: { data: [...slots(1, [[1, 1], [4, 4], [2, 2]]), ...slots(7, [[5, 5], [5, 1], [4, 6]])] },
  HeroCfg: { data: ['h0', 'h1', 'h2', 'h3', 'h4', 'h5'].map(id => ({ id, name: '英雄' + id, career: '战士' })) },
} };

// 三条记录：0 可用（自由站位落在阵型7）、1 缺英雄 h9、2 可用（基础阵型1）。
// RaidExtremePass 记录不带回放以外的阵型信息，站位是自由坐标。
const passes = () => ([
  { playerId: wireUid('801'), nickname: '低战大佬', power: { low: 120, high: 0, unsigned: false }, replayId: wireUid('901'),
    hero: [
      { heroId: 'h0', pos: { x: 5, y: 5 } },
      { heroId: 'h1', pos: { x: 5, y: 1 } },
      { heroId: 'h2', pos: { x: 4, y: 6 } },
    ] },
  { playerId: wireUid('802'), nickname: '缺英雄', power: 200, replayId: wireUid('902'),
    hero: [{ heroId: 'h9', pos: { x: 1, y: 1 } }] },
  { playerId: wireUid('803'), nickname: '平民阵', power: 300, replayId: wireUid('903'),
    hero: [
      { heroId: 'h3', pos: { x: 1, y: 1 } },
      { heroId: 'h4', pos: { x: 4, y: 4 } },
    ] },
]);

function fixture(overrides = {}) {
  const f = {
    protocol,
    playerId: '9007199254741' + String(++fixtureSerial).padStart(2, '0'),
    raidId: 5,
    heroes: ['h0', 'h1', 'h2', 'h3', 'h4', 'h5'].map(heroId => ({ heroId, level: 1, star: 1, power: { low: 1, high: 0, unsigned: false } })),
    presets: [1, 7],
    mainline: { presetId: 1, heroPositions: [{ heroId: 'h5', pos: { x: 2, y: 2 } }], petUid: wireUid('9') },
    pets: [{ uid: wireUid('9'), petId: 'p1' }],
    passData: passes(),
    writes: [], names: [], results: [],
    async request(name, body, response) {
      assert(protocol[name], name);
      assert(protocol[response], response);
      this.names.push(name);
      if (name === 'RaidExtremePassRequest') {
        assert.equal(body.module, 3, '主线极限闯关记录固定 module=3');
        assert.equal(body.raidId, this.raidId, '按当前主线关卡查询记录');
        return { pass: structuredClone(this.passData) };
      }
      if (name === 'AllHeroRequest') return { heroes: structuredClone(this.heroes) };
      if (name === 'MyFormationPresetRequest') return { ids: [...this.presets] };
      if (name === 'AllPetRequest') return { pets: structuredClone(this.pets) };
      if (name === 'GetFormationRequest') {
        this.current ??= structuredClone(this.mainline);
        return { formation: structuredClone(this.current) };
      }
      if (name === 'SaveFormationRequest') {
        assert.equal(body.module, 1);
        this.writes.push(structuredClone(body.formation));
        this.current = structuredClone(body.formation);
        return { formation: structuredClone(body.formation) };
      }
      if (name === 'ChallengeStageRequest') {
        const won = this.results.shift() ?? false;
        return { initialData: { mainlineStage: body.stage }, stats: { isLeftWin: won } };
      }
      throw new Error('隔离夹具禁止未声明请求：' + name);
    },
    ...overrides,
  };
  return f;
}

let fixtureSerial = 0;

const playerFor = (client, stage = 5) => ({ playerId: client.playerId, bornWorldId: '31', mainlineStage: stage, level: 30 });
const settings = (maxFailures = 3) => ({
  progression: { enabled: true, mainline: true, trials: false, raidIds: [], maxFailures },
  lineups: { presets: [], mainlinePresetId: RECOMMEND_LINEUP_ID, trialPresets: [] },
});

// 1. 常量与设置校验：主线放行哨兵值，试炼与其他值照旧拒绝。
{
  assert.equal(RECOMMEND_LINEUP_ID, 'recommend');
  validateLineupSettings({ presets: [], mainlinePresetId: RECOMMEND_LINEUP_ID, trialPresets: [] });
  assert.throws(() => validateLineupSettings({ presets: [], mainlinePresetId: 'ghost', trialPresets: [] }), /主线选择的阵容已不存在/);
  assert.throws(() => validateLineupSettings({
    presets: [], mainlinePresetId: '', trialPresets: [{ raidId: '1', presetId: RECOMMEND_LINEUP_ID }],
  }), /副本选择的阵容已不存在/);
  assert.equal(isRecommendLineup({ lineups: { mainlinePresetId: RECOMMEND_LINEUP_ID } }), true);
  assert.equal(isRecommendLineup({ lineups: { mainlinePresetId: '' } }), false);
}

// 2. selectedSavedLineup：哨兵值返回标记，不查 presets。
{
  const marker = selectedSavedLineup({ lineups: { presets: [], mainlinePresetId: RECOMMEND_LINEUP_ID, trialPresets: [] } }, { mode: 'mainline' });
  assert.equal(marker.recommend, true);
  assert.equal(marker.name, '极限闯关阵容');
  assert.equal(selectedSavedLineup({ lineups: { presets: [], mainlinePresetId: '', trialPresets: [] } }, { mode: 'mainline' }), null);
}

// 3. 记录读取：玩家名/战力/站位/replayId 直接来自 RaidExtremePassResponse。
{
  const client = fixture();
  const player = playerFor(client);
  const records = await readStageRecommendRecords(client, config, player);
  assert.equal(records.length, 3);
  assert.equal(records[0].name, '低战大佬');
  assert.equal(records[0].recommendId, '901', '记录标识为回放 replayId');
  assert.equal(records[0].power, 120);
  assert.equal(records[0].presetId, null, '记录不带回阵型编号');
  assert.deepEqual(records[0].slots.map(slot => [slot.heroId, slot.pos.x, slot.pos.y]),
    [['h0', 5, 5], ['h1', 5, 1], ['h2', 4, 6]]);
  assert.deepEqual(records[1].slots.map(slot => slot.heroId), ['h9']);
  assert.deepEqual(records[2].slots.map(slot => slot.heroId), ['h3', 'h4']);
}

// 3.5 关卡没有记录时返回 fallback（用游戏当前阵容进攻）。
{
  const client = fixture({ passData: [] });
  const player = playerFor(client);
  const editor = await readLineupEditor(client, config, player);
  const resolved = await resolveStageRecommendLineup(client, { config, player, editor });
  assert.equal(resolved.fallback, true);
  assert.equal(resolved.formation, null);
}

// 4. 解析与跳过：第一条可用直接命中；切换后跳过缺英雄记录落到第三条；耗尽后返回 false。
{
  const client = fixture();
  const player = playerFor(client);
  const editor = await readLineupEditor(client, config, player);
  const resolved = await resolveStageRecommendLineup(client, { config, player, editor });
  assert.equal(resolved.index, 0);
  assert.equal(resolved.total, 3);
  // 海兽保留角色当前阵容的。
  assert.equal(resolved.formation.petUid, '9');
  assert.equal(advanceStageRecommend(player), true);
  assert.match(stageRecommendLabel(player), /第 2\/3 条/);
  const next = await resolveStageRecommendLineup(client, { config, player, editor });
  assert.equal(next.index, 2, '缺英雄的第二条被跳过');
  assert.deepEqual(next.formation.heroPositions.map(slot => slot.heroId), ['h3', 'h4']);
  assert.equal(advanceStageRecommend(player), false, '没有下一条');
}

// 5. 全部记录匹配不上：返回 fallback，并给出各条原因。
{
  const client = fixture({ passData: ([
    { playerId: wireUid('811'), nickname: 'a', power: 1, replayId: wireUid('911'),
      hero: [{ heroId: 'h9', pos: { x: 1, y: 1 } }] },
    { playerId: wireUid('812'), nickname: 'b', power: 1, replayId: wireUid('912'),
      hero: [{ heroId: 'h8', pos: { x: 4, y: 4 } }] },
  ]) });
  const player = playerFor(client);
  const editor = await readLineupEditor(client, config, player);
  const resolved = await resolveStageRecommendLineup(client, { config, player, editor });
  assert.equal(resolved.fallback, true, '全部匹配不上时回退当前阵容');
  assert.match(resolved.reasons.join('；'), /尚未拥有英雄 h9/);
  assert.match(resolved.reasons.join('；'), /尚未拥有英雄 h8/);
}

// 6. 查看视图：三条记录带可用标记/原因/原始站位，不影响轮换状态。
{
  const client = fixture();
  const player = playerFor(client);
  const editor = await readLineupEditor(client, config, player);
  const view = await buildStageRecommendView(client, config, player, editor);
  assert.equal(view.total, 3);
  assert.deepEqual(view.records.map(record => record.usable), [true, false, true]);
  assert.match(view.records[1].reason, /尚未拥有英雄 h9/);
  assert.equal(view.records[0].power, 120);
  assert.deepEqual(view.records[1].slots.map(slot => slot.heroId), ['h9'], '原始站位始终回传供弹窗展示');
  assert.equal(view.records[0].formation.presetId, 7);
}

// 7. 执行器：按记录切换阵容，海兽保留，战斗后恢复原阵容。
{
  const client = fixture();
  const player = playerFor(client);
  const executor = createLineupExecutor(client, {
    accountId: 'acc-recommend', getPlayer: () => player,
    getConfig: () => config, getSettings: () => settings(),
  });
  const outcome = await executor(async () => 'battle-ok', { mode: 'mainline' });
  assert.equal(outcome, 'battle-ok');
  assert.equal(client.writes.length, 2, '写入目标阵容后恢复原阵容');
  assert.equal(client.writes[0].presetId, 7);
  assert.deepEqual(client.writes[0].heroPositions.map(slot => [slot.heroId, slot.pos.x, slot.pos.y]),
    [['h0', 5, 5], ['h1', 5, 1], ['h2', 4, 6]]);
  assert.equal(String(client.writes[0].petUid?.low ?? client.writes[0].petUid), '9');
  assert.equal(client.writes[1].heroPositions[0].heroId, 'h5', '恢复角色原阵容');
}

// 8. 挂机轮换：失败预算=2 时最多 3 条记录共 4 场（第二条缺英雄被跳过），随后停止主线挑战。
{
  const client = fixture();
  const player = playerFor(client);
  const entries = [];
  const state = createChallengeRun();
  for (let round = 1; round <= 6; round++) {
    await runChallengeRound(client, config, {
      player, getSettings: () => settings(2), state, mode: 'progression',
      executeBattle: createLineupExecutor(client, {
        accountId: 'acc-rotate', getPlayer: () => player,
        getConfig: () => config, getSettings: () => settings(2),
      }),
      report: entry => entries.push(entry),
      wait: async () => {},
      enabled: () => true,
    });
    if (state.mainline.halted) break;
  }
  assert.equal(state.mainline.halted, true, '三条记录耗尽后停止');
  const stageReports = entries.filter(entry => entry.key === 'stageAuto');
  assert.ok(stageReports.some(entry => /切换下一条极限闯关记录/.test(entry.reason)), '失败预算耗尽切换记录：' + JSON.stringify(stageReports.map(e => e.reason)));
  assert.ok(stageReports.at(-1).reason.includes('极限闯关记录已全部尝试'), '停止原因说明记录已全部尝试');
  // 第一、二场用记录0（阵型7），第三、四场跳过缺英雄记录用记录2（阵型1）。
  assert.equal(client.writes.length, 8, '每场写入目标阵容并恢复原阵容');
  assert.equal(client.writes[0].presetId, 7);
  assert.equal(client.writes[4].presetId, 1);
  assert.deepEqual(client.writes[4].heroPositions.map(slot => slot.heroId), ['h3', 'h4']);
}

// 9. 挂机全部匹配不上：不切阵，用游戏当前阵容进攻（每轮一场，按标准失败预算停止）。
{
  const client = fixture({ passData: ([
    { playerId: wireUid('821'), nickname: 'a', power: 1, replayId: wireUid('921'),
      hero: [{ heroId: 'h9', pos: { x: 1, y: 1 } }] },
  ]) });
  const player = playerFor(client);
  const entries = [];
  const state = createChallengeRun();
  for (let round = 1; round <= 6; round++) {
    await runChallengeRound(client, config, {
      player, getSettings: () => settings(3), state, mode: 'progression',
      executeBattle: createLineupExecutor(client, {
        accountId: 'acc-fallback', getPlayer: () => player,
        getConfig: () => config, getSettings: () => settings(3),
      }),
      report: entry => entries.push(entry),
      wait: async () => {},
      enabled: () => true,
    });
    if (state.mainline.halted) break;
  }
  assert.equal(state.mainline.halted, true, '连败达到失败停止次数后照常停止');
  const battles = client.names.filter(name => name === 'ChallengeStageRequest').length;
  assert.equal(battles, 3, '失败预算 3 次内用当前阵容进攻了 3 场');
  assert.equal(client.writes.length, 0, '回退当前阵容，不写入任何阵容');
  assert.equal(state.mainline.failures, 3);
}

// 10. 真实数据回放（data/stage-recommend-debug.json 时期形态）：自由站位 5 英雄
// 不完全落在已解锁阵型内 → 跳过；站位完全匹配的记录 → 严格按原位套用。
{
  const bigConfig = { tables: {
    ...config.tables,
    FormationHeroNumCfg: { data: [{ heroNum: 5, mainlineStage: 0 }] },
    FormationTypeUnlockCfg: { data: [...config.tables.FormationTypeUnlockCfg.data, { id: 9, name: '极限阵' }] },
    FormationTypePositionCfg: { data: [...config.tables.FormationTypePositionCfg.data,
      ...slots(9, [[1, 1], [1, 3], [1, 5], [4, 2], [4, 4]])] },
  } };
  const client = fixture({
    presets: [1, 7, 9],
    passData: ([
      { playerId: wireUid('831'), nickname: '自由站位', power: 4432887, replayId: wireUid('931'),
        hero: [
          { heroId: 'h0', pos: { x: 1, y: 3 } },
          { heroId: 'h1', pos: { x: 4, y: 2 } },
          { heroId: 'h2', pos: { x: 1, y: 5 } },
          { heroId: 'h3', pos: { x: 5, y: 3 } },
          { heroId: 'h4', pos: { x: 1, y: 1 } },
        ] },
      { playerId: wireUid('832'), nickname: '完全匹配', power: 5000000, replayId: wireUid('932'),
        hero: [
          { heroId: 'h0', pos: { x: 4, y: 2 } },
          { heroId: 'h1', pos: { x: 1, y: 1 } },
          { heroId: 'h2', pos: { x: 1, y: 3 } },
          { heroId: 'h3', pos: { x: 4, y: 4 } },
          { heroId: 'h4', pos: { x: 1, y: 5 } },
        ] },
    ]) });
  const player = playerFor(client);
  const editor = await readLineupEditor(client, bigConfig, player);
  const view = await buildStageRecommendView(client, bigConfig, player, editor);
  assert.equal(view.records[0].usable, false, '自由站位不完全落在已解锁阵型 → 不可套用');
  assert.match(view.records[0].reason, /站位无法匹配任何已解锁阵型/);
  assert.deepEqual(view.records[0].slots.map(slot => [slot.heroId, slot.pos.x, slot.pos.y]),
    [['h0', 1, 3], ['h1', 4, 2], ['h2', 1, 5], ['h3', 5, 3], ['h4', 1, 1]], '原始站位照常回传供弹窗展示');
  assert.equal(view.records[1].usable, true, '站位完全匹配的记录可套用');
  const resolved = await resolveStageRecommendLineup(client, { config: bigConfig, player, editor });
  assert.equal(resolved.index, 1, '第一条匹配不上被跳过');
  assert.equal(resolved.formation.presetId, 9, '严格按记录站位套用阵型 9');
  assert.deepEqual(resolved.formation.heroPositions.map(slot => [slot.heroId, slot.pos.x, slot.pos.y]),
    [['h0', 4, 2], ['h1', 1, 1], ['h2', 1, 3], ['h3', 4, 4], ['h4', 1, 5]], '站位与记录完全一致');
}

console.log('stage-recommend ok: 记录读取/严格匹配/跳过/轮换/回退当前阵容/海兽保留 全部通过');
