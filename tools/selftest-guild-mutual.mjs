import os from 'node:os';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { beijingDay, createUsageLedger, defaultSettings, saveAutomationSettings } from '../src/automation-settings.mjs';
import { readMutualAid, mutualOptions, runGuildMutual, createGuildMutualTask, loadMutualPreset, saveMutualPreset } from '../src/guild-mutual.mjs';
import { guildMutualFixture } from './fixtures/guild-mutual.mjs';

const base = path.join(os.tmpdir(), 'cw-guild-mutual-tests');
fs.mkdirSync(base, { recursive: true });
const dir = fs.mkdtempSync(path.join(base, 'run-'));
process.env.CW_DATA_DIR = dir;
let serial = 0;
const results = [];
const ledger = () => createUsageLedger('qa', { file: path.join(dir, 'ledger-' + serial++ + '.json') });
const context = (f, l) => ({ ...f, ledger: l, enabled: () => f.client.connected, schedule: work => work() });
const run = (f, l, options, extra = {}) => runGuildMutual({ ...context(f, l), idleTimeoutMs: 120 }, options, extra);
const count = (f, name) => f.state.reads.filter(row => row === name).length;
const writes = (f, name) => f.state.writes.filter(row => row.name === name);
const check = async (name, work) => {
  try { await work(); results.push({ name, passed: true }); console.log('通过：' + name); }
  catch (e) { results.push({ name, passed: false, error: e.stack }); console.error('失败：' + name + '\n' + e.stack); }
};

