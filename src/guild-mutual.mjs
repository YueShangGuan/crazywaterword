// 单次联盟互助与常驻帮助共享赠送次数、求助编号和当日限额。
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import { exactAutomationId, automationWireId } from './automation-policy.mjs';
import { readGuildMembers, claimMyGuildAid } from './guild.mjs';
import { displayMaterial } from './config.mjs';
import { beijingDay } from './automation-settings.mjs';
import { createPendingOperation } from './pending-operation.mjs';
import { emitDiagnostic } from './trace-log.mjs';
import { guildAidGiftLimitKey } from './usage-ledger.mjs';
const nowOf = client => Math.floor((Date.now() + (client.serverClockOffsetMs || 0)) / 1000);
const valid = n => Number.isSafeInteger(n) && n >= 0;
const identity = player => ({ playerId: exactAutomationId(player?.playerId), guildId: exactAutomationId(player?.guildId), worldId: exactAutomationId(player?.worldId) });
function same(a,b) { return a.playerId === b.playerId && a.guildId === b.guildId && a.worldId === b.worldId; }
function quantity(v) {
  if (valid(v)) return v;
  let n;
  if (typeof v === 'string' && /^\d+$/.test(v)) n = BigInt(v);
  else if (Number.isInteger(v?.low) && Number.isInteger(v?.high)) n = (BigInt(v.high) << 32n) + BigInt(v.low >>> 0);
  return n >= 0n && n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : null;
}
export function mutualOptions(input = {}, { draft = false } = {}) {
  const target = input.target ?? 20, mode = input.mode ?? 'all', memberIds = input.memberIds ?? [];
  const askEnabled = input.askEnabled ?? false, askTarget = input.askTarget ?? 20, askItemId = input.askItemId ?? '';
  // 旧预设里的检查间隔和抖动字段直接忽略：单次互助已改为 WS 推送驱动。
  const askOutstanding = input.askOutstanding ?? 0;
  if (!Number.isSafeInteger(target) || target < 0 || target > 20) throw new Error('今日赠送目标请输入0–20；0表示不赠送');
  if (!['all','selected'].includes(mode) || !Array.isArray(memberIds) || memberIds.length > 100 || new Set(memberIds).size !== memberIds.length || memberIds.some(id => typeof id !== 'string' || exactAutomationId(id) !== id)) throw new Error('请选择有效的盟友范围');
  if (!draft && target > 0 && mode === 'selected' && !memberIds.length) throw new Error('指定盟友模式至少选择一位盟友');
  if (typeof askEnabled !== 'boolean' || !Number.isSafeInteger(askTarget) || askTarget < 0 || askTarget > 20 || typeof askItemId !== 'string' || askItemId.length > 120 || (!draft && askEnabled && !askItemId)) throw new Error('请选择求助材料，并填写0–20之间的今日求助目标');
  if (!Number.isSafeInteger(askOutstanding) || askOutstanding < 0 || askOutstanding > 20) throw new Error('保持未领取求助条数请输入0–20；0表示发满今日求助目标');
  return { target, mode, memberIds: [...memberIds], askEnabled, askTarget, askItemId, askOutstanding };
}

// 单次任务的预设独立于挂机设置和用量账本保存；恢复预设绝不恢复任务。
const presetFile = accountId => path.join(process.env.CW_DATA_DIR ? path.resolve(process.env.CW_DATA_DIR) : path.resolve(import.meta.dirname, '../data'), 'guild-mutual-preset-' + encodeURIComponent(accountId) + '.json');
export function loadMutualPreset(accountId) {
  try { return mutualOptions(JSON.parse(fs.readFileSync(presetFile(accountId), 'utf8')), { draft:true }); }
  catch (error) { if (error.code === 'ENOENT') return mutualOptions(); throw error; }
}
export function saveMutualPreset(accountId, input) {
  const options = mutualOptions(input, { draft:true }), file = presetFile(accountId), tmp = file + '.tmp';
  fs.mkdirSync(path.dirname(file), { recursive:true });
  try { fs.writeFileSync(tmp, JSON.stringify(options) + '\n'); fs.renameSync(tmp, file); }
  finally { fs.rmSync(tmp, { force:true }); }
  return options;
}

function helpMaterials(config,player) {
  const world=exactAutomationId(player?.worldId),season=world?Number(BigInt(world)/1000000n%1000n):0;
  const cfg=config?.tables?.GuildHelpCfg?.data;
  if (!season || !Array.isArray(cfg) || !cfg.length) throw new Error('联盟互助材料或赛季未确认');
  return cfg.filter(r=>(r.season??0)<=season).map(r=>({id:r.id,name:displayMaterial(config,r.id)}));
}
async function askCounter(client,config) {
  const limit=config?.tables?.GuildParamCfg?.data?.find(r=>r.paramName==='每日求助次数上限')?.paramValue;
  if (!valid(limit) || limit<1) return {askUsed:null,askLimit:null,askReason:'游戏每日求助上限未确认'};
  try {
    const reply=await client.request('CounterInfoRequest',{},'CounterInfoResponse');
    if (!Array.isArray(reply.counters)) throw new Error('求助计数未完整返回');
    const matches=reply.counters.filter(r=>r.type==='DAILY_GUILD_AID');
    const used=matches.length===0?0:matches.length===1?quantity(matches[0].num):null;
    if (!valid(used)) throw new Error('今日发起求助计数无效或重复');
    return {askUsed:used,askLimit:limit,askReason:''};
  } catch(error) {return {askUsed:null,askLimit:limit,askReason:error.message};}
}
export async function readMutualOptions(client,config,player) {
  const actor=identity(player),members=await readGuildMembers(client,config,player);
  if(members.state!=='member')throw new Error(members.reason||'无法读取盟友');
  const counter=await askCounter(client,config);
  if(!same(actor,identity(player)))throw new Error('联盟已变化，请重新读取');
  return {...members,materials:helpMaterials(config,player),...counter};
}

