import { randomUUID } from 'node:crypto';
import { emitDiagnostic } from './trace-log.mjs';
import { markTicketDispatching, markTicketTracked } from './usage-ledger.mjs';

const pending = new WeakMap();
const ticketIds = new WeakMap();

export function linkOperationResult(result, ticket) {
  const id = ticketIds.get(ticket);
  if (id && result && Object.isExtensible(result)) result.operationId = id;
  return result;
}

// 每客户端共用一个发送观察者，按预留顺序关联已提交到 socket 的写请求。
export function createOperationLog(client, { ticket, operationId = randomUUID(), dedupeKey = null, module = 'automation', request, label } = {}) {
  if (ticket && typeof ticket === 'object') ticketIds.set(ticket, operationId);
  const tracked = markTicketTracked(ticket);
  if (tracked === false) throw new Error('账本操作阶段绑定失败，已停止发送');
  const fields = { operationId, dedupeKey, module, request, label };
  let sent = false;
  let dispatched = false;
  let lastPhase;
  let settled = false;
  const operation = {
    operationId,
    request,
    get sent() { return sent; },
    get dispatched() { return dispatched; },
    markDispatching() {
      if (dispatched) return;
      const persisted = markTicketDispatching(ticket);
      if (persisted === false) throw new Error('发送前的账本预留已失效，已阻止写入');
      dispatched = true;
    },
    phase(phase, result, extra = {}) {
      if (settled) return;
      const signature = phase + ':' + result;
      if (signature === lastPhase) return;
      const recovered = phase === 'confirmed' && lastPhase === 'unknown:pending';
      lastPhase = signature;
      if (phase === 'sent') sent = true;
      settled = phase === 'confirmed' || phase === 'cancelled';
      emitDiagnostic(client, 'operation', { ...extra, ...fields, phase, result, ...(recovered ? { recovered } : {}) });
    },
    close() {
      const observer = pending.get(client);
      if (!observer) return;
      observer.operations.delete(operation);
      if (observer.operations.size) return;
      client.off?.('frame', observer.dispatchFrame);
      client.off?.('sent', observer.sentFrame);
      client.off?.('close', observer.close);
      client.off?.('state', observer.state);
      pending.delete(client);
    },
  };
  if (typeof client?.on === 'function') {
    if (!pending.has(client)) {
      const operations = new Set();
      const sentFrame = ({ dir, name, seq }) => {
        if (dir !== 'out') return;
        const next = [...operations].find(item => !item.sent && item.request === name);
        if (!next) return;
        // Some embedders and tests emit only 'sent'. Keep that path useful;
        // real clients emit 'frame' before socket.send so dispatch is already persisted.
        next.markDispatching();
        next.phase('sent', 'pending', { seq });
      };
      // client.send emits 'frame' immediately before socket.send. Persisting the
      // dispatching stage here closes the gap between reserve and actual write;
      // a ledger write failure throws from this listener and blocks the send.
      const dispatchFrame = ({ dir, name }) => {
        if (dir !== 'out') return;
        const next = [...operations].find(item => !item.dispatched && item.request === name);
        next?.markDispatching();
      };
      const close = () => {
        for (const item of [...operations]) {
          item.phase('unknown', 'pending', { reason: '连接已断开，等待业务核对' });
          item.close();
        }
      };
      const state = ({ state }) => {
        if (['STOPPED', 'CLOSED', 'FAILED', 'REJECTED'].includes(state)) close();
      };
      pending.set(client, { operations, sentFrame, dispatchFrame, close, state });
      client.on('frame', dispatchFrame);
      client.on('sent', sentFrame);
      client.on('close', close);
      client.on('state', state);
    }
    pending.get(client).operations.add(operation);
  }
  operation.phase('reserved', 'pending');
  return operation;
}
