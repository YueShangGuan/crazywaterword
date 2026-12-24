import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { atomicJson, readJson, withFileLock as withStoreLock } from './json-store.mjs';

/** @typedef {Record<string, number>} Counters */
/** @typedef {{id: string, day: string}} LedgerTicket */
/** @typedef {{paidBefore: number, resetTime?: number, account: string | null}} PaidGoldBaseline */
/** @typedef {{expectedPaidTimes: number, account: string | null, resetTime?: number, rewardReceived: boolean}} PaidGoldReservation */
/** @typedef {{state: Record<string, unknown>, active: (Record<string, unknown> & {id?: string}) | null, fuelCeiling: number | null}} PirateProgress */
/** @typedef {PirateProgress & {revision: number}} PirateRun */
/** @typedef {{world: string, day: string, revision: number, progress: PirateProgress}} PirateRunUpdate */
/** @typedef {{at: number, day?: string, counters: Counters, uniqueKey?: string, paidGold?: PaidGoldReservation, pirateRollback?: {world: string, previous?: PirateRun}}} Reservation */
/** @typedef {{phase: 'reserved'|'dispatching', tracked?: boolean, at: number, sentAt?: number, owner: string, pid: number}} Attempt */
/** @typedef {{id: string, confirmed: boolean, expired?: boolean, resolution?: {kind: string, at: number, reason: string}, details?: Record<string, unknown>}} KeyRecord */
/** @typedef {{revision: number, owned: Record<string,string>, lost: Record<string,string>, settled?: Record<string,string>}} FieldHistory */
/** @typedef {Record<string, {revision:string, specialtyId:number, shortageId:number, reporter:string|null}>} MerchantEdits */
/** @typedef {{action: 'archive'|'not-executed'|'cancel-unsent'|'startup-unsent', id: string, key: string|null, label: string, phase: string, at: number, counters: Counters, reason?: string}} RecoveryRecord */
/** @typedef {{day: string, counters: Counters, pending: Record<string, Reservation>, confirmed: Counters, keys: Record<string, KeyRecord>, attempts?: Record<string, Attempt>, recoveryLog?: RecoveryRecord[], dailyCompletions?: Record<string,true>, pirateRuns?: Record<string,PirateRun>, fieldHistory?: Record<string,FieldHistory>, merchantIntel?: Record<string,{expiresAt:number, ports:MerchantEdits}>}} LedgerEntry */
/** @typedef {{version: number, accounts: Record<string, LedgerEntry>}} LedgerStore */
/**
 * @typedef {object} UsageLedger
 * @property {(pirateWorld?: string) => {day: string, counters: Counters, uncertain: number, pendingPaidGold?: true, pirateRun?: PirateRun}} snapshot
 * @property {(update: PirateRunUpdate) => number} savePirateRun
 * @property {() => Counters} confirmedCounters
 * @property {(key: string) => boolean} hasDailyCompletion
 * @property {(key: string) => void} markDailyCompletion
 * @property {(uniqueKey: string) => boolean} hasKey
 * @property {() => Record<string, KeyRecord>} keyRecords
 * @property {() => Record<string, KeyRecord>} unconfirmedKeyRecords
 * @property {(uniqueKey: string) => KeyRecord | undefined} keyRecord
 * @property {(scope: string) => MerchantEdits} merchantEdits
 * @property {(scope: string, previous: MerchantEdits, ports: MerchantEdits, expiresAt: number, time: number) => boolean} saveMerchantEdits
 * @property {(scope: string) => FieldHistory} resourceFieldHistory
 * @property {(scope: string, history: FieldHistory) => boolean} saveResourceFieldHistory
 * @property {(uniqueKey: string) => number | null} reservationTime
 * @property {() => Counters} pendingCounters
 * @property {(uniqueKey: string, confirmed: boolean, details?: Record<string, unknown>) => void} resolveKey
 * @property {(uniqueKey: string, expected: KeyRecord, options?: {releaseSlot?: boolean}) => boolean} retireUnknownKey
 * @property {(uniqueKey: string, expected: KeyRecord, details: Record<string, unknown>) => boolean} expirePirateDispatch
 * @property {(uniqueKey: string, expected: KeyRecord, dailyLimit?: boolean) => boolean} failGuildAidGift
 * @property {(counters: Counters, limits?: Counters, minimums?: Counters, options?: {uniqueKey?: string | null, details?: Record<string, unknown> | null, paidGold?: PaidGoldBaseline, pirateRun?: PirateRunUpdate, readyToSend?: boolean}) => LedgerTicket} reserve
 * @property {(ticket: LedgerTicket) => boolean} markPaidGoldReward
 * @property {(info: {paidTimes?: number, resetTime?: number} | null | undefined, account?: string | null) => boolean} reconcilePaidGold
 * @property {(uniqueKey: string, details: Record<string, unknown>, expected?: KeyRecord) => boolean} updateKeyDetails
 * @property {(uniqueKey: string, expected?: KeyRecord) => void} releaseCompletedKey
 * @property {(records: Record<string, KeyRecord>) => {released: number, archived: string[]}} archiveManualForge
 * @property {(ticket: LedgerTicket | null | undefined, details?: Record<string, unknown>) => void} confirm
 * @property {() => void} beginJournal
 * @property {() => void} flushJournal
 * @property {(ticket: {id: string, day?: string} | null | undefined) => void} cancel
 * @property {(ticket: LedgerTicket) => boolean} markTracked
 * @property {(ticket: LedgerTicket) => boolean} markDispatching
 * @property {(options?: {alive?: (attempt: Attempt, owner: {id: string, pid: number}) => boolean}) => number} discardUnsentFromDeadOwners
 * @property {() => {day: string, total: number, items: Array<{id: string, key: string|null, token: string, label: string, kind: string|null, phase: string, at: number|null, counters: Counters, hasPending: boolean, hasKey: boolean}>}} recoveryView
 * @property {(id: string, options: {token: string, action: 'archive'|'not-executed'|'cancel-unsent', reason?: string}) => {id: string, action: string, label: string}} resolveUncertain
 * @property {(reason?: string) => {archived: number, items: Array<{id: string, key: string|null, label: string, phase: string, counters: Counters}>}} archiveUncertain
 */