export async function readMutualAid(client, config, player, options, { ledger, enabled = () => true } = {}) {
  const actor = identity(player), now = nowOf(client);
  if (Object.values(actor).some(v => !v)) throw new Error('角色、区服或联盟身份未确认');
  // Only reconcile reservations that existed before the list and inventory reads.
  const day = beijingDay(now*1000);
  const keyRows = () => ledger.unconfirmedKeyRecords?.() ?? ledger.keyRecords();
  const gifts = ledger ? Object.entries(keyRows()).filter(([, record]) =>
    matching(record, actor) && record.details.kind === 'guildAidGift' && !record.confirmed &&
    record.details.outcome !== 'failed' && (!record.expired || record.details.day === day)) : [];
  const members = await readGuildMembers(client, config, player);
  if (members.state !== 'member') throw new Error(members.reason || '当前无法读取盟友');
  const [asks, mine, counter] = await Promise.all([
    client.request('GuildAidListRequest', { type:0 }, 'GuildAidListResponse'),
    client.request('MyGuildAidRequest', { type:0 }, 'MyGuildAidResponse'),
    options.askEnabled ? askCounter(client,config) : Promise.resolve({askUsed:null,askLimit:null,askReason:''}),
  ]);
  // Read the complete inventory after the business state. Production or a
  // returned gift can replace an acknowledged debit before this snapshot.
  const bag = await client.request('AllItemRequest', {}, 'AllItemResponse');
  if (!same(actor, identity(player))) throw new Error('角色或联盟已变化，互助已停止');
  if (![asks.askItems,bag.items,mine.aids].every(Array.isArray)) throw new Error('求助或库存状态未完整返回');
  const roster = new Map(members.members.map(row => [row.id,row]));
  const selected = new Set(options.memberIds);
  if (options.target > 0 && options.mode === 'selected' && options.memberIds.some(id => !roster.has(id))) throw new Error('所选盟友已不在当前可互助名单，请重新选择');
  const stock = new Map();
  for (const item of bag.items) {
    if (typeof item.itemId !== 'string' || !item.itemId || stock.has(item.itemId)) throw new Error('库存道具记录无效或重复');
    const n = quantity(item.num);
    if (!valid(n)) throw new Error('库存数量未完整确认');
    stock.set(item.itemId, n);
  }
  const allowed = new Set(helpMaterials(config,player).map(r=>r.id));
  if(options.askEnabled && !allowed.has(options.askItemId))throw new Error('所选材料不在当前赛季允许的联盟求助范围内');
  const ids = new Set(), requests = [], candidates = [];
  for (const row of asks.askItems) {
    const id = exactAutomationId(row.reqId), memberId = exactAutomationId(row.asker?.playerId);
    if (!id || !memberId || ids.has(id)) throw new Error('求助标识无效或重复，停止赠送'); ids.add(id);
    if (memberId === actor.playerId || !roster.has(memberId) || !valid(row.endTime) || row.endTime <= now || !allowed.has(row.reqItemId)) continue;
    if (options.mode === 'selected' && !selected.has(memberId)) continue;
    if (options.askEnabled && row.reqItemId!==options.askItemId) continue;
    const request = { id, memberId, name:roster.get(memberId).name, itemId:row.reqItemId, material:displayMaterial(config,row.reqItemId), endTime:row.endTime, askTime:valid(row.askTime)?row.askTime:0 };
    requests.push(request);
    if (stock.get(row.reqItemId) >= 1) candidates.push({...request,stockBefore:stock.get(row.reqItemId)});
  }
  candidates.sort((a,b)=>a.askTime-b.askTime || a.id.localeCompare(b.id));
  const ready = [], ownIds = new Set(), ownRequests=[];
  for (const row of mine.aids) {
    const id=exactAutomationId(row.reqId);
    if (!id || ownIds.has(id)) throw new Error('个人求助记录无效或重复'); ownIds.add(id);
    const received=!!(row.helper && exactAutomationId(row.helper.playerId));
    if (received) ready.push(id);
    ownRequests.push({id,itemId:row.reqItemId,ready:received,endTime:row.endTime});
  }
  if (gifts.length && enabled() && client.connected !== false && ledger.snapshot().day === day) {
    for (const [key, record] of gifts) {
      const guildId = exactAutomationId(record.details.guildId), reqId = exactAutomationId(record.details.reqId);
      if (!record.expired && guildId === actor.guildId && reqId && record.details.acknowledged === true && !ids.has(reqId)) {
        confirmRecoveredOperation(client, ledger, key, record, 'GuildAidHelpRequest');
      } else if (ledger.failGuildAidGift(key, record)) {
        emitDiagnostic(client, 'operation', { operationId: record.id ?? null, dedupeKey: key, module: 'guildMutual',
          request: 'GuildAidHelpRequest', phase: 'failed', result: 'failed', reason: '上次赠送未确认，按失败跳过原求助' });
      }
    }
  }
  return { ...actor, now, day, candidates, ready, ownRequests, askIds:[...ids], stock,...counter,
    reason:requests.length ? '符合范围的求助暂时缺少库存材料' : '当前没有符合盟友范围的有效求助' };
}

