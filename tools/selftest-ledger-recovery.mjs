// Ledger recovery only uses temporary files and synthetic reservations.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createUsageLedger, markTicketDispatching, markTicketTracked } from '../src/usage-ledger.mjs';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-ledger-recovery-'));
let passed = 0;
async function test(name, work) {
  await work();
  passed++;
  console.log('通过：' + name);
}
const file = name => path.join(directory, name + '.json');
const rawEntry = name => JSON.parse(fs.readFileSync(file(name), 'utf8')).accounts.account;
const owner = id => ({ id, pid: process.pid });

try {
  await test('预留只有写帧前标记后才是已发送，确认和取消会清理阶段元数据', async () => {
    const name = 'stages', ledger = createUsageLedger('account', { file: file(name), owner: owner('same') });
    const ticket = ledger.reserve({ diamonds: 3 }, {}, {}, { uniqueKey: 'test:reserved', details: { label: '测试消费', kind: 'test' } });
    assert.equal(markTicketTracked(ticket), true);
    assert.deepEqual(ledger.recoveryView().items.map(row => row.phase), ['reserved']);
    assert.equal(rawEntry(name).attempts[ticket.id].phase, 'reserved');
    assert.equal(markTicketDispatching(ticket), true);
    assert.equal(ledger.recoveryView().items[0].phase, 'dispatching');
    assert.equal(markTicketDispatching(ticket), true);
    ledger.confirm(ticket);
    assert.equal(rawEntry(name).attempts[ticket.id], undefined);
    assert.equal(ledger.keyRecords()['test:reserved'].confirmed, true);

    const cancelled = ledger.reserve({ diamonds: 2 }, {}, {}, { uniqueKey: 'test:cancelled' });
    ledger.cancel(cancelled);
    assert.equal(rawEntry(name).attempts[cancelled.id], undefined);
    assert.equal(ledger.keyRecords()['test:cancelled'], undefined);
    assert.equal(ledger.snapshot().counters.diamonds, 3);
  });

  await test('重启只取消已退出进程的发送前预留，已发送未知与旧版无阶段记录继续保留', async () => {
    const name = 'restart', previous = createUsageLedger('account', { file: file(name), owner: owner('old') });
    const unsent = previous.reserve({ diamonds: 1 }, {}, {}, { uniqueKey: 'test:unsent' });
    const sent = previous.reserve({ stamina: 2 }, {}, {}, { uniqueKey: 'test:unknown' });
    assert.equal(markTicketTracked(unsent), true);
    assert.equal(markTicketDispatching(sent), true);
    const untrackedOrphan = previous.reserve({ gold: 3 });
    assert.equal(markTicketTracked(untrackedOrphan), true);
    // These reservations are intentionally not bound to the write-frame observer:
    // they model direct-module and older-version callers that only have a reserve key.
    const legacy = previous.reserve({ stamina: 4 }, {}, {}, { uniqueKey: 'test:legacy' });
    const untracked = previous.reserve({ materials: 1 }, {}, {}, { uniqueKey: 'test:untracked' });

    const restarted = createUsageLedger('account', { file: file(name), owner: owner('new') });
    assert.equal(restarted.discardUnsentFromDeadOwners({ alive: () => true }), 0);
    assert.ok(restarted.recoveryView().items.some(row => row.id === unsent.id), '仍存活的旧进程预留不得清理');
    assert.equal(restarted.discardUnsentFromDeadOwners({ alive: () => false }), 2);
    assert.equal(restarted.hasKey('test:unsent'), false);
    assert.equal(restarted.hasKey('test:legacy'), true);
    assert.equal(restarted.hasKey('test:untracked'), true);
    assert.equal(restarted.keyRecords()['test:unknown'].confirmed, false);
    assert.equal(restarted.keyRecords()['test:unknown'].expired, undefined);
    assert.deepEqual(restarted.pendingCounters(), { stamina: 6, materials: 1 });
    assert.equal(restarted.snapshot().counters.stamina, 6, '未发送预留释放额度，已发送和未绑定写帧的记录保留占用');
    assert.deepEqual(restarted.recoveryView().items.map(row => row.phase).sort(), ['dispatching', 'legacy', 'legacy']);
    assert.equal(restarted.recoveryView().items.find(row => row.id === untracked.id).phase, 'legacy');
    const after = rawEntry(name);
    assert.equal(after.recoveryLog.filter(row => row.action === 'startup-unsent').length, 2);
  });

  await test('人工对账区分归档未知、确认未执行和取消明确未发送，且令牌阻止过期操作', async () => {
    const name = 'manual', ledger = createUsageLedger('account', { file: file(name), owner: owner('same') });
    const archive = ledger.reserve({ diamonds: 5 }, {}, {}, { uniqueKey: 'test:archive', details: { label: '归档测试' } });
    assert.equal(markTicketDispatching(archive), true);
    const archiveRow = ledger.recoveryView().items.find(row => row.id === archive.id);
    assert.throws(() => ledger.resolveUncertain(archive.id, { token: 'wrong', action: 'archive' }), /已变化/);
    ledger.resolveUncertain(archive.id, { token: archiveRow.token, action: 'archive', reason: '人工核对目标已失效' });
    const archived = ledger.keyRecords()['test:archive'];
    assert.equal(archived.confirmed, false);
    assert.equal(archived.expired, true);
    assert.equal(archived.resolution.kind, 'manual-unknown');
    assert.match(archived.resolution.reason, /目标已失效/);
    assert.deepEqual(ledger.pendingCounters(), {});
    assert.equal(ledger.snapshot().counters.diamonds, 5, '归档未知会保留保守消费计数');
    assert.throws(() => ledger.resolveUncertain(archive.id, { token: archiveRow.token, action: 'archive' }), /不存在或已处理/);

    const notExecuted = ledger.reserve({ diamonds: 4 }, {}, {}, { uniqueKey: 'test:not-executed', details: { label: '未执行测试' } });
    assert.equal(markTicketDispatching(notExecuted), true);
    const notExecutedRow = ledger.recoveryView().items.find(row => row.id === notExecuted.id);
    ledger.resolveUncertain(notExecuted.id, { token: notExecutedRow.token, action: 'not-executed' });
    assert.equal(ledger.hasKey('test:not-executed'), false);
    assert.equal(ledger.snapshot().counters.diamonds, 5, '人工确认未执行只退还该笔额度');
    assert.equal(ledger.pendingCounters().diamonds, undefined);

    const cancelUnsent = ledger.reserve({ stamina: 2 }, {}, {}, { uniqueKey: 'test:cancel-unsent' });
    assert.equal(markTicketTracked(cancelUnsent), true);
    const cancelRow = ledger.recoveryView().items.find(row => row.id === cancelUnsent.id);
    assert.equal(canCancelUnsent(cancelRow), true);
    ledger.resolveUncertain(cancelUnsent.id, { token: cancelRow.token, action: 'cancel-unsent' });
    assert.equal(ledger.hasKey('test:cancel-unsent'), false);
    assert.equal(ledger.snapshot().counters.stamina, 0);

    const orphan = ledger.reserve({ materials: 7 });
    assert.equal(markTicketDispatching(orphan), true);
    const orphanRow = ledger.recoveryView().items.find(row => row.id === orphan.id);
    assert.equal(orphanRow.key, null);
    ledger.resolveUncertain(orphan.id, { token: orphanRow.token, action: 'archive' });
    assert.equal(ledger.snapshot().counters.materials, 7);
    assert.deepEqual(ledger.pendingCounters(), {});
    assert.equal(rawEntry(name).recoveryLog.at(-1).action, 'archive');
    assert.equal(rawEntry(name).recoveryLog.length, 4);
  });

  await test('顶号批量归档所有待确认记录，保留未知、计数和防重键但清空占用', async () => {
    const name = 'auto-archive', ledger = createUsageLedger('account', { file: file(name), owner: owner('same') });
    const dispatched = ledger.reserve({ diamonds: 5 }, {}, {}, { uniqueKey: 'test:auto-dispatched', details: { label: '自动归档未知' } });
    const reserved = ledger.reserve({ stamina: 2 }, {}, {}, { uniqueKey: 'test:auto-reserved', details: { label: '自动归档预留' } });
    const legacy = ledger.reserve({ materials: 4 }, {}, {}, { uniqueKey: 'test:auto-legacy', details: { label: '自动归档旧记录' } });
    const orphan = ledger.reserve({ gems: 3 });
    assert.equal(markTicketDispatching(dispatched), true);
    assert.equal(markTicketTracked(reserved), true);
    assert.equal(markTicketDispatching(orphan), true);

    const result = ledger.archiveUncertain('账号被顶号，自动归档未知操作');
    assert.equal(result.archived, 4);
    assert.equal(ledger.recoveryView().total, 0);
    assert.deepEqual(ledger.pendingCounters(), {});
    assert.deepEqual(ledger.snapshot().counters, { diamonds: 5, stamina: 2, materials: 4, gems: 3 });
    for (const [key, label] of [
      ['test:auto-dispatched', '自动归档未知'],
      ['test:auto-reserved', '自动归档预留'],
      ['test:auto-legacy', '自动归档旧记录'],
    ]) {
      const record = ledger.keyRecords()[key];
      assert.equal(record.expired, true);
      assert.equal(record.confirmed, false);
      assert.equal(record.resolution.kind, 'auto-unknown');
      assert.equal(record.resolution.reason, '账号被顶号，自动归档未知操作');
      assert.equal(record.details.label, label, '防重记录和原任务详情继续保留');
    }
    const raw = rawEntry(name);
    assert.equal(raw.pending[orphan.id], undefined);
    assert.equal(raw.recoveryLog.filter(row => row.action === 'archive').length, 4);
    assert.equal(raw.recoveryLog.every(row => row.reason === '账号被顶号，自动归档未知操作'), true);
    assert.equal(ledger.archiveUncertain('再次触发').archived, 0);
    assert.equal(rawEntry(name).recoveryLog.length, 4);
  });

  await test('跨日后已发送的未知阶段仍可继续核对，发送前阶段元数据不会被换日丢掉', async () => {
    const name = 'rollover', start = Date.UTC(2026, 11, 17, 15, 58);
    let clock = start;
    const before = createUsageLedger('account', { file: file(name), owner: owner('same'), now: () => clock });
    const ticket = before.reserve({ stamina: 2 }, {}, {}, { uniqueKey: 'test:rollover', details: { label: '跨日测试' } });
    assert.equal(markTicketDispatching(ticket), true);
    clock += 24 * 60 * 60 * 1000;
    const after = createUsageLedger('account', { file: file(name), owner: owner('same'), now: () => clock });
    assert.deepEqual(after.snapshot().counters, {});
    assert.deepEqual(after.pendingCounters(), { stamina: 2 });
    const row = after.recoveryView().items.find(item => item.id === ticket.id);
    assert.equal(row.phase, 'dispatching');
    after.resolveUncertain(row.id, { token: row.token, action: 'archive' });
    assert.deepEqual(after.pendingCounters(), {});
    assert.equal(after.keyRecords()['test:rollover'].confirmed, false);
  });

  console.log(`账本安全恢复专项 ${passed}/${passed} 通过`);
} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}

function canCancelUnsent(row) {
  return row.phase === 'reserved';
}