export const dataDirectory = () => process.env.CW_DATA_DIR ? path.resolve(process.env.CW_DATA_DIR) : path.resolve(import.meta.dirname, '../data');
export const usageFile = () => path.join(dataDirectory(), 'automation-usage.json');

// A process id is only used to decide whether a persisted pre-send reservation
// was abandoned. An unknown or reused pid always falls back to "may be alive".
const PROCESS_OWNER = Object.freeze({ id: crypto.randomUUID(), pid: process.pid });
const ticketLedgers = new WeakMap();

/** @param {unknown} ticket */
export function markTicketDispatching(ticket) {
  const ledger = ticket && typeof ticket === 'object' ? ticketLedgers.get(ticket) : null;
  return ledger ? ledger.markDispatching(ticket) : null;
}

/** @param {unknown} ticket */
export function markTicketTracked(ticket) {
  const ledger = ticket && typeof ticket === 'object' ? ticketLedgers.get(ticket) : null;
  return ledger ? ledger.markTracked(ticket) : null;
}

/** @param {number} pid */
function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return true;
  try { process.kill(pid, 0); return true; }
  catch (error) { return /** @type {{code?: string}} */ (error).code === 'EPERM'; }
}

/** @param {LedgerEntry} entry @param {string} id @param {string|undefined} day */
function cancelReservation(entry, id, day) {
  const pending = entry.pending[id];
  if (!pending) return false;
  if ((pending.day ?? day) === entry.day) for (const [name, amount] of Object.entries(pending.counters)) {
    entry.counters[name] = Math.max(0, Number(entry.counters[name] ?? 0) - amount);
  }
  const { uniqueKey, pirateRollback } = pending;
  if (pirateRollback && entry.pirateRuns?.[pirateRollback.world]?.active?.id === id) {
    if (pirateRollback.previous) {
      entry.pirateRuns[pirateRollback.world] = { ...pirateRollback.previous, revision: entry.pirateRuns[pirateRollback.world].revision + 1 };
    } else delete entry.pirateRuns[pirateRollback.world];
  }
  if (uniqueKey && entry.keys[uniqueKey]?.id === id) delete entry.keys[uniqueKey];
  delete entry.pending[id];
  if (entry.attempts) delete entry.attempts[id];
  return true;
}

/** @param {LedgerEntry} entry @param {RecoveryRecord} row */
function rememberRecovery(entry, row) {
  const log = entry.recoveryLog ??= [];
  log.push(row);
  if (log.length > 200) log.splice(0, log.length - 200);
}

/** @param {KeyRecord|undefined} record @param {Reservation|undefined} reservation */
function recoveryLabel(record, reservation) {
  const details = record?.details;
  if (typeof details?.label === 'string' && details.label) return details.label;
  if (typeof details?.title === 'string' && details.title) return details.title;
  if (typeof details?.kind === 'string' && details.kind) return details.kind;
  return record ? '未命名防重操作' : reservation?.uniqueKey ? '未关联操作记录的预留' : '未关联防重键的预留';
}

/** @param {LedgerEntry} entry */
function unresolvedRows(entry) {
  const rows = [];
  const seen = new Set();
  for (const [key, record] of Object.entries(entry.keys ?? {})) {
    if (record.confirmed || record.expired) continue;
    const reservation = entry.pending?.[record.id] ?? null;
    const attempt = entry.attempts?.[record.id] ?? null;
    rows.push({ id: record.id, key, record, reservation, attempt });
    seen.add(record.id);
  }
  for (const [id, reservation] of Object.entries(entry.pending ?? {})) {
    if (seen.has(id)) continue;
    rows.push({ id, key: reservation.uniqueKey ?? null, record: null, reservation, attempt: entry.attempts?.[id] ?? null });
  }
  return rows;
}

/** @param {{id: string, key: string|null, record: KeyRecord|null, reservation: Reservation|null, attempt: Attempt|null}} row */
function recoveryToken(row) {
  return crypto.createHash('sha256').update(JSON.stringify([row.id, row.key, row.record, row.reservation, row.attempt])).digest('hex').slice(0, 32);
}

/** @param {LedgerEntry} entry @param {{id: string, key: string|null, record: KeyRecord|null, reservation: Reservation|null, attempt: Attempt|null}} row
 * @param {{kind: string, reason: string, at: number}} resolution */
function archiveUncertainRow(entry, row, { kind, reason, at }) {
  const label = recoveryLabel(row.record ?? undefined, row.reservation ?? undefined);
  const phase = row.attempt?.tracked === true ? row.attempt.phase : 'legacy';
  const counters = copy(row.reservation?.counters ?? {});
  if (row.record && row.key) {
    // Replace instead of mutating in place so an open journal still observes
    // the updated record for its next append.
    entry.keys[row.key] = { ...row.record, expired: true, resolution: { kind, at, reason } };
  }
  if (row.reservation) delete entry.pending[row.id];
  if (entry.attempts) delete entry.attempts[row.id];
  rememberRecovery(entry, { action: 'archive', id: row.id, key: row.key, label, phase, at, counters,
    ...(reason ? { reason } : {}) });
  return { id: row.id, key: row.key, label, phase, counters };
}

/** @param {string} file @param {string} account @returns {string} */
function journalForAccount(file, account) {
  const owner = crypto.createHash('sha256').update(account).digest('hex').slice(0, 16);
  return path.resolve(file) + '.' + owner + '.journal';
}

/** @param {string} file @returns {string[]} */
function journalFiles(file) {
  const resolved = path.resolve(file), directory = path.dirname(resolved);
  const prefix = path.basename(resolved) + '.', suffix = '.journal';
  try {
    return fs.readdirSync(directory).filter(name => name.startsWith(prefix) && name.endsWith(suffix) && /^[0-9a-f]{16}\.journal$/.test(name.slice(prefix.length)))
      .sort().map(name => path.join(directory, name));
  } catch (error) { if (/** @type {{code?: string}} */ (error)?.code === 'ENOENT') return []; throw error; }
}