function matching(record, state) { return record.details?.worldId === state.worldId && record.details?.playerId === state.playerId; }

export function failGuildGiftAttempt(ledger, key, ticket, error) {
  const message = (error.prompt?.args?.join(' ') || error.message).replace(/^server prompt:\s*/i, '').trim();
  const countLimit = /(?:赠送|援助|帮助|互助|次数|额度)(?:次数|数量|额度)?(?:已|达|到|超过|超出|当日|今日|每日)*(?:上限|用尽|用完|耗尽|已满)|(?:次数|额度)(?:已)?不足/.test(message);
  const limit = Boolean(error.request === 'GuildAidHelpRequest' && error.prompt &&
    !/对方|该盟友|该成员|接收|领取|求助次数|请求频率|已被[帮援领他其人]/.test(message) &&
    (countLimit || /^(?:今日|当日|每日)?已?达到?(?:每日|今日)?上限[。！!]?$/u.test(message)));
  const record = ledger.keyRecord ? ledger.keyRecord(key) : ledger.keyRecords()[key];
  if (record?.id === ticket.id) ledger.failGuildAidGift(key, record, limit);
  return limit;
}

function confirmRecoveredOperation(client, ledger, uniqueKey, record, request) {
  ledger.resolveKey(uniqueKey, true);
  emitDiagnostic(client, 'operation', {
    operationId: typeof record.id === 'string' && record.id ? record.id : null,
    dedupeKey: uniqueKey,
    module: 'guildMutual',
    request,
    phase: 'confirmed',
    result: 'confirmed',
    recovered: true,
  });
}

// 单次互助的常态路径只读一次完整基线；运行中的状态由服务器推送和已确认的写操作维护。
// 赠送与领取都等通用 GotRewardResponse 业务回执；求助没有成功响应，只做一次小型个人求助查询确认。
const AID_PUSH_NAMES = new Set(['SCGuildAidHelp', 'SCGuildAidRemove', 'SCNewGuildAidAsk']);

function publicAsk(row) {
  const id = exactAutomationId(row?.reqId), memberId = exactAutomationId(row?.asker?.playerId);
  if (!id || !memberId || typeof row.reqItemId !== 'string' || !row.reqItemId || !valid(row.endTime))
    throw new Error('联盟求助记录不完整，请重新读取');
  return { id, memberId, itemId: row.reqItemId, endTime: row.endTime, askTime: valid(row.askTime) ? row.askTime : 0 };
}

function personalRequests(reply) {
  if (!Array.isArray(reply?.aids)) throw new Error('个人求助记录未完整返回');
  const rows = new Map();
  for (const source of reply.aids) {
    const id = exactAutomationId(source?.reqId);
    if (!id || rows.has(id) || typeof source.reqItemId !== 'string' || !source.reqItemId || !valid(source.endTime))
      throw new Error('个人求助记录无效或重复');
    let helperId = null;
    if (source.helper) {
      helperId = exactAutomationId(source.helper.playerId);
      if (!helperId) throw new Error('无法确认个人求助的协助者');
    }
    rows.set(id, { id, itemId: source.reqItemId, endTime: source.endTime, ready: Boolean(helperId), helperId });
  }
  return rows;
}

async function readPersonalRequests(client) {
  return personalRequests(await client.request('MyGuildAidRequest', { type: 0 }, 'MyGuildAidResponse'));
}

async function baselineMutual(client, config, player, options) {
  const actor = identity(player);
  if (Object.values(actor).some(value => !value)) throw new Error('角色、区服或联盟身份未确认');
  const members = await readGuildMembers(client, config, player);
  if (members.state !== 'member') throw new Error(members.reason || '当前无法读取盟友');
  const [asksReply, mineReply, counter] = await Promise.all([
    client.request('GuildAidListRequest', { type: 0 }, 'GuildAidListResponse'),
    client.request('MyGuildAidRequest', { type: 0 }, 'MyGuildAidResponse'),
    askCounter(client, config),
  ]);
  const bag = await client.request('AllItemRequest', {}, 'AllItemResponse');
  if (!same(actor, identity(player))) throw new Error('角色或联盟已变化，互助已停止');
  if (!Array.isArray(asksReply?.askItems) || !Array.isArray(bag?.items)) throw new Error('求助或库存状态未完整返回');
  const roster = new Map(members.members.map(row => [row.id, row]));
  const selected = new Set(options.memberIds);
  if (options.target > 0 && options.mode === 'selected' && options.memberIds.some(id => !roster.has(id)))
    throw new Error('所选盟友已不在当前可互助名单，请重新选择');
  const allowed = new Map(helpMaterials(config, player).map(row => [row.id, row.name]));
  if (options.askEnabled && !allowed.has(options.askItemId)) throw new Error('所选材料不在当前赛季允许的联盟求助范围内');
  const asks = new Map();
  const askIds = new Set();
  for (const source of asksReply.askItems) {
    const id = exactAutomationId(source?.reqId), memberId = exactAutomationId(source?.asker?.playerId);
    if (!id || !memberId || askIds.has(id)) throw new Error('求助标识无效或重复，停止赠送');
    askIds.add(id);
    if (memberId !== actor.playerId) asks.set(id, publicAsk(source));
  }
  const stock = new Map();
  for (const item of bag.items) {
    if (typeof item.itemId !== 'string' || !item.itemId || stock.has(item.itemId)) throw new Error('库存道具记录无效或重复');
    const count = quantity(item.num);
    if (!valid(count)) throw new Error('库存数量未完整确认');
    stock.set(item.itemId, count);
  }
  return { actor, roster, allowed, asks, own: personalRequests(mineReply), helped: new Map(), stock,
    askUsed: counter.askUsed, askLimit: counter.askLimit, askReason: counter.askReason };
}

