import { natural, positive, table } from './activity-actions.mjs';
import { toNumber } from './client.mjs';
import { planHomelandMerges, sortHomelandOrders } from './homeland-merge.mjs';
import { planHomelandProduction } from './homeland-production.mjs';

// A limited order is approved only when every positive-weight production outcome
// can be completed within the same stamina budget. This module is deliberately
// pure: it never sends game requests and never persists a budget reservation.
export const HOMELAND_LIMITED_LIMITS = {
  maxNodes: 1200, maxMilliseconds: 120, maxSteps: 50, maxProductions: 10,
  mergeLimits: { maxExpanded: 1200, maxStates: 3000, maxMilliseconds: 25 },
};

function requirements(order) {
  const needs = new Map();
  for (const row of order.reqs) needs.set(row.pieceCfgId, (needs.get(row.pieceCfgId) ?? 0) + row.count);
  return needs;
}
function ready(order, state) {
  const stock = new Map();
  for (const cell of state.cells) if (cell.state === 2 && cell.piece)
    stock.set(cell.piece.id, (stock.get(cell.piece.id) ?? 0) + 1);
  return [...requirements(order)].every(([id, num]) => (stock.get(id) ?? 0) >= num);
}
const expiryOf = order => order?.expireTs == null ? 0 : toNumber(order.expireTs);
function expired(order, state) {
  const expiry = expiryOf(order);
  return expiry > 0 && expiry <= state.now;
}
function nextUid(state) {
  return state.nextUid + 1;
}
function cloneState(state) {
  const cells = state.cells.map(cell => ({ cellId: cell.cellId, state: cell.state,
    piece: cell.piece ? { ...cell.piece } : null }));
  const warehouse = state.warehouse.map(piece => ({ ...piece }));
  const emptyCells = cells.filter(cell => cell.state === 2 && !cell.piece).length;
  return { ...state, cells, warehouse, emptyCells };
}
function newPiece(id, uid, byId, producers) {
  const cfg = producers.get(id);
  return { uid, id, produceLeft: byId.get(id)?.type === '生产器' && cfg ? (cfg.count > 0 ? cfg.count : -1) : 0, produceCdTs: 0 };
}
function stepSignature(step) {
  switch (step?.kind) {
    case 'mergeOrders': return { kind: 'mergeOrders', body: { fromCellId: step.from.cellId, toCellId: step.to.cellId } };
    case 'takeWarehouse': return { kind: 'takeWarehouse', body: { pieceUid: step.piece.uid } };
    case 'warehouseBuffer': return { kind: 'warehouseBuffer', body: { cellId: step.piece.cellId } };
    case 'produceOrders': return { kind: 'produceOrders', body: { cellId: step.producer.cellId } };
    default: return null;
  }
}
function stateKey(state) {
  return JSON.stringify([state.now, state.emptyCells, state.warehouseCapacity,
    state.cells.map(cell => [cell.cellId, cell.state, cell.piece
      ? [cell.piece.uid, cell.piece.id, cell.piece.produceLeft, cell.piece.produceCdTs] : null]),
    state.warehouse.map(piece => [piece.uid, piece.id, piece.produceLeft, piece.produceCdTs])]);
}

// Returns the next action used by the same low-level planners as regular order
// preparation. Independent board unlocking and resource supplies are excluded:
// their outputs cannot be credited to this order's affordability proof.
function nextStep(config, state, order, mergeLimits) {
  if (ready(order, state)) return { next: { kind: 'submitOrders', body: { slot: order.slot } }, ready: true };
  const mergePlans = planHomelandMerges(config, state, { takeWarehouse: true, warehouseBuffer: true, searchLimits: mergeLimits });
  const mergePlan = mergePlans.find(row => row.slot === order.slot);
  const production = planHomelandProduction(config, state, mergePlans).find(row => row.slot === order.slot);
  const chosen = production ?? mergePlan;
  if (!chosen?.next) {
    const reason = chosen?.reason || '当前取料与保留规则下无法完成订单';
    return { next: null, reason, limited: mergePlan?.status === 'limited' || /检查上限/.test(reason) };
  }
  const signature = stepSignature(chosen.next);
  if (!signature) return { next: null, reason: '暂不支持该订单准备动作' };
  return { next: chosen.next, signature, cost: chosen.next.kind === 'produceOrders' ? chosen.next.staminaCost : 0 };
}