/** @param {LedgerStore} store @param {string} journal */
function applyJournal(store, journal) {
  /** @type {string} */
  let text;
  try { text = fs.readFileSync(journal, 'utf8'); }
  catch (error) { if (/** @type {{code?: string}} */ (error)?.code === 'ENOENT') return; throw error; }
  const lines = text.split(/\r?\n/).filter(Boolean);
  for (const line of lines) {
    if (!line) continue;
    /** @type {any} */
    let patch;
    try { patch = JSON.parse(line); }
    catch (error) {
      // 末尾只写了半行代表该次追加未完成；前面已 fsync 的完整记录仍然有效。
      if (line === lines.at(-1)) break;
      throw error;
    }
    if (patch?.journal === 1) continue;
    if (patch?.patch !== 1 || typeof patch.account !== 'string' || !patch.account) throw new Error('额度账本追加记录损坏，已停止读取');
    const entry = store.accounts[patch.account] ??= { day: patch.day, counters: {}, pending: {}, confirmed: {}, keys: {}, attempts: {} };
    entry.day = patch.day;
    entry.counters = patch.counters;
    entry.confirmed = patch.confirmed;
    entry.pending = patch.pending;
    if (patch.attempts === null) delete entry.attempts;
    else entry.attempts = patch.attempts;
    for (const [key, record] of Object.entries(patch.keysSet ?? {})) entry.keys[key] = record;
    for (const key of patch.keysDelete ?? []) delete entry.keys[key];
  }
}

/** @param {string} file @returns {LedgerStore} */
function readStore(file) {
  /** @type {LedgerStore} */
  const store = readJson(file, { version: 1, accounts: {} });
  for (const journal of journalFiles(file)) applyJournal(store, journal);
  return store;
}

/** @param {string} file */
function fileStamp(file) {
  try {
    const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
    if (!stat) return null;
    return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
  } catch { return null; }
}