function pushUpdate(model, name, body) {
  if (name === 'SCNewGuildAidAsk') {
    const ask = publicAsk(body?.askItem);
    if (ask.memberId === model.actor.playerId) return false;
    const old = model.asks.get(ask.id);
    if (old && old.memberId === ask.memberId && old.itemId === ask.itemId && old.endTime === ask.endTime && old.askTime === ask.askTime) return false;
    model.asks.set(ask.id, ask);
    return true;
  }
  if (name === 'SCGuildAidHelp') {
    const id = exactAutomationId(body?.aid?.reqId);
    if (!id) throw new Error('援助推送缺少求助编号');
    let changed = model.asks.delete(id);
    const own = model.own.get(id);
    const helperId = exactAutomationId(body?.aid?.helper?.playerId);
    if (own) {
      if (helperId) {
        const ready = true;
        if (!own.ready || own.helperId !== helperId) { own.ready = ready; own.helperId = helperId; delete own.removed; changed = true; }
      }
    } else if (helperId) model.helped.set(id, helperId);
    return changed;
  }
  if (name === 'SCGuildAidRemove') {
    const ids = Array.isArray(body?.reqId) ? body.reqId : [];
    let changed = false;
    for (const wire of ids) {
      const id = exactAutomationId(wire);
      if (!id) continue;
      if (model.asks.delete(id)) changed = true;
      const own = model.own.get(id);
      // 服务器可能先广播公开列表 Remove，再稍后把 SCGuildAidHelp 送到求助者本人。
      // Remove 只标记等待中的求助已从公开列表消失，保留待领取槽位并继续等帮助推送；
      // 收到 AidHelp 后仍能标记待领取，不能把这段正常乱序误判成外部状态变化。
      if (own && !own.ready) { if (!own.removed) { own.removed = true; changed = true; } }
    }
    return changed;
  }
  return false;
}

function scopedCandidates(model, options, config, now) {
  const rows = [];
  const selected = new Set(options.memberIds);
  for (const ask of model.asks.values()) {
    if (ask.endTime <= now || !model.allowed.has(ask.itemId)) continue;
    const member = model.roster.get(ask.memberId);
    if (!member || ask.memberId === model.actor.playerId) continue;
    if (options.mode === 'selected' && !selected.has(ask.memberId)) continue;
    if (options.askEnabled && ask.itemId !== options.askItemId) continue;
    rows.push({ ...ask, name: member.name, material: displayMaterial(config, ask.itemId) });
  }
  rows.sort((a, b) => a.askTime - b.askTime || a.id.localeCompare(b.id));
  return rows;
}

function mergeHelped(model, rows) {
  for (const [id, helperId] of model.helped) {
    const row = rows.get(id);
    if (row && !row.ready) { row.ready = true; row.helperId = helperId; }
  }
  return rows;
}

// 发送无成功响应的请求，并重试小型确认查询直到服务器状态可见或明确拒绝。
// 没有预先等待；首次查询立即发出，只有尚未可见时才短暂让出事件循环再查。
// 成功确认后立即取消 prompt watcher，避免它影响后续请求归属。
async function sendAndConfirm(client, name, body, readConfirmation, beforeSend, isConfirmed) {
  const cancellation = new AbortController();
  let watched;
  try {
    watched = Promise.resolve(client.sendWatch(name, body, { window: null, signal: cancellation.signal, beforeSend }));
  } catch (error) { throw error; }
  let rejectionError = null;
  const rejection = new Promise(resolve => {
    watched.then(() => {}, error => {
      if (cancellation.signal.aborted) return;
      rejectionError = error;
      resolve({ error });
    });
  });
  try {
    const delays = [0, 60, 120, 240, 400, 700, 1000, 1500];
    const deadline = Date.now() + 8000;
    for (let attempt = 0; Date.now() < deadline; attempt++) {
      const delay = delays[Math.min(attempt, delays.length - 1)];
      if (delay > 0) {
        try { await Promise.race([sleep(delay, undefined, { signal: cancellation.signal }), rejection]); }
        catch (error) { if (cancellation.signal.aborted && rejectionError) throw rejectionError; throw error; }
      }
      if (rejectionError) throw rejectionError;
      const confirming = Promise.resolve().then(readConfirmation).then(value => ({ value }), error => ({ readError: error }));
      const outcome = await Promise.race([rejection, confirming]);
      if (outcome.error) throw outcome.error;
      if (outcome.readError) {
        const error = outcome.readError;
        throw Object.assign(new Error(error.message, { cause: error }), { readFailed: true, notSent: false });
      }
      if (isConfirmed(outcome.value)) return outcome.value;
    }
    throw new Error('服务器仍显示旧状态，未确认新请求');
  } finally {
    cancellation.abort();
    watched.catch(() => {});
  }
}

function stopReasonForOperation(kind) {
  return kind === 'guildAidAsk' ? '上次发起求助结果待确认，不重复发布'
    : kind === 'guildAidClaim' ? '上次领取结果待确认，暂不重复领取或赠送'
      : '上次赠送结果待确认，保留材料占用';
}