try {
  await check('范围与0–20边界，检查间隔和抖动字段已移除并兼容旧预设忽略', () => {
    const options = mutualOptions();
    assert.equal(options.target, 20);
    assert.equal(options.askOutstanding, 0);
    assert(!Object.hasOwn(options, 'checkEverySeconds'));
    assert(!Object.hasOwn(options, 'jitterSeconds'));
    for (const v of [-1, 21, 1.5, '20']) assert.throws(() => mutualOptions({ target: v }));
    assert.throws(() => mutualOptions({ mode: 'selected' }));
    assert.throws(() => mutualOptions({ askEnabled: true }));
    for (const v of [-1, 21, 1.5, '1']) assert.throws(() => mutualOptions({ askOutstanding: v }));
    const migrated = mutualOptions({ target: 3, checkEverySeconds: 0, jitterSeconds: -1 });
    assert.equal(migrated.target, 3);
    assert(!Object.hasOwn(migrated, 'checkEverySeconds'));
  });

  await check('互助预设按账号保存，旧字段不落盘，未填完的选择不丢失且不能直接启动', () => {
    const preset = { target: 7, mode: 'selected', memberIds: [], askEnabled: true, askTarget: 9, askItemId: '', askOutstanding: 0 };
    assert.deepEqual(saveMutualPreset('preset-a', { ...preset, checkEverySeconds: 1, jitterSeconds: 2 }), preset);
    assert.deepEqual(loadMutualPreset('preset-a'), preset);
    assert.equal(loadMutualPreset('preset-b').target, 20);
    assert.throws(() => mutualOptions(loadMutualPreset('preset-a')));
    assert.equal(createGuildMutualTask().view().running, false);
    const selected = { ...preset, memberIds: ['9007199254740995'], askItemId: '橡胶圈', mode: 'all' };
    saveMutualPreset('preset-a', selected);
    assert.deepEqual(loadMutualPreset('preset-a').memberIds, selected.memberIds);
    assert.deepEqual(Object.keys(loadMutualPreset('preset-a')).sort(), ['askEnabled', 'askItemId', 'askOutstanding', 'askTarget', 'memberIds', 'mode', 'target']);
  });

  await check('前端预设保存串行处理后续编辑，切号与旧响应不会覆盖草稿', async () => {
    const source = fs.readFileSync(new URL('../src/ui/progression.js', import.meta.url), 'utf8');
    const from = source.indexOf('function mutualPresetValues('), to = source.indexOf('function renderGuildMutual(', from);
    assert(from >= 0 && to > from);
    assert(!source.slice(from, to).includes('checkEverySeconds'));
    assert(!source.slice(from, to).includes('jitterSeconds'));
    const drafts = new Map(), calls = []; let release;
    const api = new Function('mutualDrafts', 'mutualWidgets', 'call', source.slice(from, to) + '; return {save:saveGuildMutualDraft};')(
      drafts, new Map(), async (route, request) => { calls.push({ route, payload: JSON.parse(request.body) }); if (calls.length === 1) await new Promise(resolve => { release = resolve; }); return { preset: calls.at(-1).payload }; });
    const a = { ...mutualOptions(), version: 1, savedVersion: 0, valid: true, saving: null };
    drafts.set('a', a); drafts.set('b', { ...mutualOptions(), target: 3, version: 1, savedVersion: 0, valid: true, saving: null });
    const first = api.save('a'); a.target = 8; a.version++; const again = api.save('a'); await api.save('b');
    assert.equal(calls.length, 2); release(); await Promise.all([first, again]);
    assert.deepEqual(calls.map(row => row.route), ['/api/guild/mutual/preset?account=a', '/api/guild/mutual/preset?account=b', '/api/guild/mutual/preset?account=a']);
    assert.equal(calls[2].payload.target, 8);
    assert(!Object.hasOwn(calls[2].payload, 'checkEverySeconds'));
    assert.equal(a.target, 8); assert.equal(a.savedVersion, 2); assert.equal(drafts.get('b').target, 3);
  });

  await check('启动只读一次完整基线和库存，推送驱动完成三次互赠', async () => {
    const f = guildMutualFixture(), l = ledger(); f.state.autoReturn = true;
    const result = await run(f, l, { target: 3, mode: 'selected', memberIds: [f.friend], askEnabled: true, askItemId: '橡胶圈', askTarget: 3, askOutstanding: 1 });
    assert.equal(result.sent, 3); assert.equal(result.received, 3); assert.equal(result.published, 3);
    assert.equal(f.state.stock.橡胶圈, 1); assert.equal(f.state.peak, 1); assert.equal(f.state.peakAsk, 1);
    assert.equal(count(f, 'GuildInfoRequest'), 1);
    assert.equal(count(f, 'GuildMemberRequest'), 1);
    assert.equal(count(f, 'GuildAidListRequest'), 1);
    assert.equal(count(f, 'CounterInfoRequest'), 1);
    assert.equal(count(f, 'AllItemRequest'), 1);
    assert.equal(count(f, 'MyGuildAidRequest'), 7, '基线一次，六个无成功响应的求助/领取各定向确认一次');
    const operations = f.state.writes.map(row => row.name);
    assert.equal(operations.filter(name => name === 'GuildAidAskRequest').length, 3);
    assert.equal(operations.filter(name => name === 'GuildAidHelpRequest').length, 3);
    assert.equal(operations.filter(name => name === 'GotMyGuildAidRequest').length, 3);
    assert.equal(l.snapshot().counters.guildAidGifts, 3);
    const before = f.state.writes.length;
    await run(f, l, { target: 3, mode: 'selected', memberIds: [f.friend], askEnabled: true, askItemId: '橡胶圈', askTarget: 3, askOutstanding: 1 });
    assert.equal(f.state.writes.length, before);
  });

  await check('互助账本追加日志可跨实例重放，完成时合并并清除日志', () => {
    const file = path.join(dir, 'journal-replay.json'), l = createUsageLedger('journal-replay', { file });
    l.beginJournal();
    const key = 'guildAidGift:2002001:9007199254740993:9007199254750000';
    const ticket = l.reserve({ guildAidGifts: 1 }, { guildAidGifts: 20 }, {}, { uniqueKey: key,
      details: { kind: 'guildAidGift', day: l.snapshot().day, worldId: '2002001', playerId: '9007199254740993', guildId: '9007199254741001', reqId: '9007199254750000' }, readyToSend: true });
    const reader = createUsageLedger('journal-replay', { file });
    assert.equal(reader.snapshot().counters.guildAidGifts, 1);
    assert.equal(reader.hasKey(key), true);
    assert.equal(reader.keyRecords()[key].confirmed, false);
    l.confirm(ticket, { acknowledged: true });
    assert.equal(createUsageLedger('journal-replay', { file }).keyRecords()[key].confirmed, true);
    const journalPath = () => fs.readdirSync(dir).find(name => name.startsWith('journal-replay.json.') && name.endsWith('.journal'));
    assert.equal(Boolean(journalPath()), true);
    l.flushJournal();
    assert.equal(journalPath(), undefined);
    const persisted = JSON.parse(fs.readFileSync(file, 'utf8')).accounts['journal-replay'];
    assert.equal(persisted.confirmed.guildAidGifts, 1);
    assert.equal(persisted.keys[key].confirmed, true);
    assert.equal(persisted.keys[key].details.acknowledged, true);
  });

  await check('游戏赠送上限记录按完整账号区服身份匹配，再次开启也不发送', async () => {
    const f = guildMutualFixture(), l = ledger();
    const key = `guildAidGiftLimit:${f.player.worldId}:${f.player.playerId}:${beijingDay()}`;
    const ticket = l.reserve({}, {}, {}, { uniqueKey: key, details: { kind: 'guildAidGiftLimit', worldId: f.player.worldId, playerId: f.player.playerId, day: beijingDay() } });
    l.confirm(ticket);
    const result = await run(f, l, { target: 2 });
    assert.match(result.reason, /游戏今日赠送已达上限/);
    assert.equal(f.state.writes.length, 0);
  });

  await check('两个账号同时追加互助账本互不截断，分别收尾后计数均保留', () => {
    const file = path.join(dir, 'two-account-journals.json');
    const a = createUsageLedger('account-a', { file }), b = createUsageLedger('account-b', { file });
    a.beginJournal(); b.beginJournal();
    const key = account => `guildAidGift:2002001:${account}:9007199254750000`;
    const first = a.reserve({ guildAidGifts: 1 }, { guildAidGifts: 20 }, {}, { uniqueKey: key('700001'), readyToSend: true });
    const second = b.reserve({ guildAidGifts: 1 }, { guildAidGifts: 20 }, {}, { uniqueKey: key('700002'), readyToSend: true });
    assert.equal(fs.readdirSync(dir).filter(name => name.startsWith('two-account-journals.json.') && name.endsWith('.journal')).length, 2);
    a.confirm(first); b.confirm(second);
    a.flushJournal();
    assert.equal(createUsageLedger('account-b', { file }).snapshot().counters.guildAidGifts, 1);
    b.flushJournal();
    const reader = createUsageLedger('account-a', { file });
    assert.equal(reader.snapshot().counters.guildAidGifts, 1);
    assert.equal(createUsageLedger('account-b', { file }).snapshot().counters.guildAidGifts, 1);
    assert.equal(fs.readdirSync(dir).filter(name => name.startsWith('two-account-journals.json.') && name.endsWith('.journal')).length, 0);
  });

  await check('等待不轮询：对方推送帮助后立即领取，再用回赠继续下一轮', async () => {
    const f = guildMutualFixture(), l = ledger();
    f.state.stock.橡胶圈 = 0; f.state.peerStock = 1;
    let returned = false;
    const result = await run(f, l, { target: 1, mode: 'selected', memberIds: [f.friend], askEnabled: true, askItemId: '橡胶圈', askTarget: 1, askOutstanding: 1 }, {
      onStep(step) { if (step.published === 1 && !returned) { returned = true; f.peerReturn(); } },
    });
    assert.equal(returned, true);
    assert.equal(result.sent, 1); assert.equal(result.received, 1); assert.equal(result.published, 1);
    assert.equal(f.state.stock.橡胶圈, 0);
    assert.equal(f.state.peerStock, 1, '帮助后留下的材料又赠给对方一次');
    assert.equal(count(f, 'AllItemRequest'), 1);
    assert.equal(count(f, 'GuildInfoRequest'), 1);
  });

  await check('领取确认成功才按记录增加本地库存，不重读背包或成员', async () => {
    const f = guildMutualFixture(), l = ledger();
    f.state.stock.木材 = 20;
    f.state.own = [{ reqId: '9007199254799901', reqItemId: '木材', endTime: Math.floor(Date.now() / 1000) + 100, helper: { playerId: f.friend, nickname: '同名盟友' } }];
    const result = await run(f, l, { target: 0 });
    assert.equal(result.received, 1); assert.equal(result.sent, 0);
    assert.equal(f.state.stock.木材, 21);
    assert.equal(writes(f, 'GotMyGuildAidRequest').length, 1);
    assert.equal(writes(f, 'GuildAidHelpRequest').length, 0);
    assert.equal(count(f, 'AllItemRequest'), 1);
    assert.equal(count(f, 'GuildMemberRequest'), 1);
  });

  await check('领取必须等通用业务回执，不在慢响应期间用旧个人列表误判失败', async () => {
    const f = guildMutualFixture(), l = ledger(), original = f.client.request, events = [];
    f.state.stock.木材 = 20;
    f.state.own = [{ reqId: '9007199254799901', reqItemId: '木材', endTime: Math.floor(Date.now() / 1000) + 100, helper: { playerId: f.friend, nickname: '同名盟友' } }];
    f.client.request = async (name, body, response, timeout, beforeSend) => {
      if (name === 'GotMyGuildAidRequest') {
        events.push('claim-sent');
        await new Promise(resolve => setTimeout(resolve, 35));
        const reply = await original(name, body, response, timeout);
        events.push('claim-receipt');
        return reply;
      }
      if (name === 'MyGuildAidRequest' && f.state.writes.some(row => row.name === 'GotMyGuildAidRequest')) events.push('list-refresh');
      return original(name, body, response, timeout, beforeSend);
    };
    const result = await run(f, l, { target: 0 });
    assert.equal(result.pending, undefined); assert.equal(result.received, 1);
    assert.deepEqual(events, ['claim-sent', 'claim-receipt', 'list-refresh']);
    assert.equal(f.state.stock.木材, 21);
    assert.equal(l.snapshot().uncertain, 0);
  });

  await check('第三人援助照领并增加其材料库存，不冒充指定盟友回赠', async () => {
    const f = guildMutualFixture(), l = ledger();
    f.state.stock.橡胶圈 = 0;
    f.state.own = [{ reqId: '9007199254799988', reqItemId: '木材', endTime: Math.floor(Date.now() / 1000) + 100, helper: { playerId: f.other, nickname: '其他盟友' } }];
    const result = await run(f, l, { target: 0, mode: 'selected', memberIds: [f.friend], askEnabled: true, askItemId: '橡胶圈', askTarget: 0 });
    assert.equal(result.received, 1); assert.equal(f.state.stock.木材, 21); assert.equal(f.state.stock.橡胶圈, 0);
    assert.equal(writes(f, 'GotMyGuildAidRequest').length, 1);
  });

  await check('重复的帮助/移除推送幂等，待领取记录不被公开列表 Remove 清掉', async () => {
    const f = guildMutualFixture(), l = ledger();
    f.state.stock.橡胶圈 = 0; f.state.peerStock = 1;
    let returned = false;
    const result = await run(f, l, { target: 0, mode: 'selected', memberIds: [f.friend], askEnabled: true, askItemId: '橡胶圈', askTarget: 1 }, {
      onStep(step) {
        if (step.published !== 1 || returned) return;
        returned = true; f.peerReturn();
        const own = f.state.own[0];
        const body = { aid: { reqId: own.reqId, reqItemId: own.reqItemId, endTime: own.endTime, helper: own.helper } };
        f.client.emit('message', { seq: 0, name: 'SCGuildAidHelp', body });
        f.client.emit('message', { seq: 0, name: 'SCGuildAidRemove', body: { reqId: [own.reqId], type: 0 } });
        f.client.emit('message', { seq: 0, name: 'SCGuildAidRemove', body: { reqId: [own.reqId], type: 0 } });
      },
    });
    assert.equal(result.received, 1); assert.equal(f.state.stock.橡胶圈, 1);
    assert.equal(writes(f, 'GotMyGuildAidRequest').length, 1);
  });

  await check('自己的求助先收到公开列表 Remove、后到 SCGuildAidHelp 时仍继续领取', async () => {
    const f = guildMutualFixture(), l = ledger();
    f.state.stock.橡胶圈 = 0; f.state.peerStock = 1;
    let scheduled = false;
    const result = await run(f, l, { target: 1, mode: 'selected', memberIds: [f.friend], askEnabled: true, askItemId: '橡胶圈', askTarget: 1, askOutstanding: 1 }, {
      onStep(step) {
        if (step.published !== 1 || scheduled) return;
        scheduled = true;
        const own = f.state.own.find(row => !row.helper);
        own.helper = { playerId: f.friend, nickname: '同名盟友' };
        f.client.emit('message', { seq: 0, name: 'SCGuildAidRemove', body: { reqId: [own.reqId], type: 0 } });
        setTimeout(() => f.client.emit('message', { seq: 0, name: 'SCGuildAidHelp', body: {
          aid: { reqId: own.reqId, reqItemId: own.reqItemId, endTime: own.endTime, helper: own.helper },
        } }), 25);
      },
    });
    assert.equal(result.received, 1); assert.equal(result.sent, 1);
    assert.equal(writes(f, 'GotMyGuildAidRequest').length, 1);
    assert.equal(l.snapshot().uncertain, 0);
  });

  await check('求助后首次个人列表仍是旧快照时按事件循环自适应复查并确认', async () => {
    const f = guildMutualFixture(), l = ledger(), originalList = f.client.request, originalSend = f.client.sendWatch;
    let hiddenId = null, staleServed = 0;
    f.client.sendWatch = async (name, ...args) => {
      const reply = await originalSend(name, ...args);
      if (name === 'GuildAidAskRequest') hiddenId = f.state.own.at(-1).reqId;
      return reply;
    };
    f.client.request = async (name, ...args) => {
      const reply = await originalList(name, ...args);
      if (name === 'MyGuildAidRequest' && hiddenId) {
        const id = hiddenId; hiddenId = null; staleServed++;
        return { ...reply, aids: reply.aids.filter(row => row.reqId !== id) };
      }
      return reply;
    };
    const result = await run(f, l, { target: 0, askEnabled: true, askItemId: '橡胶圈', askTarget: 1, askOutstanding: 0 });
    assert.equal(result.published, 1); assert.equal(staleServed, 1);
    assert.equal(writes(f, 'GuildAidAskRequest').length, 1);
    assert.equal(l.snapshot().counters.guildAidAsks, 1);
    assert.equal(l.snapshot().uncertain, 0);
  });

  await check('领取在途新到的援助推送也计入同次领取，库存与服务端一致', async () => {
    const f = guildMutualFixture(), l = ledger();
    const now = Math.floor(Date.now() / 1000);
    f.state.stock.橡胶圈 = 0; f.state.stock.木材 = 20;
    f.state.own = [
      { reqId: '9007199254799901', reqItemId: '木材', endTime: now + 100, helper: { playerId: f.friend, nickname: '同名盟友' } },
      { reqId: '9007199254799902', reqItemId: '橡胶圈', endTime: now + 100 },
    ];
    const original = f.client.request;
    f.client.request = async (name, ...args) => {
      const incoming = f.state.own.find(row => row.reqId === '9007199254799902');
      if (name === 'GotMyGuildAidRequest' && incoming && !incoming.helper) {
        incoming.helper = { playerId: f.friend, nickname: '同名盟友' };
        f.client.emit('message', { seq: 0, name: 'SCGuildAidHelp', body: { aid: { reqId: incoming.reqId, reqItemId: incoming.reqItemId, endTime: incoming.endTime, helper: incoming.helper } } });
      }
      return original(name, ...args);
    };
    const result = await run(f, l, { target: 0, askEnabled: true, askItemId: '橡胶圈', askTarget: 0 });
    assert.equal(result.received, 2);
    assert.equal(f.state.stock.木材, 21); assert.equal(f.state.stock.橡胶圈, 1);
    assert.equal(f.state.own.length, 0);
    assert.equal(writes(f, 'GotMyGuildAidRequest').length, 1);
  });

  await check('没有可互助对象时不轮询，空闲超时结束且只读取过一次基线', async () => {
    const f = guildMutualFixture(), l = ledger(); f.state.requests = [];
    const result = await run(f, l, { target: 1 });
    assert.equal(result.sent, 0); assert.match(result.reason, /无互助动静/);
    assert.equal(f.state.writes.length, 0);
    assert.equal(count(f, 'AllItemRequest'), 1);
    assert.equal(count(f, 'GuildMemberRequest'), 1);
  });

  await check('求助已发布但回包未知：保留记录，重启后用实际求助记录核销且不重发', async () => {
    const f = guildMutualFixture(), l = ledger(); f.state.failure = 'askAcceptedUnknown';
    const options = { target: 0, askEnabled: true, askItemId: '橡胶圈', askTarget: 1 };
    const first = await run(f, l, options);
    assert.equal(first.pending, true); assert.equal(f.state.askUsed, 1);
    f.state.failure = '';
    const rebuilt = guildMutualFixture(f.state);
    const second = await run(rebuilt, l, options);
    assert.equal(second.pending, undefined);
    assert.equal(rebuilt.state.writes.filter(row => row.name === 'GuildAidAskRequest').length, 1);
    assert.equal(l.snapshot().uncertain, 0);
    assert.equal(l.snapshot().counters.guildAidAsks, 1);
  });

  await check('领取结果未知：保留防重且不继续赠送，重建后仍保持待确认', async () => {
    const f = guildMutualFixture(), l = ledger();
    f.state.own = [{ reqId: '9007199254799999', reqItemId: '木材', endTime: Math.floor(Date.now() / 1000) + 100, helper: { playerId: f.friend, nickname: '同名盟友' } }];
    f.state.failure = 'claimUnknown';
    assert.equal((await run(f, l, { target: 1 })).pending, true);
    const rebuilt = guildMutualFixture(f.state);
    assert.equal((await run(rebuilt, l, { target: 1 })).pending, true);
    assert.equal(writes(f, 'GotMyGuildAidRequest').length, 1);
    assert.equal(writes(f, 'GuildAidHelpRequest').length, 0);
    assert.equal(l.snapshot().uncertain, 1);
  });

  await check('赠送结果未知：保留占用，重启先读真实库存再恢复，不重复赠送', async () => {
    const f = guildMutualFixture(), l = ledger();
    f.state.failure = 'giftUnknown';
    const first = await run(f, l, { target: 1 });
    assert.equal(first.pending, true);
    assert.equal(l.snapshot().uncertain, 1);
    assert.equal(writes(f, 'GuildAidHelpRequest').length, 1);
    const attempts = writes(f, 'GuildAidHelpRequest').length;
    f.state.failure = '';
    const rebuilt = guildMutualFixture(f.state);
    const second = await run(rebuilt, l, { target: 1 });
    assert.equal(second.sent, 0);
    assert.equal(l.snapshot().uncertain, 0);
    assert.equal(writes(rebuilt, 'GuildAidHelpRequest').length, attempts);
    assert.equal(rebuilt.state.stock.橡胶圈, 0);
  });

  await check('明确拒绝只跳过被拒求助，下一候选可继续且不消耗赠送次数', async () => {
    const f = guildMutualFixture(), l = ledger();
    f.state.onGift = () => {
      f.state.onGift = null;
      throw Object.assign(new Error('求助已被其他盟友处理'), { request: 'GuildAidHelpRequest', prompt: { args: ['求助已被其他盟友处理'] } });
    };
    const result = await run(f, l, { target: 1 });
    assert.equal(result.sent, 1);
    const sent = f.state.writes.filter(row => row.name === 'GuildAidHelpRequest');
    assert.equal(sent.length, 2);
    assert.notEqual(sent[0].id, sent[1].id);
    assert.equal(l.snapshot().counters.guildAidGifts, 1);
    assert.equal(l.snapshot().uncertain, 0);
  });

  await check('按完整盟友ID选择，同名不误送；同材料模式不送其他库存', async () => {
    const f = guildMutualFixture(); f.state.requests[0].asker.playerId = f.other; f.state.requests[1].reqItemId = '木材';
    const s = await readMutualAid(f.client, f.config, f.player, mutualOptions({ mode: 'selected', memberIds: [f.friend], askEnabled: true, askItemId: '橡胶圈', askTarget: 1 }));
    assert(s.candidates.every(row => row.memberId === f.friend && row.itemId === '橡胶圈'));
    assert(s.candidates.every(row => row.id !== f.state.requests[0].reqId));
    assert.equal(f.state.writes.length, 0);
  });

  await check('断开或暂停会停止等待，跨日停止后续写入', async () => {
    const f = guildMutualFixture(), l = ledger(); f.state.requests = [];
    await assert.rejects(run(f, l, { target: 1 }, { onStep() { f.client.connected = false; f.client.emit('close'); } }), /账号已暂停或连接已变化/);
    const g = guildMutualFixture(), gl = ledger(); g.state.stock.橡胶圈 = 5;
    let changed = false;
    const end = await run(g, gl, { target: 3 }, { onStep(step) { if (step.sent === 1 && !changed) { changed = true; g.client.serverClockOffsetMs = 86400000; } } });
    assert.match(end.reason, /跨日/); assert.equal(changed, true);
  });

  await check('重复开启拒绝，手动停止后不再发送，重建任务不自动运行', async () => {
    const f = guildMutualFixture(), task = createGuildMutualTask(); let release;
    task.start({ target: 1 }, () => new Promise(resolve => { release = resolve; }));
    assert.throws(() => task.start({ target: 1 }, () => {}), /当前账号已有互助任务/);
    task.stop(); release(context(f, ledger())); await new Promise(resolve => setImmediate(resolve));
    assert.equal(task.view().running, false); assert.equal(f.state.writes.length, 0);
    assert.equal(createGuildMutualTask().view().running, false);
  });

  await check('HTTP预设保存与任务接口可用，保存不启动任务，暂停会停止运行中的互助', async () => {
    fs.writeFileSync(path.join(dir, 'accounts.json'), JSON.stringify({ version: 1, activeId: 'preset-http-a', accounts: ['preset-http-a', 'preset-http-b'].map(id => ({ id, label: '预设验证', url: 'ws://127.0.0.1:1', login: {}, automation: { enabled: false, paused: true } })) }));
    const { createConsole } = await import('../src/server.mjs');
    const preset = { target: 11, mode: 'selected', memberIds: ['9007199254740995'], askEnabled: true, askTarget: 13, askItemId: '橡胶圈', checkEverySeconds: 1, askOutstanding: 0, jitterSeconds: 2 };
    let app = createConsole({ port: 0 });
    try {
      await app.listen(); let root = 'http://127.0.0.1:' + app.server.address().port;
      const response = await fetch(root + '/api/guild/mutual/preset?account=preset-http-a', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(preset) });
      assert.equal(response.status, 200);
      const saved = (await response.json()).preset;
      assert.equal(saved.checkEverySeconds, undefined); assert.equal(saved.jitterSeconds, undefined);
      const read = id => fetch(root + '/api/guild/mutual?account=' + id).then(r => r.json());
      assert.deepEqual((await read('preset-http-a')).preset, saved); assert.equal((await read('preset-http-b')).preset.target, 20);
      assert.equal(app.sessions.get('preset-http-a').client, null);
      assert.equal(app.sessions.get('preset-http-a').mutualAid.view().running, false);
      assert.equal(app.sessions.get('preset-http-a').loop.running, false);
      app.server.closeAllConnections(); await app.close(); app = createConsole({ port: 0 }); await app.listen(); root = 'http://127.0.0.1:' + app.server.address().port;
      const state = await fetch(root + '/api/guild/mutual?account=preset-http-a').then(r => r.json());
      assert.deepEqual(state.preset, saved); assert.equal(state.running, false);
      assert.equal(app.sessions.get('preset-http-a').client, null);
    } finally { app.server.closeAllConnections(); await app.close(); }
  });

  await check('HTTP启动只读配置与互助基线，不启动挂机且不修改自动化设置', async () => {
    const f = guildMutualFixture();
    fs.writeFileSync(path.join(dir, 'accounts.json'), JSON.stringify({ version: 1, activeId: 'http', accounts: [{ id: 'http', label: '互助验证', url: 'ws://127.0.0.1:1', login: {}, automation: { enabled: false, paused: true } }] }));
    saveAutomationSettings('http', defaultSettings(), { revision: 0 });
    const { createConsole } = await import('../src/server.mjs'); const app = createConsole({ port: 0 }); await app.listen();
    const root = 'http://127.0.0.1:' + app.server.address().port;
    try {
      await fetch(root + '/api/settings');
      const session = app.sessions.get('http'); session.client = f.client; session.player = f.player; session.paused = false;
      const bytes = fs.readFileSync(path.join(dir, 'automation-settings.json'));
      const opts = await fetch(root + '/api/guild/mutual/options').then(r => r.json());
      assert(opts.members.some(row => row.id === f.friend)); assert(opts.materials.some(row => row.id === '橡胶圈'));
      const post = (route, body) => fetch(root + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal((await post('/api/guild/mutual/start', { confirm: true, target: 20, askEnabled: true, askItemId: '橡胶圈', askTarget: 20, askOutstanding: 1 })).status, 200);
      await new Promise(resolve => setTimeout(resolve, 150));
      let state = await fetch(root + '/api/guild/mutual').then(r => r.json());
      assert.equal(state.running, true); assert.equal(state.published, 1); assert.equal(f.state.own.length, 1);
      assert.equal(writes(f, 'GuildAidAskRequest').length, 1);
      const duplicate = await post('/api/guild/mutual/start', { confirm: true, target: 20 });
      assert.equal(duplicate.ok, false);
      assert.equal((await fetch(root + '/api/guild/mutual').then(r => r.json())).running, true);
      await post('/api/accounts/pause', { paused: true }); await new Promise(resolve => setTimeout(resolve, 20));
      state = await fetch(root + '/api/guild/mutual').then(r => r.json());
      assert.equal(state.running, false);
      assert.deepEqual(fs.readFileSync(path.join(dir, 'automation-settings.json')), bytes);
    } finally { app.server.closeAllConnections(); await app.close(); }
  });

  await check('单次互助暂时中止正在运行的自动挂机，完成后按原意向恢复', async () => {
    const f = guildMutualFixture();
    fs.writeFileSync(path.join(dir, 'accounts.json'), JSON.stringify({ version: 1, activeId: 'resume-loop', accounts: [
      { id: 'resume-loop', label: '恢复意向验证', url: 'ws://127.0.0.1:1', login: {}, automation: { enabled: true, autoStart: true, paused: false } },
    ] }));
    saveAutomationSettings('resume-loop', defaultSettings(), { revision: 0 });
    const { createConsole } = await import('../src/server.mjs'); const app = createConsole({ port: 0 }); await app.listen();
    const root = 'http://127.0.0.1:' + app.server.address().port;
    try {
      await fetch(root + '/api/settings');
      const session = app.sessions.get('resume-loop');
      session.client = f.client; session.player = f.player; session.paused = false;
      const controller = new AbortController(); let aborted = false, finish;
      const job = new Promise(resolve => { finish = resolve; });
      controller.signal.addEventListener('abort', () => {
        aborted = true; session.loop.running = false; session.loop.controller = null; session.loop.job = null; finish();
      }, { once: true });
      Object.assign(session.loop, { running: true, controller, job });
      const response = await fetch(root + '/api/guild/mutual/start', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: true, target: 0 }) });
      assert.equal(response.status, 200);
      await new Promise(resolve => setTimeout(resolve, 80));
      assert.equal(aborted, true);
      assert.equal(session.mutualAid.view().running, false);
      assert.match(session.loop.error, /请至少启用一个自动项目/, '原自动启动意向被恢复调用，默认全关闭配置按原逻辑拒绝启动');
    } finally { app.server.closeAllConnections(); await app.close(); }
  });
} finally {
  const report = { at: new Date().toISOString(), kind: '真实协议的虚构互赠，不连接或操作真实游戏', total: results.length, passed: results.filter(x => x.passed).length, results };
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(report, null, 2));
  console.log(`${report.passed}/${report.total} 通过`);
  console.log(path.join(dir, 'result.json'));
  if (report.total !== report.passed) process.exitCode = 1;
}