function mergeSuccessor(state, step, byId, producers) {
  const next = cloneState(state);
  const from = next.cells.find(cell => cell.cellId === step.from.cellId);
  const to = next.cells.find(cell => cell.cellId === step.to.cellId);
  if (!from || from.state !== 2 || !from.piece || !to || from === to
    || ![1, 2].includes(to.state) || to.piece?.id !== step.from.id) return null;
  from.piece = null;
  to.state = 2;
  to.piece = newPiece(step.nextId, nextUid(next), byId, producers);
  next.nextUid++;
  next.emptyCells = next.cells.filter(cell => cell.state === 2 && !cell.piece).length;
  return next;
}
function takeSuccessor(state, step) {
  const next = cloneState(state), index = next.warehouse.findIndex(piece => piece.uid === step.piece.uid);
  if (index < 0 || next.warehouse[index].id !== step.piece.id) return null;
  const piece = next.warehouse.splice(index, 1)[0];
  const cell = next.cells.find(cell => cell.state === 2 && !cell.piece);
  if (!cell) return null;
  cell.piece = piece;
  next.emptyCells--;
  return next;
}
function bufferSuccessor(state, step) {
  const next = cloneState(state), cell = next.cells.find(cell => cell.cellId === step.piece.cellId);
  if (!cell || cell.state !== 2 || cell.piece?.uid !== step.piece.uid || cell.piece?.id !== step.piece.id) return null;
  if (!positive(next.warehouseCapacity) || next.warehouse.length >= next.warehouseCapacity) return null;
  next.warehouse.push(cell.piece);
  cell.piece = null;
  next.emptyCells++;
  return next;
}
function deterministicSuccessor(state, step, byId, producers) {
  if (step.kind === 'mergeOrders') return mergeSuccessor(state, step, byId, producers);
  if (step.kind === 'takeWarehouse') return takeSuccessor(state, step);
  if (step.kind === 'warehouseBuffer') return bufferSuccessor(state, step);
  return null;
}

// Production is adversarial for affordability: every configured positive-weight
// output is a branch. Placement is symmetric, so one lowest-numbered original
// empty cell is enough; the branch still fails when no such cell exists.
function productionSuccessors(state, step, byId, producers) {
  const next = cloneState(state), producer = next.cells.find(cell => cell.cellId === step.producer.cellId);
  if (!producer || producer.state !== 2 || producer.piece?.uid !== step.producer.uid
    || producer.piece?.id !== step.producer.id || producer.piece.produceCdTs > next.now) return null;
  const empty = next.cells.find(cell => cell.state === 2 && !cell.piece && cell.cellId !== step.producer.cellId);
  if (!empty) return null;
  const outputs = [...new Set(step.outputs)];
  if (!outputs.length || outputs.some(id => !byId.has(id))) return null;
  const branches = [];
  for (const id of outputs) {
    const successor = cloneState(next);
    const source = successor.cells.find(cell => cell.cellId === step.producer.cellId);
    const piece = source.piece;
    if (step.count > 0 && piece.produceLeft === 1 && step.cd === 0) source.piece = null;
    else {
      piece.produceLeft = step.count > 0 ? Math.max(0, piece.produceLeft - 1) : piece.produceLeft;
      piece.produceCdTs = successor.now + step.cd;
    }
    const target = successor.cells.find(cell => cell.cellId === empty.cellId);
    target.piece = newPiece(id, nextUid(successor), byId, producers);
    successor.nextUid++;
    successor.emptyCells = successor.cells.filter(cell => cell.state === 2 && !cell.piece).length;
    branches.push(successor);
  }
  return branches;
}
function nextCooldown(state, order) {
  const expiry = expiryOf(order) > 0 ? expiryOf(order) : Infinity;
  const candidates = state.cells.filter(cell => cell.state === 2 && cell.piece && cell.piece.produceCdTs > state.now)
    .map(cell => cell.piece.produceCdTs).filter(at => at > state.now && at < expiry);
  return candidates.length ? Math.min(...candidates) : null;
}