function reconcileLedger(client, ledger, actor, model) {
  const all = ledger.unconfirmedKeyRecords ? ledger.unconfirmedKeyRecords() : ledger.keyRecords();
  const ledgerDay = ledger.snapshot().day;
  const gifts = Object.entries(all).filter(([, record]) =>
    matching(record, actor) && record.details?.kind === 'guildAidGift' && !record.confirmed &&
    record.details.outcome !== 'failed' && (!record.expired || record.details.day === ledgerDay));
  for (const [key, record] of gifts) {
    const guildId = exactAutomationId(record.details.guildId), reqId = exactAutomationId(record.details.reqId);
    if (!record.expired && guildId === actor.guildId && reqId && record.details.acknowledged === true && !model.asks.has(reqId)) {
      confirmRecoveredOperation(client, ledger, key, record, 'GuildAidHelpRequest');
    } else if (ledger.failGuildAidGift(key, record)) {
      emitDiagnostic(client, 'operation', { operationId: record.id ?? null, dedupeKey: key, module: 'guildMutual',
        request: 'GuildAidHelpRequest', phase: 'failed', result: 'failed', reason: '上次赠送未确认，按失败跳过原求助' });
    }
  }
  for (const [key, record] of Object.entries(ledger.unconfirmedKeyRecords ? ledger.unconfirmedKeyRecords() : ledger.keyRecords())) {
    if (record.confirmed || !matching(record, actor)) continue;
    if (record.details?.kind === 'guildAidClaim' && !record.details.ids.some(id => model.own.get(id)?.ready))
      confirmRecoveredOperation(client, ledger, key, record, 'GotMyGuildAidRequest');
    if (record.details?.kind === 'guildAidAsk' && record.details.day === ledgerDay &&
        valid(model.askUsed) && model.askUsed >= record.details.nextCount &&
        [...model.own.values()].some(row => row.itemId === record.details.itemId && !record.details.beforeIds.includes(row.id)))
      confirmRecoveredOperation(client, ledger, key, record, 'GuildAidAskRequest');
  }
}

function pendingOperation(ledger, actor, day) {
  const all = ledger.unconfirmedKeyRecords ? ledger.unconfirmedKeyRecords() : ledger.keyRecords();
  return Object.values(all).find(record => !record.confirmed && matching(record, actor) &&
    ['guildAidAsk', 'guildAidClaim'].includes(record.details?.kind) &&
    (record.details.kind !== 'guildAidAsk' || record.details.day === day) && !record.expired) ||
    Object.values(all).find(record => !record.confirmed && matching(record, actor) &&
      record.details?.kind === 'guildAidGift' && record.details.outcome !== 'failed' &&
      (!record.expired || record.details.day === day));
}

async function runBaseline(client, config, player, options) {
  return baselineMutual(client, config, player, options);
}

