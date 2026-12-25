// 远征扫荡兜底、最终通关奖励自动领取、设置迁移与运行概览状态文本的离线回归。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-expedition-'));
process.env.CW_DATA_DIR = dir;
process.env.CW_CONFIG_PACK = path.join(dir, 'config.json');
fs.writeFileSync(process.env.CW_CONFIG_PACK, '[]');

const realNow = Date.now;
const base = 2_000_000_000;
let nowMs = base * 1000;
Date.now = () => nowMs;

const { describeExpedition, expeditionRaidName, runExpeditionAutomation } = await import('../src/expedition-sweep.mjs');
const {
  defaultSettings, validateSettings, migrateSettingsVersion, importAutomationSettings, exportAutomationSettings,
  loadRecoverableAutomationSettings, createUsageLedger, SETTINGS_SCHEMA_VERSION, SETTINGS_FORMAT, SettingsError,
} = await import('../src/automation-settings.mjs');

try {
  const stagesOf = { 1001: [100101, 100102, 100103], 2001: [200101, 200102, 200103] };
  const config = { tables: {
    ExpeditionRaidCfg: { data: [1001, 2001].map((raidId, i) => ({ raidId, dungeonName: '远征·副本{0}', dungeonParam: String(i + 1) })) },
    ExpeditionStageCfg: { data: Object.entries(stagesOf).flatMap(([raidId, stages]) => stages.map(stageId => ({ raidId: Number(raidId), stageId }))) },
  } };
  const player = { worldId: 77, playerId: 88 };
  const ledgerFile = path.join(dir, 'usage.json');
  const newLedger = () => createUsageLedger('expedition-' + Math.random().toString(36).slice(2), { file: ledgerFile, now: () => nowMs });
  const settingsOf = ({ sweep = true, finalReward = false, lead = 30 } = {}) => {
    const settings = defaultSettings();
    settings.schedule.expeditionSweep = sweep;
    settings.schedule.expeditionFinalReward = finalReward;
    settings.expedition.sweepLeadMinutes = lead;
    return settings;
  };

  function info(overrides = {}) {
    return {
      raidId: 2001, stageFormId: 0, endTime: base + 3600, passedStage: 0, hero: [], buff: [],
      gotFinal: false, isFirst: false, formation: null, stageBuff: [], stagePower: 0, passedRaid: [1001, 2001], ...overrides,
    };
  }

  function makeClient(initial, handlers = {}) {
    const state = { info: structuredClone(initial), calls: [] };
    const client = {
      serverClockOffsetMs: 0, connected: true, state,
      async request(name, body, response) {
        state.calls.push({ name, body, response });
        if (name === 'ExpeditionInfoRequest') return structuredClone(state.info);
        if (name === 'ExpeditionSweepRequest') {
          if (handlers.sweep) return handlers.sweep(body, state, client);
          state.info.passedStage = stagesOf[body.raidId][1];
          return { endTime: state.info.endTime, passedStage: state.info.passedStage, reward: { asset: [{ id: '远征币', num: 100 }] } };
        }
        if (name === 'ExpeditionGotFinalRewardRequest') {
          if (handlers.final) return handlers.final(body, state, client);
          state.info.gotFinal = true;
          return { reward: { asset: [{ id: '远征币', num: 30000 }] } };
        }
        throw Error('unexpected request ' + name);
      },
    };
    return client;
  }

  async function run(client, settings, ledger = newLedger(), extra = {}) {
    const entries = [];
    const result = await runExpeditionAutomation(client, {}, config, player, {
      getSettings: () => settings, ledger, enabled: () => true, onEntry: entry => entries.push(entry), ...extra,
    });
    return { result, entries, ledger };
  }
  const names = client => client.state.calls.map(call => call.name);
  const sweepCalls = client => client.state.calls.filter(call => call.name === 'ExpeditionSweepRequest');
  const finalCalls = client => client.state.calls.filter(call => call.name === 'ExpeditionGotFinalRewardRequest');
  const assertOnlyExpedition = client => {
    for (const call of client.state.calls) {
      assert(['ExpeditionInfoRequest', 'ExpeditionSweepRequest', 'ExpeditionGotFinalRewardRequest'].includes(call.name), '不应发送 ' + call.name);
    }
    assert(!names(client).some(name => /ChooseRaid|Challenge|ChooseBuff|SaveFormation/.test(name)), '不得自动选人、选增益或挑战');
  };
  const beijing = seconds => new Date(seconds * 1000).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });

  // 状态归一化（含总览/日志缺失默认字段的宽松读取）
  {
    const notStarted = describeExpedition(info(), config, base);
    assert.equal(notStarted.ok, true);
    assert.equal(notStarted.status, 'notStarted');
    assert.equal(notStarted.raidName, '远征·副本2');
    assert.equal(notStarted.sweepTargetRaidId, 2001);
    assert.equal(notStarted.sweepTargetName, '远征·副本2');
    assert.equal(notStarted.finalRewardClaimable, false);
    const active = describeExpedition(info({ passedStage: 200101, hero: [{ heroId: 'h1', hp: 10 }] }), config, base);
    assert.equal(active.status, 'active');
    assert.equal(active.stageOrder, 1);
    assert.equal(active.stageCount, 3);
    assert.equal(active.started, true);
    const claimable = describeExpedition(info({ passedStage: 200103, hero: [{ heroId: 'h1', hp: 10 }] }), config, base);
    assert.equal(claimable.status, 'claimable');
    assert.equal(claimable.finalRewardClaimable, true);
    assert.equal(claimable.allStagesPassed, true);
    const claimed = describeExpedition(info({ passedStage: 200103, gotFinal: true }), config, base);
    assert.equal(claimed.status, 'claimed');
    assert.equal(claimed.finalRewardClaimable, false);
    const staleClaimable = describeExpedition(info({ passedStage: 200103 }), config, base + 7200);
    assert.equal(staleClaimable.expired, false);
    assert.equal(staleClaimable.finalRewardClaimable, true);
    const stale = describeExpedition(info({ passedStage: 200102, gotFinal: true }), config, base + 7200);
    assert.equal(stale.expired, true);
    assert.equal(stale.status, 'ended');
    const sparse = describeExpedition({ raidId: 0 }, config, base);
    assert.equal(sparse.ok, true);
    assert.equal(sparse.status, 'notStarted');
    assert.equal(sparse.raidName, '未选择');
    const sparseStarted = describeExpedition({ raidId: 2001, passedStage: 200102, endTime: base + 100, hero: [{ heroId: 'h' }] }, config, base);
    assert.equal(sparseStarted.ok, true);
    assert.equal(sparseStarted.status, 'active');
    assert.deepEqual(sparseStarted.passedRaid, []);
    assert.equal(expeditionRaidName(config, 1001), '远征·副本1');
  }

  // 窗口前：不发送，状态文本包含本期结束时间（北京时间）与剩余时间
  {
    const client = makeClient(info());
    const { result, entries } = await run(client, settingsOf());
    assert.equal(sweepCalls(client).length, 0);
    assert.equal(result.nextCheckAt, base + 1800);
    assert.deepEqual(entries, []);
    const text = result.observations.expeditionSweep.text;
    assert.match(text, /尚未到结束前 30 分钟/);
    assert(text.includes('本期结束：' + beijing(base + 3600)), '状态文本必须显示本期结束时间：' + text);
    assert.match(text, /剩余 1小时0分钟/);
    assert.equal(result.observations.expeditionFinalReward.text, '未开启');
  }

  // 窗口内：未开始、有已通关期次 → 扫荡最高期次一次，回读确认后重跑不重复
  {
    nowMs = (base + 2400) * 1000;
    const client = makeClient(info());
    const ledger = newLedger();
    const { result, entries } = await run(client, settingsOf(), ledger);
    assert.equal(sweepCalls(client).length, 1);
    assert.deepEqual(sweepCalls(client)[0].body, { raidId: 2001 });
    assert.equal(result.state.passedStage, 200102);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].taskKey, 'expeditionSweep');
    assert.equal(entries[0].ok, true);
    assert.match(entries[0].note, /本期结束：/);
    assert.match(entries[0].note, /已扫荡远征·副本2，已通过第 2\/3 关/);
    assert.equal(entries[0].reward.asset.length, 1);
    const key = `expeditionSweep:77:88:2001:${base + 3600}`;
    assert.equal(ledger.keyRecords()[key].confirmed, true);
    assert.equal(result.observations.expeditionSweep.state, 'ok');
    assert.match(result.observations.expeditionSweep.text, /已扫荡远征·副本2/);
    assert(result.observations.expeditionSweep.text.includes(beijing(base + 3600)), '扫荡后状态文本仍含结束时间');
    assert.equal(result.nextCheckAt, base + 3605);
    assertOnlyExpedition(client);

    const again = await run(client, settingsOf(), ledger);
    assert.equal(sweepCalls(client).length, 1, '已确认的期次不能再次扫荡');
    assert.equal(again.entries.length, 0);
    assert.match(again.result.observations.expeditionSweep.text, /本期远征已开始|已确认/);
  }

  // 已开始 / 已结束 / 无可扫荡期次：都不发送
  for (const [label, override, pattern] of [
    ['已开始（已选英雄）', { hero: [{ heroId: 'h1', hp: 5 }] }, /已开始/],
    ['已开始（有进度）', { passedStage: 200101 }, /已开始/],
    ['已手动领取最终奖励', { passedStage: 200103, gotFinal: true }, /最终奖励已领取/],
    ['没有已通关期次', { passedRaid: [] }, /没有已通关/],
    ['没有结束时间', { endTime: 0 }, /结束时间未同步/],
  ]) {
    nowMs = (base + 2400) * 1000;
    const client = makeClient(info({ endTime: base + 3600, ...override }));
    const { result, entries } = await run(client, settingsOf());
    assert.equal(sweepCalls(client).length, 0, label + ' 不应扫荡');
    assert.deepEqual(entries, [], label + ' 不产生写记录');
    assert.match(result.observations.expeditionSweep.text, pattern, label + ' 状态原因');
    if (override.endTime !== 0) assert(result.observations.expeditionSweep.text.includes('本期结束：'), label + ' 状态文本必须包含本期结束时间');
  }

  // 扫荡回包成功但回读未同步 → pending；之后回读达到期望才确认，且绝不重发
  {
    nowMs = (base + 2400) * 1000;
    const client = makeClient(info(), {
      sweep(body, state) { return { endTime: state.info.endTime, passedStage: 200102, reward: { asset: [] } }; },
    });
    const ledger = newLedger();
    const key = `expeditionSweep:77:88:2001:${base + 3600}`;
    const first = await run(client, settingsOf(), ledger);
    assert.equal(first.entries.length, 1);
    assert.equal(first.entries[0].pending, true);
    assert.equal(first.entries[0].taskKey, 'expeditionSweep');
    assert.equal(ledger.keyRecords()[key].confirmed, false);
    assert.equal(first.result.observations.expeditionSweep.state, 'pending');
    client.state.info.passedStage = 200102;
    const second = await run(client, settingsOf(), ledger);
    assert.equal(sweepCalls(client).length, 1, '待确认记录不能重发');
    assert.equal(ledger.keyRecords()[key].confirmed, true, '回读到进度才确认');
    assert.match(second.result.observations.expeditionSweep.text, /本期远征已开始/);
  }

  // 请求超时（服务端已执行但回包丢失）→ pending；后续回读看到进度即确认
  {
    nowMs = (base + 2400) * 1000;
    let fail = true;
    const client = makeClient(info(), {
      sweep(body, state) {
        state.info.passedStage = 200102;
        if (fail) throw Error('请求超时');
        return { endTime: state.info.endTime, passedStage: 200102, reward: { asset: [] } };
      },
    });
    const ledger = newLedger();
    const key = `expeditionSweep:77:88:2001:${base + 3600}`;
    const first = await run(client, settingsOf(), ledger);
    assert.equal(first.entries[0].pending, true);
    assert.equal(ledger.keyRecords()[key].confirmed, false);
    fail = false;
    await run(client, settingsOf(), ledger);
    assert.equal(sweepCalls(client).length, 1);
    assert.equal(ledger.keyRecords()[key].confirmed, true);
  }

  // 明确拒绝：本期不再重试、不留待确认占用；下一期可重新尝试
  {
    nowMs = (base + 2400) * 1000;
    let reject = true;
    const client = makeClient(info(), {
      sweep(body, state) {
        if (reject) {
          const error = Error('本期已扫荡');
          error.prompt = true;
          error.request = 'ExpeditionSweepRequest';
          throw error;
        }
        state.info.passedStage = 200102;
        return { endTime: state.info.endTime, passedStage: 200102, reward: { asset: [] } };
      },
    });
    const ledger = newLedger();
    const key = `expeditionSweep:77:88:2001:${base + 3600}`;
    const first = await run(client, settingsOf(), ledger);
    assert.equal(first.entries[0].skipped, true);
    assert.equal(sweepCalls(client).length, 1);
    assert.equal(ledger.keyRecords()[key].confirmed, false);
    assert.equal(ledger.keyRecords()[key].expired, true);
    assert.equal(ledger.snapshot().uncertain, 0, '明确拒绝不应留下待确认占用');
    await run(client, settingsOf(), ledger);
    assert.equal(sweepCalls(client).length, 1, '同一期明确拒绝后不再重试');
    reject = false;
    client.state.info.endTime = base + 7200;
    nowMs = (base + 5700) * 1000;
    const next = await run(client, settingsOf(), ledger);
    assert.equal(sweepCalls(client).length, 2, '新一期可重新尝试');
    assert.equal(next.entries[0].ok, true);
  }

  // 最终通关奖励：全部通关且未领取就领取；不需要处于结束前窗口；确认后不重复
  {
    nowMs = (base + 100) * 1000;
    const client = makeClient(info({ endTime: base + 86400, passedStage: 200103, hero: [{ heroId: 'h1', hp: 10 }] }));
    const ledger = newLedger();
    const settings = settingsOf({ sweep: false, finalReward: true });
    const first = await run(client, settings, ledger);
    assert.equal(sweepCalls(client).length, 0);
    assert.equal(finalCalls(client).length, 1);
    assert.deepEqual(finalCalls(client)[0].body, { raidId: 2001 });
    assert.deepEqual(finalCalls(client)[0].response, ['GotRewardResponse', 'OkResponse']);
    assert.equal(first.result.state.gotFinal, true);
    assert.equal(first.entries.length, 1);
    assert.equal(first.entries[0].taskKey, 'expeditionFinalReward');
    assert.equal(first.entries[0].ok, true);
    assert.equal(first.result.observations.expeditionSweep.text, '未开启');
    assert.match(first.result.observations.expeditionFinalReward.text, /已领取远征通关奖励/);
    assert(first.result.observations.expeditionFinalReward.text.includes('本期结束：' + beijing(base + 86400)), '通关奖励状态文本含结束时间');
    assert.equal(first.result.nextCheckAt, base + 86405);
    const key = `expeditionFinal:77:88:2001:${base + 86400}`;
    assert.equal(ledger.keyRecords()[key].confirmed, true);
    assertOnlyExpedition(client);
    const again = await run(client, settings, ledger);
    assert.equal(finalCalls(client).length, 1, '已领取后不能重复提交');
    assert.equal(again.entries.length, 0);
    assert.match(again.result.observations.expeditionFinalReward.text, /已领取/);
  }

  // 最终通关奖励：未通关、已领取、已过期都不领取
  for (const [label, override] of [
    ['未通关', { passedStage: 200102 }],
    ['已领取', { passedStage: 200103, gotFinal: true }],
    ['已过期', { passedStage: 200101 }],
  ]) {
    nowMs = (base + 7200) * 1000;
    const client = makeClient(info({ endTime: base + 3600, ...override }));
    const { result, entries } = await run(client, settingsOf({ sweep: false, finalReward: true }));
    assert.equal(finalCalls(client).length, 0, label + ' 不应领取');
    assert.deepEqual(entries, [], label + ' 不产生写记录');
    assert(result.observations.expeditionFinalReward.text.includes('本期结束：'), label + ' 状态文本应包含本期结束时间');
  }

  // 最终通关奖励请求超时但服务端已领取：保留记录，回读确认后不重发
  {
    nowMs = (base + 100) * 1000;
    let fail = true;
    const client = makeClient(info({ passedStage: 200103, hero: [{ heroId: 'h1', hp: 10 }] }), {
      final(body, state) {
        state.info.gotFinal = true;
        if (fail) throw Error('领取回包超时');
        return { reward: { asset: [] } };
      },
    });
    const ledger = newLedger();
    const key = `expeditionFinal:77:88:2001:${base + 3600}`;
    const first = await run(client, settingsOf({ sweep: false, finalReward: true }), ledger);
    assert.equal(first.entries[0].pending, true);
    assert.equal(ledger.keyRecords()[key].confirmed, false);
    fail = false;
    const second = await run(client, settingsOf({ sweep: false, finalReward: true }), ledger);
    assert.equal(finalCalls(client).length, 1, '未知结果不能重发通关奖励领取');
    assert.equal(ledger.keyRecords()[key].confirmed, true);
    assert.match(second.result.observations.expeditionFinalReward.text, /已领取/);
  }

  // 扫荡推进到最后一关后，同一次检查继续领取最终奖励
  {
    nowMs = (base + 2400) * 1000;
    const client = makeClient(info(), {
      sweep(body, state) {
        state.info.passedStage = 200103;
        return { endTime: state.info.endTime, passedStage: 200103, reward: { asset: [{ id: '远征币', num: 100 }] } };
      },
      final(body, state) {
        state.info.gotFinal = true;
        return { reward: { asset: [{ id: '远征币', num: 30000 }] } };
      },
    });
    const ledger = newLedger();
    const { result, entries } = await run(client, settingsOf({ sweep: true, finalReward: true }), ledger);
    assert.equal(sweepCalls(client).length, 1);
    assert.equal(finalCalls(client).length, 1);
    assert.equal(result.state.gotFinal, true);
    assert.equal(entries.filter(entry => entry.ok).length, 2);
    assert.equal(ledger.keyRecords()[`expeditionSweep:77:88:2001:${base + 3600}`].confirmed, true);
    assert.equal(ledger.keyRecords()[`expeditionFinal:77:88:2001:${base + 3600}`].confirmed, true);
    assertOnlyExpedition(client);
  }

  // 开关关闭 / 身份未知：不发送且状态明确
  {
    nowMs = (base + 2400) * 1000;
    const client = makeClient(info());
    const off = await run(client, settingsOf({ sweep: false, finalReward: false }));
    assert.equal(client.state.calls.length, 0);
    assert.equal(off.result.nextCheckAt, null);
    const unknown = await runExpeditionAutomation(client, {}, config, {}, {
      getSettings: () => settingsOf({ sweep: false, finalReward: true }), ledger: newLedger(), enabled: () => true,
    });
    assert.equal(client.state.calls.length, 0);
    assert.match(unknown.observations.expeditionFinalReward.text, /身份未确认/);
  }

  // 设置默认值、校验、导入导出与版本迁移
  {
    const defaults = defaultSettings();
    assert.deepEqual(defaults.expedition, { sweepLeadMinutes: 30 });
    assert.equal(defaults.schedule.expeditionSweep, false);
    assert.equal(defaults.schedule.expeditionFinalReward, false);
    assert.equal(SETTINGS_SCHEMA_VERSION, 83);

    const old = defaultSettings();
    delete old.expedition;
    delete old.schedule.expeditionSweep;
    delete old.schedule.expeditionFinalReward;
    const filled = validateSettings(old);
    assert.deepEqual(filled.expedition, defaults.expedition, '旧存档/旧页面缺少设置组时补默认 30 分钟');
    assert.equal(filled.schedule.expeditionSweep, false, '旧存档缺少任务键时默认关闭');
    assert.equal(filled.schedule.expeditionFinalReward, false);
    const migrated = migrateSettingsVersion(old, 81);
    assert.deepEqual(migrated.expedition, defaults.expedition, '版本 81 迁移补新设置组');
    const migratedAndValidated = validateSettings(migrated);
    assert.equal(migratedAndValidated.schedule.expeditionSweep, false);

    const explicit = defaultSettings();
    explicit.schedule.expeditionSweep = true;
    explicit.schedule.expeditionFinalReward = true;
    explicit.expedition.sweepLeadMinutes = 45;
    const validated = validateSettings(explicit);
    assert.equal(validated.schedule.expeditionSweep, true, '显式配置必须保留');
    assert.equal(validated.schedule.expeditionFinalReward, true);
    assert.equal(validated.expedition.sweepLeadMinutes, 45);
    const exported = exportAutomationSettings(explicit);
    assert.equal(exported.version, 83);
    assert.equal(importAutomationSettings({ ...exported, version: 81 }).expedition.sweepLeadMinutes, 45);

    for (const [bad, pattern] of [[0, /1–1440/], [1441, /1–1440/], [30.5, /1–1440/], ['30', /1–1440/]]) {
      const invalid = defaultSettings();
      invalid.expedition.sweepLeadMinutes = bad;
      assert.throws(() => validateSettings(invalid), error => error instanceof SettingsError && pattern.test(error.message), '非法提前时间应被拒绝');
    }
    const badType = defaultSettings(); badType.schedule.expeditionSweep = 'yes';
    assert.throws(() => validateSettings(badType), SettingsError);
    const legacyImport = { format: SETTINGS_FORMAT, version: 81, settings: (() => {
      const s = defaultSettings(); delete s.expedition; delete s.schedule.expeditionSweep; delete s.schedule.expeditionFinalReward; return s;
    })() };
    const imported = importAutomationSettings(legacyImport);
    assert.deepEqual(imported.expedition, defaults.expedition);
    assert.equal(imported.schedule.expeditionSweep, false);
    assert.equal(imported.schedule.expeditionFinalReward, false);

    // 早期版本 82 把两个远征开关保存在 expedition 下；升级与旧页面提交都必须迁移，
    // 不能因未知字段判定损坏而把整份配置恢复为默认设置。
    const early82 = defaultSettings();
    delete early82.schedule.expeditionSweep;
    delete early82.schedule.expeditionFinalReward;
    early82.expedition = { sweepFallback: true, sweepLeadMinutes: 45, finalReward: false };
    const migrated82 = migrateSettingsVersion(early82, 82);
    assert.deepEqual(migrated82.expedition, { sweepLeadMinutes: 45 });
    assert.equal(migrated82.schedule.expeditionSweep, true, '早期版本 82 的扫荡开关必须保留');
    assert.equal(migrated82.schedule.expeditionFinalReward, false, '早期版本 82 的奖励开关必须保留');
    const imported82 = importAutomationSettings({ format: SETTINGS_FORMAT, version: 82, settings: early82 });
    assert.equal(imported82.schedule.expeditionSweep, true);
    assert.equal(imported82.schedule.expeditionFinalReward, false);
    assert.equal(imported82.expedition.sweepLeadMinutes, 45);
    assert.equal(imported82.expedition.sweepFallback, undefined);
    assert.equal(imported82.expedition.finalReward, undefined);
    const fromOpenPage = validateSettings(early82);
    assert.equal(fromOpenPage.schedule.expeditionSweep, true, '旧页面继续提交旧字段时也要迁移');
    assert.equal(fromOpenPage.expedition.finalReward, undefined);
    const early82File = path.join(dir, 'early82-settings.json');
    fs.writeFileSync(early82File, JSON.stringify({ version: 82, accounts: {
      early82: { revision: 7, savedAt: '2026-12-25T06:00:00.000Z', settingsVersion: 82, settings: early82 },
    } }));
    const loaded82 = loadRecoverableAutomationSettings('early82', { file: early82File, expected: true });
    assert.equal(loaded82.recovery, undefined, '早期版本 82 存档不能被判定为损坏');
    assert.equal(loaded82.settings.schedule.expeditionSweep, true);
    assert.equal(loaded82.settings.schedule.expeditionFinalReward, false);
    assert.equal(loaded82.revision, 7);
  }

  // 挂机主循环接线：按 schedule 任务开关执行，结果通过 onStep 上报，并记录可显示的运行概览状态
  {
    nowMs = (base + 2400) * 1000;
    const { runLoop } = await import('../src/loop.mjs');
    const { rewardSchedule } = await import('../src/reward-schedule.mjs');
    const loopEnd = base + 3600;
    const loopInfo = info({ endTime: loopEnd });
    const client = {
      connected: true, serverClockOffsetMs: 0,
      async request(name) {
        if (name === 'ExpeditionInfoRequest') return structuredClone(loopInfo);
        if (name === 'ExpeditionSweepRequest') {
          loopInfo.passedStage = 200102;
          return { endTime: loopEnd, passedStage: 200102, reward: { asset: [{ id: '远征币', num: 100 }] } };
        }
        throw Error('unexpected request ' + name);
      },
    };
    const loopSettings = settingsOf({ sweep: true, finalReward: false });
    const loopLedger = createUsageLedger('expedition-loop', { file: path.join(dir, 'loop-usage.json'), now: () => nowMs });
    const entries = [];
    await runLoop(client, {}, {
      config, player: { worldId: 77, playerId: 88, level: 100 }, allowMutate: true, rounds: 1, everyMs: 1000,
      isEnabled: key => loopSettings.schedule?.[key] === true,
      getSettings: () => loopSettings, usageLedger: loopLedger, onStep: entry => entries.push(entry),
    });
    const report = entries.filter(entry => entry.taskKey === 'expeditionSweep');
    assert.equal(report.length, 1, '挂机主循环应上报一次扫荡结果');
    assert.equal(report[0].ok, true);
    assert.match(report[0].note, /本期结束：/);
    assert.equal(loopLedger.keyRecords()[`expeditionSweep:77:88:2001:${loopEnd}`].confirmed, true);
    const schedule = rewardSchedule(client);
    assert(schedule.status('expeditionSweep')?.text.includes('本期结束：'), '运行概览应能读到含结束时间的远征状态');
    assert.equal(schedule.nextCheck('expeditionSweep'), loopEnd + 5, '下次检查时间应写入运行调度');
  }

  console.log('selftest-expedition-sweep: ok');
} finally {
  Date.now = realNow;
  fs.rmSync(dir, { recursive: true, force: true });
}