// 一份只读快照供同进程的账号共享。实际写入在锁内独立读盘，换日也只处理本次读取的账号。
/** @type {{file: string, stamp: string, store: LedgerStore} | undefined} */
let cached;
/** @param {string} file */
function readSnapshot(file) {
  file = path.resolve(file);
  const stamp = fileStamp(file);
  if (cached?.file === file && cached.stamp === stamp) return cached.store;
  cached = undefined;
  const store = readStore(file);
  if (stamp !== null && stamp === fileStamp(file)) cached = { file, stamp, store };
  return store;
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
/** @template T @param {T} value @returns {T} */
const copy = value => structuredClone(value);
/** @param {string} accountId */
export function accountKey(accountId) {
  if (typeof accountId !== 'string' || !accountId || accountId.length > 200 || ['__proto__', 'prototype', 'constructor'].includes(accountId)) throw new Error('账号标识不合法');
  return accountId;
}

export function beijingDay(now = Date.now()) { return new Date(now + 8 * 3600_000).toISOString().slice(0, 10); }

/** @param {LedgerEntry} entry @param {PirateRunUpdate} update */
function checkPirateRevision(entry, {world, day, revision}) {
  if (!/^[1-9]\d*$/.test(world) || entry.day !== day || (entry.pirateRuns?.[world]?.revision ?? 0) !== revision)
    throw new Error('海盗首杀进度已变化，等待下轮重新核对');
}

/** @param {Record<string, unknown>} state */
export function guildAidGiftLimitKey(state) {
  return `guildAidGiftLimit:${state.worldId}:${state.playerId}:${state.day}`;
}

/** @param {LedgerEntry} entry */
function hasPendingPaidGold(entry) {
  return Object.values(entry.pending).some(row => (row.day ?? entry.day) === entry.day && row.counters.goldPaidTimes > 0);
}

/** @param {KeyRecord} record */
function closedUnknownGuildAidGift(record) {
  return record.expired === true && record.details?.kind === 'guildAidGift' && !record.confirmed;
}

/** @param {LedgerEntry} entry @param {string} id @param {string} day */
function confirmReservation(entry, id, day) {
  const pending = entry.pending[id];
  if ((pending.day ?? day) === entry.day) for (const [name, amount] of Object.entries(pending.counters)) {
    entry.confirmed[name] = Number(entry.confirmed[name] ?? 0) + amount;
  }
  if (pending.uniqueKey && entry.keys[pending.uniqueKey]?.id === id)
    entry.keys[pending.uniqueKey] = { ...entry.keys[pending.uniqueKey], confirmed: true };
  delete entry.pending[id];
  if (entry.attempts) delete entry.attempts[id];
}

// 用量在发送前占用；未收到确定结果时保留额度，避免网络超时或重启造成重复消费。
/**
 * @param {string} accountId
 * @param {{file?: string, now?: () => number, owner?: {id: string, pid: number}}} [options]
 * @returns {UsageLedger}
 */
export function createUsageLedger(accountId, { file = usageFile(), now = Date.now, owner = PROCESS_OWNER } = {}) {
  const key = accountKey(accountId);
  const currentOwner = { id: typeof owner?.id === 'string' && owner.id ? owner.id : PROCESS_OWNER.id,
    pid: Number.isSafeInteger(owner?.pid) ? owner.pid : PROCESS_OWNER.pid };
  const journalFile = journalForAccount(file, key);
  /** @type {number | null} */
  let journalFd = null;
  /** @type {Record<string, KeyRecord> | null} */
  let journalBase = null;
  let journalStamp = '', journalDirty = false;
  // 互助的一次运行独占本账号的写事务。期间的账本变更只追加小型增量日志，
  // 不再为每个阶段重复创建跨进程锁目录；开始与收尾合并仍走正式文件锁。
  /** @template T @param {() => T} work @returns {T} */
  const transaction = work => {
    try { return work(); }
    catch (error) { cached = undefined; throw error; }
  };
  /**
   * @template T
   * @param {string} target
   * @param {() => T} work
   * @returns {T}
   */
  const withFileLock = (target, work) => journalFd !== null && path.resolve(target) === path.resolve(file)
    ? transaction(work) : withStoreLock(target, () => transaction(work));
  /** @param {LedgerStore} store */
  const accountEntry = store => {
    if (store.version !== 1 || !plain(store.accounts)) throw new Error('额度账本格式异常，已停止消费动作');
    const day = beijingDay(now());
    let entry = Object.hasOwn(store.accounts, key) ? store.accounts[key] : null;
    if (entry && (!plain(entry.counters) || !plain(entry.pending) || !plain(entry.confirmed))) throw new Error('额度账本损坏，已停止消费动作');
    if (entry?.keys != null && !plain(entry.keys)) throw new Error('派遣记录损坏，已停止消费动作');
    if (entry?.attempts != null && !plain(entry.attempts)) throw new Error('发送阶段记录损坏，已停止消费动作');
    if (entry?.recoveryLog != null && !Array.isArray(entry.recoveryLog)) throw new Error('人工对账记录损坏，已停止消费动作');
    if (!entry || entry.day !== day) {
      // 每日统计换日，未决派遣不换日；保留汽油占用与待确认状态，且不计入新一天的出征次数。
      /** @type {Record<string, Reservation>} */
      const pending = {};
      for (const [id, reservation] of Object.entries(entry?.pending ?? {})) {
        if (reservation.uniqueKey) pending[id] = { ...reservation, day: reservation.day ?? entry?.day ?? day };
      }
      /** @type {Record<string, Attempt>} */
      const attempts = {};
      for (const [id, attempt] of Object.entries(entry?.attempts ?? {})) if (pending[id]) attempts[id] = attempt;
      entry = { day, counters: {}, pending, confirmed: {}, keys: entry?.keys ?? {}, attempts,
        recoveryLog: entry?.recoveryLog, fieldHistory: entry?.fieldHistory, merchantIntel: entry?.merchantIntel };
    }
    if (!plain(entry.counters) || !plain(entry.pending) || !plain(entry.confirmed) || (entry.keys != null && !plain(entry.keys))) throw new Error('额度账本损坏，已停止消费动作');
    if (entry.attempts != null && !plain(entry.attempts)) throw new Error('发送阶段记录损坏，已停止消费动作');
    return entry.keys == null ? { ...entry, keys: {} } : entry;
  };
  const read = () => accountEntry(readSnapshot(file));
  /** @param {LedgerStore} store */
  const persistStore = store => {
    if (journalFd !== null) {
      const entry = store.accounts[key];
      /** @type {Record<string, KeyRecord>} */
      const keysSet = {};
      /** @type {string[]} */
      const keysDelete = [];
      /** @type {Record<string, KeyRecord>} */
      const before = journalBase ?? {};
      for (const [name, record] of Object.entries(entry.keys ?? {})) if (before[name] !== record) keysSet[name] = record;
      for (const name of Object.keys(before)) if (!Object.hasOwn(entry.keys ?? {}, name)) keysDelete.push(name);
      const patch = { patch: 1, account: key, day: entry.day, counters: entry.counters, confirmed: entry.confirmed,
        pending: entry.pending, attempts: entry.attempts ?? null, keysSet, keysDelete };
      fs.writeSync(journalFd, JSON.stringify(patch) + '\n');
      fs.fsyncSync(journalFd);
      journalBase = { ...(entry.keys ?? {}) };
      journalDirty = true;
      cached = { file: path.resolve(file), stamp: fileStamp(file) ?? journalStamp, store };
      return;
    }
    atomicJson(file, store, { compact: true });
    cached = { file: path.resolve(file), stamp: fileStamp(file) ?? '', store };
  };
  const forUpdate = () => {
    const stamp = fileStamp(file);
    // 同进程的热路径复用上一份已校验快照；任何未提交异常都会清空缓存，下次重新读盘。
    let store;
    if (stamp !== null && cached?.file === path.resolve(file) && cached.stamp === stamp) store = cached.store;
    else {
      store = readStore(file);
      if (stamp !== null) cached = { file: path.resolve(file), stamp, store };
    }
    const entry = accountEntry(store);
    journalBase = journalFd !== null ? { ...(entry.keys ?? {}) } : null;
    Object.defineProperty(store.accounts, key, { value: entry, enumerable: true, writable: true, configurable: true });
    return { store, entry };
  };
  /** @type {UsageLedger} */
  const api = {
    beginJournal() {
      if (journalFd !== null) return;
      withFileLock(file, () => {
        let store = readStore(file);
        if (fs.existsSync(journalFile)) {
          atomicJson(file, store, { compact: true });
          fs.rmSync(journalFile, { force: true });
        }
        journalStamp = fileStamp(file) ?? '';
        store = readStore(file);
        cached = { file: path.resolve(file), stamp: journalStamp, store };
        journalFd = fs.openSync(journalFile, 'w', 0o600);
        try {
          fs.writeSync(journalFd, JSON.stringify({ journal: 1, base: journalStamp }) + '\n');
          fs.fsyncSync(journalFd);
        } catch (error) {
          fs.closeSync(journalFd); journalFd = null;
          fs.rmSync(journalFile, { force: true });
          throw error;
        }
        journalBase = null;
        journalDirty = false;
      });
    },
    flushJournal() {
      if (journalFd === null) return;
      const fd = journalFd;
      journalFd = null;
      try {
        withFileLock(file, () => {
          // 其他进程改过主文件时，以其为基础重放本次追加，避免覆盖别号的新记录。
          if (journalDirty) {
            const store = journalStamp === fileStamp(file) ? cached?.store ?? readStore(file) : readStore(file);
            atomicJson(file, store, { compact: true });
            cached = { file: path.resolve(file), stamp: fileStamp(file) ?? '', store };
          }
          fs.rmSync(journalFile, { force: true });
        });
      } finally { fs.closeSync(fd); journalBase = null; journalDirty = false; }
    },
    snapshot(pirateWorld) {
      const entry = read();
      return { day: entry.day, counters: { ...entry.counters }, uncertain: Object.keys(entry.pending).length,
        ...(pirateWorld && entry.pirateRuns?.[pirateWorld] ? { pirateRun: copy(entry.pirateRuns[pirateWorld]) } : {}),
        ...(hasPendingPaidGold(entry) ? { pendingPaidGold: /** @type {const} */ (true) } : {}) };
    },
    savePirateRun(update) {
      return withFileLock(file, () => {
        const {store, entry} = forUpdate();
        checkPirateRevision(entry, update);
        const runs = entry.pirateRuns ??= {};
        const revision = update.revision + 1;
        runs[update.world] = {...update.progress, revision};
        persistStore(store);
        return revision;
      });
    },
    confirmedCounters() { return { ...read().confirmed }; },
    hasDailyCompletion(key) { return read().dailyCompletions?.[key] === true; },
    markDailyCompletion(key) {
      withFileLock(file, () => {
        const { store, entry } = forUpdate();
        const completions = entry.dailyCompletions ??= {};
        if (completions[key] === true) return;
        completions[key] = true;
        persistStore(store);
      });
    },
    hasKey(uniqueKey) { return Object.hasOwn(read().keys, uniqueKey); },
    keyRecords() { return copy(read().keys); },
    keyRecord(uniqueKey) {
      const record = read().keys[uniqueKey];
      return record ? copy(record) : undefined;
    },
    unconfirmedKeyRecords() {
      /** @type {Record<string, KeyRecord>} */
      const rows = {};
      for (const [name, record] of Object.entries(read().keys)) if (!record.confirmed) rows[name] = copy(record);
      return rows;
    },
    merchantEdits(scope) {
      return copy(read().merchantIntel?.[scope]?.ports ?? {});
    },
    saveMerchantEdits(scope, previous, ports, expiresAt, time) {
      return withFileLock(file, () => {
        const { store, entry } = forUpdate();
        const intel = entry.merchantIntel ??= {};
        if (!isDeepStrictEqual(intel[scope]?.ports ?? {}, previous)) return false;
        for (const [key, saved] of Object.entries(intel)) if (saved.expiresAt <= time) delete intel[key];
        if (Object.keys(ports).length) intel[scope] = { expiresAt, ports: copy(ports) };
        else delete intel[scope];
        persistStore(store);
        return true;
      });
    },
    resourceFieldHistory(scope) {
      return copy(read().fieldHistory?.[scope] ?? { revision: 0, owned: {}, lost: {} });
    },
    saveResourceFieldHistory(scope, history) {
      if (!/^\d+:\d+$/.test(scope)) throw Error('资源田记录缺少区服或角色身份');
      return withFileLock(file, () => {
        const { store, entry } = forUpdate();
        if ((entry.fieldHistory?.[scope]?.revision ?? 0) !== history.revision) return false;
        entry.fieldHistory ??= {};
        entry.fieldHistory[scope] = { ...copy(history), revision: history.revision + 1 };
        persistStore(store);
        return true;
      });
    },
    reservationTime(uniqueKey) {
      const entry = read();
      return entry.pending[entry.keys[uniqueKey]?.id]?.at ?? null;
    },
    pendingCounters() {
      /** @type {Counters} */
      const totals = {};
      for (const { counters } of Object.values(read().pending)) {
        for (const [name, amount] of Object.entries(counters)) totals[name] = (totals[name] ?? 0) + amount;
        // 商船日预算独立，但待确认的货款仍占用实际余额。旧商船记录已含 diamonds。
        if (counters.guildShipDiamonds && counters.diamonds == null) totals.diamonds = (totals.diamonds ?? 0) + counters.guildShipDiamonds;
      }
      return totals;
    },
    resolveKey(uniqueKey, confirmed, details) {
      return withFileLock(file, () => {
        const { store, entry } = forUpdate();
        if (!Object.hasOwn(entry.keys, uniqueKey)) return;
        const record = { ...entry.keys[uniqueKey] };
        if (details !== undefined) {
          if (!plain(details)) throw new Error('任务记录内容不合法');
          record.details = copy(details);
        }
        if (confirmed) {
          const pending = entry.pending[record.id];
          if (pending) {
            if ((pending.day ?? entry.day) === entry.day) for (const [name, amount] of Object.entries(pending.counters)) entry.confirmed[name] = Number(entry.confirmed[name] ?? 0) + amount;
            delete entry.pending[record.id];
          }
          record.confirmed = true;
        } else record.expired = true;
        if (!Object.hasOwn(entry.pending, record.id) && entry.attempts) delete entry.attempts[record.id];
        entry.keys[uniqueKey] = record;
        persistStore(store);
      });
    },
    expirePirateDispatch(uniqueKey, expected, details) {
      return withFileLock(file, () => {
        const { store, entry } = forUpdate();
        const record = { ...entry.keys[uniqueKey] };
        if (!record || record.expired || !isDeepStrictEqual(record, expected) ||
            details.kind !== 'pirateFirst' || details.outcome !== 'timedOut' || details.active !== false) return false;
        record.details = details;
        record.expired = true;
        entry.keys[uniqueKey] = record;
        // 保留预留时记下的用量及已确认消费，归队后的新库存无需再扣这笔未决汽油。
        delete entry.pending[record.id];
        if (entry.attempts) delete entry.attempts[record.id];
        persistStore(store);
        return true;
      });
    },
    retireUnknownKey(uniqueKey, expected, { releaseSlot = false } = {}) {
      return withFileLock(file, () => {
        const { store, entry } = forUpdate();
        const record = entry.keys[uniqueKey];
        if (!record || record.confirmed || record.expired || !isDeepStrictEqual(record, expected)) return false;
        const reservation = entry.pending[record.id];
        if (reservation && reservation.uniqueKey !== uniqueKey) throw new Error('待确认操作与额度预留不一致');
        // 一次性目标保留防重键，可复用的舰队槽位与对应预留一起释放。保留当日尝试用量。
        if (releaseSlot) delete entry.keys[uniqueKey];
        else record.expired = true;
        delete entry.pending[record.id];
        if (entry.attempts) delete entry.attempts[record.id];
        persistStore(store);
        return true;
      });
    },
    failGuildAidGift(uniqueKey, expected, dailyLimit = false) {
      return withFileLock(file, () => {
        const { store, entry } = forUpdate();
        const record = entry.keys[uniqueKey];
        if (record?.details?.kind !== 'guildAidGift' || record.confirmed || record.details.outcome === 'failed' ||
            !isDeepStrictEqual(record, expected)) return false;
        const reservation = entry.pending[record.id];
        if (reservation && reservation.uniqueKey !== uniqueKey) throw new Error('赠送预留与求助编号不一致');
        const day = reservation?.day ?? record.details.day ?? (reservation ? entry.day : null);
        if (day === entry.day) {
          const used = entry.counters.guildAidGifts ?? 0;
          entry.counters.guildAidGifts = Math.max(entry.confirmed.guildAidGifts ?? 0, used - (reservation?.counters.guildAidGifts ?? 1));
        }
        delete entry.pending[record.id];
        if (entry.attempts) delete entry.attempts[record.id];
        if (dailyLimit) {
          const details = { kind: 'guildAidGiftLimit', worldId: record.details.worldId, playerId: record.details.playerId, day };
          entry.keys[guildAidGiftLimitKey(details)] ??= { id: crypto.randomUUID(), confirmed: true, details };
          delete entry.keys[uniqueKey];
        } else {
          entry.keys[uniqueKey] = { ...record, expired: true, details: { ...record.details, outcome: 'failed' } };
        }
        persistStore(store);
        return true;
      });
    },
    reserve(counters, limits = {}, minimums = {}, { uniqueKey = null, details = null, paidGold, pirateRun, readyToSend = false } = {}) {
      const ticket = withFileLock(file, () => {
        const { store, entry } = forUpdate();
        if (uniqueKey !== null) {
          if (typeof uniqueKey !== 'string' || !/^[A-Za-z0-9:_-]{1,160}$/.test(uniqueKey) || ['__proto__', 'constructor', 'prototype'].includes(uniqueKey)) throw new Error('派遣记录标识不合法');
          if (Object.hasOwn(entry.keys, uniqueKey)) throw new Error('该目标已有派遣记录，已阻止重复发送');
        }
        if (details !== null && (!uniqueKey || !plain(details))) throw new Error('任务记录内容不合法');
        if (counters.goldPaidTimes > 0 && hasPendingPaidGold(entry)) throw new Error('上一笔付费点金待确认，等待下轮检查');
        /** @type {PaidGoldReservation | undefined} */
        let goldReservation;
        if (paidGold) {
          const { paidBefore, resetTime, account } = paidGold;
          const expectedPaidTimes = paidBefore + counters.goldPaidTimes;
          if (uniqueKey || !Number.isSafeInteger(paidBefore) || paidBefore < 0 || paidBefore !== minimums.goldPaidTimes ||
              !Number.isSafeInteger(counters.goldPaidTimes) || counters.goldPaidTimes <= 0 || !Number.isSafeInteger(expectedPaidTimes) ||
              (resetTime !== undefined && (!Number.isSafeInteger(resetTime) || resetTime < 0)) ||
              (account !== null && (typeof account !== 'string' || !account.length))) throw new Error('付费点金次数或账号基准不合法');
          if ((entry.counters.goldPaidTimes ?? 0) > paidBefore) throw new Error('付费点金次数已变化，等待按最新次数重新规划');
          goldReservation = { expectedPaidTimes, account, ...(resetTime !== undefined ? { resetTime } : {}), rewardReceived: false };
        }
        for (const [name, amount] of Object.entries(counters)) {
          if (!/^[A-Za-z][A-Za-z0-9_]{0,50}$/.test(name) || ['constructor', 'prototype', '__proto__'].includes(name) || !Number.isSafeInteger(amount) || amount < 0) throw new Error('消费计数不合法');
          const used = Math.max(Number(entry.counters[name] ?? 0), Number(minimums[name] ?? 0));
          if (!Number.isSafeInteger(used) || used < 0) throw new Error('历史消费计数不合法，已停止消费动作');
          if (limits[name] != null && used + amount > limits[name]) throw new Error(`达到今日上限：${({ diamonds: '钻石', residentOrders: '居民订单', cargoLoads: '贸易港装货', museumGuides: '探险指南', goldPaidTimes: '付费点金次数', treasureDispatches: '巨轮出征次数' })[name] ?? name}`);
        }
        const id = crypto.randomUUID(), at = now();
        if (pirateRun) {
          checkPirateRevision(entry, pirateRun);
          if (!uniqueKey || !pirateRun.progress.active || pirateRun.progress.active.key !== uniqueKey)
            throw new Error('海盗首杀进度缺少对应派遣');
        }
        for (const [name, amount] of Object.entries(counters)) entry.counters[name] = Math.max(Number(entry.counters[name] ?? 0), Number(minimums[name] ?? 0)) + amount;
        entry.pending[id] = { at, day: entry.day, counters: copy(counters), ...(uniqueKey ? { uniqueKey } : {}),
          ...(goldReservation ? { paidGold: goldReservation } : {}) };
        if (uniqueKey) entry.keys[uniqueKey] = { id, confirmed: false, ...(details ? { details: copy(details) } : {}) };
        entry.attempts ??= {};
        // 专用快速路径可在预留时直接标记为即将发送，省去紧随其后的两次全量落盘。
        // 若进程在此后、真正发送前退出，恢复按结果未知保守处理，不会当作未发送重试。
        entry.attempts[id] = { phase: readyToSend ? 'dispatching' : 'reserved', tracked: readyToSend, at,
          ...(readyToSend ? { sentAt: at } : {}), owner: currentOwner.id, pid: currentOwner.pid };
        if (pirateRun) {
          const runs = entry.pirateRuns ??= {};
          entry.pending[id].pirateRollback = {world: pirateRun.world, previous: runs[pirateRun.world]};
          runs[pirateRun.world] = {...pirateRun.progress, active: {...pirateRun.progress.active, id}, revision: pirateRun.revision + 1};
        }
        persistStore(store);
        return { id, day: entry.day };
      });
      ticketLedgers.set(ticket, api);
      return ticket;
    },
    markPaidGoldReward(ticket) {
      return withFileLock(file, () => {
        const { store, entry } = forUpdate();
        const pending = entry.pending[ticket.id]?.paidGold;
        if (!pending || ticket.day !== entry.day) return false;
        if (!pending.rewardReceived) {
          pending.rewardReceived = true;
          persistStore(store);
        }
        return true;
      });
    },
    reconcilePaidGold(info, account = null) {
      const paidTimes = info?.paidTimes;
      if (paidTimes === undefined || !Number.isSafeInteger(paidTimes) || paidTimes < 1) return false;
      return withFileLock(file, () => {
        const { store, entry } = forUpdate();
        for (const [id, reservation] of Object.entries(entry.pending)) {
          const gold = reservation.paidGold;
          if (reservation.day !== entry.day || gold?.rewardReceived !== true || gold.account !== account ||
              (gold.resetTime !== undefined && gold.resetTime !== info?.resetTime) ||
              !Number.isSafeInteger(gold.expectedPaidTimes) || gold.expectedPaidTimes < 1 || paidTimes < gold.expectedPaidTimes) continue;
          confirmReservation(entry, id, entry.day);
          persistStore(store);
          return true;
        }
        return false;
      });
    },
    updateKeyDetails(uniqueKey, details, expected) {
      return withFileLock(file, () => {
        if (!plain(details)) throw new Error('任务记录内容不合法');
        const { store, entry } = forUpdate();
        if (expected && !isDeepStrictEqual(entry.keys[uniqueKey], expected)) return false;
        if (!Object.hasOwn(entry.keys, uniqueKey)) throw new Error('任务记录已不存在');
        entry.keys[uniqueKey] = { ...entry.keys[uniqueKey], details: copy(details) };
        persistStore(store);
        return true;
      });
    },
    releaseCompletedKey(uniqueKey, expected) {
      return withFileLock(file, () => {
        const { store, entry } = forUpdate();
        const record = Object.hasOwn(entry.keys, uniqueKey) ? entry.keys[uniqueKey] : null;
        if (!record) return;
        if (expected && !isDeepStrictEqual(record, expected)) throw new Error('派遣记录已变化，请重新检查');
        const timedOut = record.expired && record.details?.kind === 'pirateFirst' && record.details.outcome === 'timedOut';
        if ((!record.confirmed && !timedOut) || Object.hasOwn(entry.pending, record.id)) throw new Error('待确认任务不可释放');
        // 手动挑战也能重用战败目标；保留尚未由自动推进计入的那次战果。
        if (record.details?.kind === 'pirateFirst' && record.details.outcome === 'lost') {
          const run = entry.pirateRuns?.[String(record.details.world)];
          if (run?.active?.id === record.id && run.active.result !== 'lost') {
            run.active.result = 'lost';
            run.active.failureLimit = record.details.failureLimit;
            run.revision++;
          }
        }
        delete entry.keys[uniqueKey];
        persistStore(store);
      });
    },
    archiveManualForge(records) {
      return withFileLock(file, () => {
        if (!plain(records)) throw new Error('锻造交接记录不合法');
        const { store, entry } = forUpdate();
        const archived = [];
        let released = 0;
        for (const [uniqueKey, expected] of Object.entries(records)) {
          if (!/^forge(?:Claim)?:\d+:[1-9]\d*(?::[1-9]\d*)?$/.test(uniqueKey) || !plain(expected)
            || JSON.stringify(entry.keys[uniqueKey]) !== JSON.stringify(expected)) {
            throw new Error('同步期间锻造记录已变化，请重新同步');
          }
          const record = entry.keys[uniqueKey];
          const reservation = entry.pending[record.id];
          const alreadyArchived = !record.confirmed && record.expired === true;
          if (record.confirmed ? Boolean(reservation)
            : alreadyArchived ? Boolean(reservation) && reservation.uniqueKey !== uniqueKey
              : !reservation || reservation.uniqueKey !== uniqueKey) {
            throw new Error('锻造记录与用量预留不一致，保留原记录');
          }
          if (!record.confirmed && Object.hasOwn(entry.keys, 'forgeHistory:' + record.id)) {
            throw new Error('锻造历史记录已存在，请重新同步');
          }
        }
        // A manual handoff establishes a fresh inventory baseline. Preserve
        // unknown expenditure without keeping its old factory lock active.
        for (const uniqueKey of Object.keys(records)) {
          const record = entry.keys[uniqueKey];
          if (record.confirmed) released++;
          else {
            const archiveKey = 'forgeHistory:' + record.id;
            entry.keys[archiveKey] = { ...record, details: { ...record.details,
              archivedFrom: uniqueKey, disposition: 'manual-handoff-sync', archivedAt: now() } };
            if (record.expired === true) {
              // 顶号自动归档已经释放了这次未知操作的待确认占用。
              delete entry.pending[record.id];
              if (entry.attempts) delete entry.attempts[record.id];
            } else entry.pending[record.id].uniqueKey = archiveKey;
            archived.push(archiveKey);
          }
          delete entry.keys[uniqueKey];
        }
        if (released || archived.length) persistStore(store);
        return { released, archived };
      });
    },
    confirm(ticket, details) {
      if (!ticket) return;
      return withFileLock(file, () => {
        const { store, entry } = forUpdate();
        if (entry.keys['forgeHistory:' + ticket.id]?.details?.disposition === 'manual-handoff-sync') return;
        if (details !== undefined && !plain(details)) throw new Error('操作确认补充记录不合法');
        if (!Object.hasOwn(entry.pending, ticket.id)) {
          const record = Object.values(entry.keys).find(value => value.id === ticket.id);
          if (record && !record.confirmed) {
            if (closedUnknownGuildAidGift(record)) {
              if (ticket.day === entry.day) {
                if (record.details?.outcome === 'failed') entry.counters.guildAidGifts = (entry.counters.guildAidGifts ?? 0) + 1;
                entry.confirmed.guildAidGifts = (entry.confirmed.guildAidGifts ?? 0) + 1;
              }
              if (record.details) delete record.details.outcome;
              delete record.expired;
            }
            if (details) record.details = { ...record.details, ...details };
            record.confirmed = true;
            if (entry.attempts) delete entry.attempts[ticket.id];
            persistStore(store);
          } else if (entry.attempts && Object.hasOwn(entry.attempts, ticket.id)) {
            delete entry.attempts[ticket.id];
            persistStore(store);
          }
          return;
        }
        const uniqueKey = entry.pending[ticket.id]?.uniqueKey;
        if (details && uniqueKey && entry.keys[uniqueKey]?.id === ticket.id) {
          entry.keys[uniqueKey] = { ...entry.keys[uniqueKey], details: { ...entry.keys[uniqueKey].details, ...details } };
        }
        confirmReservation(entry, ticket.id, ticket.day);
        persistStore(store);
      });
    },
    cancel(ticket) {
      if (!ticket) return;
      return withFileLock(file, () => {
        const { store, entry } = forUpdate();
        if (entry.keys['forgeHistory:' + ticket.id]?.details?.disposition === 'manual-handoff-sync') return;
        const hadAttempt = Boolean(entry.attempts && Object.hasOwn(entry.attempts, ticket.id));
        if (!cancelReservation(entry, ticket.id, ticket.day)) {
          const uniqueKey = Object.keys(entry.keys).find(value => entry.keys[value].id === ticket.id);
          // A delayed rejection cannot undo a confirmation committed elsewhere.
          // Confirmed keys are released explicitly through releaseCompletedKey.
          if (uniqueKey && !entry.keys[uniqueKey].confirmed && !closedUnknownGuildAidGift(entry.keys[uniqueKey])) {
            delete entry.keys[uniqueKey];
            if (entry.attempts) delete entry.attempts[ticket.id];
            persistStore(store);
            return;
          }
          if (entry.attempts) delete entry.attempts[ticket.id];
          if (hadAttempt) persistStore(store);
          return;
        }
        persistStore(store);
      });
    },
    markDispatching(ticket) {
      if (!ticket || typeof ticket.id !== 'string') return false;
      return withFileLock(file, () => {
        const { store, entry } = forUpdate();
        const attempt = entry.attempts?.[ticket.id];
        if (!attempt) return false;
        if (attempt.phase === 'dispatching') return true;
        if (attempt.phase !== 'reserved' || !Object.hasOwn(entry.pending, ticket.id)) return false;
        attempt.phase = 'dispatching';
        attempt.tracked = true;
        attempt.sentAt = now();
        persistStore(store);
        return true;
      });
    },
    markTracked(ticket) {
      if (!ticket || typeof ticket.id !== 'string') return false;
      return withFileLock(file, () => {
        const { store, entry } = forUpdate();
        const attempt = entry.attempts?.[ticket.id];
        if (!attempt) return false;
        if (attempt.tracked === true) return true;
        attempt.tracked = true;
        persistStore(store);
        return true;
      });
    },
    /** @param {{alive?: (attempt: Attempt, owner: {id: string, pid: number}) => boolean}} [options] */
    discardUnsentFromDeadOwners(options = {}) {
      const alive = options?.alive;
      return withFileLock(file, () => {
        const { store, entry } = forUpdate();
        let cancelled = 0, changed = false;
        const attempts = entry.attempts ?? {};
        for (const [id, attempt] of Object.entries(attempts)) {
          if (attempt.phase !== 'reserved' || attempt.tracked !== true || attempt.owner === currentOwner.id) continue;
          const ownerAlive = typeof alive === 'function' ? alive(attempt, currentOwner) : pidAlive(attempt.pid);
          if (ownerAlive) continue;
          const reservation = entry.pending?.[id];
          if (!reservation) {
            delete attempts[id];
            changed = true;
            continue;
          }
          const label = recoveryLabel(reservation.uniqueKey ? entry.keys[reservation.uniqueKey] : undefined, reservation);
          const phase = attempt.phase;
          const counters = copy(reservation.counters);
          cancelReservation(entry, id, reservation.day);
          rememberRecovery(entry, { action: 'startup-unsent', id, key: reservation.uniqueKey ?? null, label,
            phase, at: now(), counters, reason: '上次进程退出，记录仍处于发送前预留阶段' });
          cancelled++;
          changed = true;
        }
        if (changed) persistStore(store);
        return cancelled;
      });
    },
    recoveryView() {
      const entry = read();
      const items = unresolvedRows(entry).map(row => {
        const details = row.record?.details;
        const observedAt = row.attempt?.at ?? row.reservation?.at ?? null;
        return { id: row.id, key: row.key, token: recoveryToken(row),
          label: recoveryLabel(row.record ?? undefined, row.reservation ?? undefined),
          kind: typeof details?.kind === 'string' ? details.kind : null,
          phase: row.attempt?.tracked === true ? row.attempt.phase : 'legacy',
          at: Number.isFinite(observedAt) ? observedAt : null,
          counters: copy(row.reservation?.counters ?? {}), hasPending: Boolean(row.reservation), hasKey: Boolean(row.record) };
      }).sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
      return { day: entry.day, total: items.length, items };
    },
    /** @param {string} id @param {{token: string, action: 'archive'|'not-executed'|'cancel-unsent', reason?: string}} options */
    resolveUncertain(id, options) {
      const { token, action, reason = '' } = options ?? {};
      if (typeof id !== 'string' || !id || typeof token !== 'string' || !token
        || !['archive', 'not-executed', 'cancel-unsent'].includes(action)) throw new Error('待确认记录参数无效');
      const note = typeof reason === 'string' ? reason.trim().slice(0, 200) : '';
      return withFileLock(file, () => {
        const { store, entry } = forUpdate();
        const row = unresolvedRows(entry).find(item => item.id === id);
        if (!row) throw new Error('待确认记录不存在或已处理，请刷新列表');
        if (recoveryToken(row) !== token) throw new Error('待确认记录已变化，请刷新后再核对');
        const label = recoveryLabel(row.record ?? undefined, row.reservation ?? undefined);
        const phase = row.attempt?.tracked === true ? row.attempt.phase : 'legacy';
        const counters = copy(row.reservation?.counters ?? {});
        if (action === 'cancel-unsent') {
          if (phase !== 'reserved' || !row.reservation) throw new Error('该记录已进入发送阶段，不能按未发送取消');
          cancelReservation(entry, id, row.reservation.day ?? entry.day);
        } else if (action === 'not-executed') {
          if (row.reservation) cancelReservation(entry, id, row.reservation.day ?? entry.day);
          else if (row.key && entry.keys[row.key]?.id === id) {
            delete entry.keys[row.key];
            if (entry.attempts) delete entry.attempts[id];
          }
        } else {
          archiveUncertainRow(entry, row, { kind: 'manual-unknown', reason: note, at: now() });
          persistStore(store);
          return { id, action, label };
        }
        rememberRecovery(entry, { action, id, key: row.key, label, phase, at: now(), counters,
          ...(note ? { reason: note } : {}) });
        persistStore(store);
        return { id, action, label };
      });
    },
    archiveUncertain(reason = '') {
      const note = typeof reason === 'string' ? reason.trim().slice(0, 200) : '';
      return withFileLock(file, () => {
        const { store, entry } = forUpdate();
        const rows = unresolvedRows(entry);
        if (!rows.length) return { archived: 0, items: [] };
        const at = now();
        const items = rows.map(row => archiveUncertainRow(entry, row, { kind: 'auto-unknown', reason: note, at }));
        persistStore(store);
        return { archived: items.length, items };
      });
    },
  };
  return api;
}