export async function runGuildMutual(context, options, { signal, onStep = () => {} } = {}) {
  options = mutualOptions(options);
  const { client, config, player, ledger, enabled } = context;
  const schedule = context.schedule ?? (work => work());
  const actor = identity(player);
  const day = beijingDay(nowOf(client) * 1000);
  const exchange = { seen: false, sent: 0, received: 0 };
  let sent = 0, received = 0, published = 0, model = null, buffered = [], wakeQueued = false;
  const waiters = new Set();
  const notify = () => { wakeQueued = true; for (const wake of waiters) wake(); waiters.clear(); };
  const allowed = () => !signal?.aborted && enabled() && client.connected && same(actor, identity(player));
  function onPush(message) {
    if (!AID_PUSH_NAMES.has(message?.name)) return;
    if (!model) { buffered.push(message); return; }
    try {
      if (pushUpdate(model, message.name, message.body)) notify();
    } catch (error) {
      model.invalid = '处理互助推送失败：' + error.message;
      notify();
    }
  }
  const onConnectionChange = () => notify();
  client.on?.('message', onPush);
  client.on?.('close', onConnectionChange);
  let lastProgress = Date.now(), lastReport = '';
  const idleMs = Number.isSafeInteger(context.idleTimeoutMs) && context.idleTimeoutMs > 0 ? context.idleTimeoutMs : 600000;
  const report = (reason, extra = {}) => {
    const result = { ...extra, reason, sent, received, published, day, askUsed: model?.askUsed, askLimit: model?.askLimit };
    const signature = JSON.stringify([result.reason, sent, received, published, result.pending, result.askUsed, result.askLimit]);
    if (signature !== lastReport || extra.operationId) { lastReport = signature; onStep(result); }
    return result;
  };
  const waitForChange = ms => {
    if (wakeQueued) { wakeQueued = false; return Promise.resolve(); }
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (error) => { if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); waiters.delete(wake); if (error) reject(error); else resolve(); };
      const wake = () => finish();
      const abort = () => finish(signal?.reason instanceof Error ? signal.reason : new Error('互助已停止'));
      const timer = setTimeout(wake, Math.max(0, ms));
      waiters.add(wake);
      if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
    });
  };
  let journalOpen = false;
  try {
    signal?.throwIfAborted();
    ledger.beginJournal?.();
    journalOpen = typeof ledger.flushJournal === 'function';
    model = await schedule(() => runBaseline(client, config, player, options));
    if (!allowed()) throw new Error('账号、连接或联盟已变化');
    Object.assign(model, actor, { day });
    for (const message of buffered) {
      try { pushUpdate(model, message.name, message.body); }
      catch (error) { model.invalid = '处理互助推送失败：' + error.message; }
    }
    buffered = [];
    mergeHelped(model, model.own);
    reconcileLedger(client, ledger, actor, model);
    if (!valid(model.askUsed) && options.askEnabled) return report('无法确认今日求助次数：' + (model.askReason || '状态未知'));
    const settle = (result, kind) => {
      if (!allowed()) throw new Error('账号、连接或联盟已变化');
      if (result.pending) return report(result.reason, { pending: true, operationId: result.operationId });
      if (result.sent) { sent += result.sent; exchange.sent = sent; lastProgress = Date.now(); }
      if (result.received) { received += result.received; exchange.received += result.selectedReceived ?? 0; lastProgress = Date.now(); }
      if (result.published) { published += result.published; lastProgress = Date.now(); }
      return report(result.reason, { operationId: result.operationId });
    };
    const doClaim = async () => {
      const ready = new Map([...model.own.values()].filter(row => row.ready).map(row => [row.id, row]));
      if (!ready.size) return { retry: true };
      const prior = pendingOperation(ledger, actor, day);
      if (prior) return { pending: true, reason: stopReasonForOperation(prior.details.kind) };
      const ids = [...ready.keys()].sort();
      const digest = createHash('sha256').update(ids.join(',')).digest('hex').slice(0, 32);
      const operation = createPendingOperation(ledger, { client, module: 'guildMutual', request: 'GotMyGuildAidRequest', label: '领取联盟求助物资' });
      operation.reserve({}, {}, {}, { uniqueKey: `guildAidClaim:${model.actor.worldId}:${model.actor.playerId}:${digest}`,
        details: { kind: 'guildAidClaim', worldId: model.actor.worldId, playerId: model.actor.playerId, ids }, readyToSend: true });
      let reply;
      try {
        reply = await operation.send(() => client.request('GotMyGuildAidRequest', { type: 0 }, 'GotRewardResponse', 15000, () => {
          if (!allowed() || beijingDay(nowOf(client) * 1000) !== day)
            throw Object.assign(new Error('领取前状态已变化'), { notSent: true });
        }));
        if (!Array.isArray(reply?.reward?.asset) || !reply.reward.asset.some(row => typeof row.id === 'string' && quantity(row.num) > 0))
          throw new Error('服务端未返回可确认的领取奖励');
      } catch (error) {
        const { pending } = operation.fail(error);
        return { operationId: operation.operationId, done: true, pending, reason: '领取未完成：' + error.message };
      }
      // 以真正的 GotRewardResponse 为结算回执。此前立即查询个人列表可能在服务器处理领取前返回旧记录。
      let itemUnits = 0;
      for (const asset of reply.reward.asset) {
        if (asset.type !== 0 || typeof asset.id !== 'string' || !asset.id) continue;
        const count = quantity(asset.num);
        if (!valid(count) || count < 1) continue;
        model.stock.set(asset.id, (model.stock.get(asset.id) ?? 0) + count);
        itemUnits += count;
      }
      try {
        // 若回归夹具或旧版回执没有 type，则按已确认列表中的每人一份保守补记。
        if (itemUnits === 0) {
          for (const row of ready.values()) model.stock.set(row.itemId, (model.stock.get(row.itemId) ?? 0) + 1);
        }
        operation.confirm();
      } catch (error) {
        const { pending } = operation.fail(error);
        return { operationId: operation.operationId, done: true, pending, reason: '领取回执已收到，本地结算未完成：' + error.message };
      }
      let after;
      try {
        const listed = await client.request('MyGuildAidRequest', { type: 0 }, 'MyGuildAidResponse');
        after = mergeHelped(model, personalRequests(listed));
      } catch (error) {
        for (const id of ready.keys()) model.own.delete(id);
        return { operationId: operation.operationId, done: true, pending: true, received: ids.length,
          reason: '领取已确认，个人求助列表暂未刷新，请重新开启互助：' + error.message };
      }
      const beforeQuery = [...model.own.values()].filter(row => row.ready);
      const claimedRows = beforeQuery.filter(row => ready.has(row.id) || !after.has(row.id));
      for (const row of claimedRows) after.delete(row.id);
      model.own = after;
      const partners = options.mode === 'selected' ? new Set(options.memberIds) : null;
      let selected = 0;
      for (const row of claimedRows) if (row.itemId === options.askItemId && (!partners || partners.has(row.helperId))) selected++;
      return { operationId: operation.operationId, received: Math.max(ids.length, itemUnits, claimedRows.length), selectedReceived: selected,
        reason: '已领取 ' + Math.max(ids.length, itemUnits, claimedRows.length) + ' 份求助物资' };
    };
    const doAsk = async () => {
      if (!valid(model.askUsed) || !valid(model.askLimit)) return { done: true, pending: true, reason: '无法确认今日求助次数：' + (model.askReason || '状态未知') };
      const now = nowOf(client), limit = Math.min(options.askTarget, model.askLimit);
      const outstanding = [...model.own.values()].filter(row => row.itemId === options.askItemId && !row.ready && row.endTime > now).length;
      if (model.askUsed >= limit || options.askOutstanding !== 0 && outstanding >= options.askOutstanding) return { retry: true };
      const prior = pendingOperation(ledger, actor, day);
      if (prior) return { pending: true, reason: stopReasonForOperation(prior.details.kind) };
      if (!allowed() || beijingDay(nowOf(client) * 1000) !== day || ledger.snapshot().day !== day) return { reason: '发起求助前状态已变化' };
      const key = `guildAidAsk:${model.actor.worldId}:${model.actor.playerId}:${day}:${model.askUsed}`;
      if (ledger.hasKey(key)) return { pending: true, reason: '同一次求助计数已有提交记录，等待确认' };
      const beforeIds = [...model.own.keys()];
      const operation = createPendingOperation(ledger, { client, module: 'guildMutual', request: 'GuildAidAskRequest', label: '发起联盟物资求助' });
      operation.reserve({ guildAidAsks: 1 }, { guildAidAsks: limit }, {}, { uniqueKey: key,
        details: { kind: 'guildAidAsk', worldId: model.actor.worldId, playerId: model.actor.playerId, day, itemId: options.askItemId, nextCount: model.askUsed + 1, beforeIds }, readyToSend: true });
      try {
        const newAskVisible = reply => [...personalRequests(reply).values()].some(row =>
          row.itemId === options.askItemId && !beforeIds.includes(row.id) && (row.ready || row.endTime > nowOf(client)));
        const reply = await operation.send(() => sendAndConfirm(client, 'GuildAidAskRequest', { reqItemId: options.askItemId, type: 0 }, () => {
          if (!allowed() || beijingDay(nowOf(client) * 1000) !== day) throw new Error('发起求助前状态已变化');
          return client.request('MyGuildAidRequest', { type: 0 }, 'MyGuildAidResponse', 5000);
        }, () => {
          if (!allowed() || beijingDay(nowOf(client) * 1000) !== day) throw new Error('发起求助前状态已变化');
        }, newAskVisible));
        const after = mergeHelped(model, personalRequests(reply));
        if (![...after.values()].some(row => row.itemId === options.askItemId && !beforeIds.includes(row.id)))
          throw new Error('新求助记录尚未确认');
        if (beijingDay(nowOf(client) * 1000) !== day || ledger.snapshot().day !== day) throw new Error('发起求助后已跨日');
        model.own = after;
        model.askUsed += 1;
        exchange.seen = true;
        operation.confirm();
        return { operationId: operation.operationId, published: 1, reason: `已发起${displayMaterial(config, options.askItemId)}求助，游戏今日${model.askUsed}/${model.askLimit}次` };
      } catch (error) {
        const { pending } = operation.fail(error);
        return { operationId: operation.operationId, done: true, pending, reason: '发起求助未完成：' + error.message };
      }
    };
    const doGift = async chosen => {
      if (!model.asks.has(chosen.id) || ledger.hasKey(`guildAidGift:${model.actor.worldId}:${model.actor.playerId}:${chosen.id}`)) return { retry: true };
      if (!allowed() || beijingDay(nowOf(client) * 1000) !== day || ledger.snapshot().day !== day || chosen.endTime <= nowOf(client))
        return { reason: '赠送前状态或日期已变化' };
      if ((model.stock.get(chosen.itemId) ?? 0) < 1) return { waiting: true, reason: '缺少库存材料，等待推送' };
      const prior = pendingOperation(ledger, actor, day);
      if (prior) return { pending: true, reason: stopReasonForOperation(prior.details.kind) };
      const key = `guildAidGift:${model.actor.worldId}:${model.actor.playerId}:${chosen.id}`;
      const operation = createPendingOperation(ledger, { client, module: 'guildMutual', request: 'GuildAidHelpRequest', label: '向' + chosen.name + '赠送' + chosen.material });
      const ticket = operation.reserve({ guildAidGifts: 1 }, { guildAidGifts: options.target }, {}, { uniqueKey: key,
        details: { kind: 'guildAidGift', day, worldId: model.actor.worldId, playerId: model.actor.playerId, guildId: model.actor.guildId, reqId: chosen.id, memberId: chosen.memberId, itemId: chosen.itemId }, readyToSend: true });
      if (!allowed()) { operation.cancel(); return { reason: '已停止，未发送赠送' }; }
      let acknowledged = false;
      try {
        const reply = await operation.send(() => client.request('GuildAidHelpRequest', { reqId: [automationWireId(chosen.id)], type: 0 }, 'GotRewardResponse', 8000));
        if (!Array.isArray(reply?.reward?.asset) || !reply.reward.asset.some(row => typeof row.id === 'string' && quantity(row.num) > 0))
          throw new Error('服务端未返回可确认的互助奖励');
        acknowledged = true;
        operation.confirm({ acknowledged: true });
        model.stock.set(chosen.itemId, Math.max(0, (model.stock.get(chosen.itemId) ?? 0) - 1));
        model.asks.delete(chosen.id);
        return { operationId: operation.operationId, sent: 1, reason: `已赠给${chosen.name}：${chosen.material} ×1` };
      } catch (error) {
        if (acknowledged) {
          operation.fail(error);
          return { operationId: operation.operationId, pending: true, reason: '已收到赠送回执，等待重新读取库存和求助列表：' + error.message };
        }
        if (error.notSent === true) {
          operation.fail(error);
          return { operationId: operation.operationId, waiting: true, reason: '本次赠送未发送，等待下一次推送再处理：' + error.message };
        }
        if (!error.prompt) {
          const { pending } = operation.fail(error);
          return { operationId: operation.operationId, pending, reason: '赠送结果未确认：' + error.message };
        }
        const limited = failGuildGiftAttempt(ledger, key, ticket, error);
        operation.fail(error, { handled: true });
        return { operationId: operation.operationId, done: limited || !allowed(), waiting: false,
          reason: limited ? '游戏今日赠送已达上限' : '本次赠送按失败跳过：' + error.message };
      }
    };
    for (;;) {
      signal?.throwIfAborted();
      if (!allowed()) throw new Error('账号已暂停或连接已变化');
      if (beijingDay(nowOf(client) * 1000) !== day || ledger.snapshot().day !== day) return report('已跨日或日期尚未对齐，本次互助结束，请重新开启');
      if (model.invalid) return report(model.invalid, { pending: true });
      const prior = pendingOperation(ledger, actor, day);
      if (prior) return report(stopReasonForOperation(prior.details.kind), { pending: true });
      const now = nowOf(client);
      const own = [...model.own.values()];
      const ready = new Map(own.filter(row => row.ready).map(row => [row.id, row]));
      if (ready.size) {
        const result = await schedule(() => doClaim());
        if (result.retry) continue;
        const reported = settle(result);
        if (result.pending || result.done) return reported;
        continue;
      }
      let decision = null;
      if (options.askEnabled) {
        if (model.askReason || !valid(model.askUsed) || !valid(model.askLimit))
          return report('无法确认今日求助次数：' + (model.askReason || '状态未知'));
        if (own.some(row => row.itemId === options.askItemId && (row.ready || row.endTime > now))) exchange.seen = true;
        const limit = Math.min(options.askTarget, model.askLimit);
        const outstanding = own.filter(row => row.itemId === options.askItemId && !row.ready && row.endTime > now).length;
        if (model.askUsed < limit && (options.askOutstanding === 0 || outstanding < options.askOutstanding)) decision = { action: 'ask', limit };
      }
      if (!decision) {
        const used = ledger.snapshot().counters.guildAidGifts ?? 0;
        if (!valid(used)) throw new Error('今日赠送记录异常，未发送材料');
        if (options.target === 0) return report('本次发起/领取检查完成，赠送目标为0');
        if (ledger.hasKey(guildAidGiftLimitKey(model))) return report('游戏今日赠送已达上限');
        if (used >= options.target) {
          const outstanding = options.askEnabled ? own.filter(row => row.itemId === options.askItemId && (row.ready || row.endTime > now)).length : 0;
          if (outstanding && exchange.received < exchange.sent) {
            if (Date.now() - lastProgress >= idleMs) return report(`连续${Math.floor(idleMs / 1000)}秒无互助动静，任务结束，可重新开启`);
            report(`赠送目标已达，不再赠送；等待领取${exchange.sent - exchange.received}份${displayMaterial(config, options.askItemId)}回赠`, { waiting: true });
            await waitForChange(idleMs - (Date.now() - lastProgress));
            continue;
          }
          return report(`已达到今日赠送目标${options.target}次`);
        }
        if (options.askEnabled && !exchange.seen) return report('今日已不能再发起所选材料求助，且没有该材料的有效求助，请核对后再开启互赠');
        if (options.askEnabled && !own.some(row => row.itemId === options.askItemId && (row.ready || row.endTime > now)) && exchange.received <= exchange.sent)
          return report('所选材料的求助已领完且不能继续发布，本次互赠结束；保留手头材料');
        const scoped = scopedCandidates(model, options, config, now);
        const chosen = scoped.find(row => !ledger.hasKey(`guildAidGift:${model.actor.worldId}:${model.actor.playerId}:${row.id}`) && (model.stock.get(row.itemId) ?? 0) >= 1);
        if (chosen) decision = { action: 'gift', chosen };
        else {
          const waiting = scoped.length ? (scoped.some(row => (model.stock.get(row.itemId) ?? 0) >= 1) ? '可赠送的求助已有处理记录，等待列表变化' : '符合范围的求助暂时缺少库存材料，等待推送')
            : '当前没有符合盟友范围的有效求助，等待推送';
          if (Date.now() - lastProgress >= idleMs) return report(`连续${Math.floor(idleMs / 1000)}秒无互助动静，任务结束，可重新开启`);
          report(waiting, { waiting: true });
          await waitForChange(idleMs - (Date.now() - lastProgress));
          continue;
        }
      }
      const result = await schedule(() => decision.action === 'ask' ? doAsk() : doGift(decision.chosen));
      if (result.retry) continue;
      const reported = settle(result);
      if (result.pending || result.done) return reported;
      if (result.waiting) {
        await waitForChange(idleMs - (Date.now() - lastProgress));
      }
    }
  } finally {
    client.off?.('message', onPush);
    client.off?.('close', onConnectionChange);
    for (const wake of [...waiters]) wake();
    waiters.clear();
    if (journalOpen) ledger.flushJournal?.();
  }
}