// Bounded AND-OR search. A deterministic action has one successor; a production
// action is safe only if every output branch is safe, and its worst branch cost
// determines the required budget. Human choices are the existing planners'
// next-step choices, so unknown/unreachable means "do not start", never "try and
// hope the random result is favorable".
export function quoteHomelandOrder(config, state, order, options = {}) {
  const limits = { ...HOMELAND_LIMITED_LIMITS, ...options,
    mergeLimits: { ...HOMELAND_LIMITED_LIMITS.mergeLimits, ...(options.mergeLimits ?? {}) } };
  const byId = new Map(table(config, 'DualCombinePieceCfg').map(row => [row.pieceId, row]));
  const producers = new Map(table(config, 'DualCombineProduceCfg').map(row => [row.produceid, row]));
  const started = Date.now();
  let nodes = 0;
  const unknown = reason => ({ status: 'limited', reason });
  const impossible = reason => ({ status: 'unreachable', reason });
  function walk(current, stepsLeft, productionsLeft, path) {
    if (++nodes > limits.maxNodes || Date.now() - started > limits.maxMilliseconds)
      return unknown('规划达到检查上限');
    if (expired(order, current)) return impossible('订单已到期');
    if (ready(order, current)) {
      return { status: 'ok', cost: 0, first: { kind: 'submitOrders', body: { slot: order.slot } } };
    }
    if (stepsLeft <= 0) return unknown('规划步骤达到检查上限');
    const key = stateKey(current);
    if (path.has(key)) return impossible('规划出现循环');
    path.add(key);
    try {
      let step;
      try {
        step = nextStep(config, current, order, limits.mergeLimits);
      } catch (error) {
        return unknown('规划读取失败：' + (error?.message || error));
      }
      if (!step.next) {
        if (step.limited) return unknown(step.reason);
        const at = nextCooldown(current, order);
        if (at !== null) {
          const waited = cloneState(current);
          waited.now = at;
          const result = walk(waited, stepsLeft - 1, productionsLeft, path);
          return result.status === 'ok'
            ? { ...result, first: { kind: 'wait', until: at } } : result;
        }
        return impossible(step.reason || '当前没有可执行的订单准备动作');
      }
      if (step.ready) {
        return { status: 'ok', cost: 0, first: { kind: 'submitOrders', body: { slot: order.slot } } };
      }
      if (step.next.kind === 'produceOrders') {
        if (productionsLeft <= 0) return unknown('生产规划达到检查上限');
        const cost = step.next.staminaCost;
        if (!natural(cost) || !Array.isArray(step.next.outputs) || !step.next.outputs.length)
          return unknown('生产配置未完整同步');
        const branches = productionSuccessors(current, step.next, byId, producers);
        if (!branches) return impossible('生产输出没有可用的空格或配置无效');
        let worst = 0, firstUnknown = null;
        for (const branch of branches) {
          const result = walk(branch, stepsLeft - 1, productionsLeft - 1, new Set(path));
          if (result.status === 'limited') firstUnknown ??= result.reason;
          if (result.status === 'unreachable') return impossible(result.reason);
          if (result.status !== 'ok') { firstUnknown ??= result.reason; continue; }
          worst = Math.max(worst, result.cost);
        }
        if (firstUnknown) return unknown(firstUnknown);
        return { status: 'ok', cost: cost + worst, first: step.signature };
      }
      const successor = deterministicSuccessor(current, step.next, byId, producers);
      if (!successor) return impossible('订单准备动作的棋子状态已变化');
      const result = walk(successor, stepsLeft - 1, productionsLeft, path);
      return result.status === 'ok' ? { ...result, first: step.signature } : result;
    } finally {
      path.delete(key);
    }
  }
  let copied;
  try {
    copied = cloneState(state);
    copied.nextUid = Math.max(0, ...[...copied.cells.flatMap(cell => cell.piece ? [cell.piece.uid] : []),
      ...copied.warehouse.map(piece => piece.uid)].map(Number).filter(Number.isFinite));
    // The proof compares against the caller's budget. Do not let the heuristic
    // planner exclude an expensive producer because the snapshot balance is low.
    copied.stamina = Number.MAX_SAFE_INTEGER;
  } catch {
    return { status: 'limited', reason: '棋盘状态无法用于预算计算', requiredStamina: null };
  }
  let result;
  try {
    result = walk(copied, limits.maxSteps, limits.maxProductions, new Set());
  } catch (error) {
    result = { status: 'limited', reason: '预算计算失败：' + (error?.message || error) };
  }
  if (result.status === 'ok') return { status: 'affordable', requiredStamina: result.cost,
    first: result.first, reason: '' };
  return { status: result.status, requiredStamina: null, first: null,
    reason: result.reason || (result.status === 'unreachable' ? '现有物资和当前体力无法完成订单' : '无法证明体力足够') };
}

export const liveLimitedOrders = (state, now = state.now, preferBasketOrders = false) => sortHomelandOrders(state.orders, preferBasketOrders).filter(order =>
  order.orderType === 1 && !(expiryOf(order) > 0 && expiryOf(order) <= now));