export function createGuildMutualTask() {
  let controller=null,state={running:false,stopping:false,sent:0,received:0,published:0,reason:'尚未开启',options:mutualOptions()};
  const view=()=>({...state,options:{...state.options,memberIds:[...state.options.memberIds]}});
  return {
    view,
    start(input,open,report){
      if(controller)throw new Error('当前账号已有互助任务，请先停止或等待完成');
      const options=mutualOptions(input);controller=new AbortController();const {signal}=controller;
      state={running:true,stopping:false,sent:0,received:0,published:0,reason:'正在核对盟友、求助和库存',options};
      let last='';const update=({operationId,...next})=>{Object.assign(state,next);const signature=JSON.stringify([state.running,state.reason,state.sent,state.received,state.published,state.pending]);if(signature!==last){last=signature;report?.({...view(),operationId});}};
      (async()=>{try{const context=await open();signal.throwIfAborted();update(await runGuildMutual(context,options,{signal,onStep:update}));}
        catch(error){state.reason=error.message;state.failed=!signal.aborted;}
        finally{if(signal.aborted)state.reason=signal.reason.message;controller=null;update({running:false,stopping:false});}})();
      return view();
    },
    stop(reason='已手动停止'){if(controller){state.stopping=true;controller.abort(new Error(reason));}return view();},
  };
}
