// 周期检查在跳过时按原因延后重试，避免长轮次里反复读取没有变化的状态。
// 返回的是等待毫秒数；推送、设置变化和跨日仍由调用方现有的失效/唤醒路径提前触发。
const MINUTE = 60_000;

// 等待 = base × 倍率，且不超过该原因的上限。用户配置的检查间隔仍是下限，
// 例如把间隔调长到 10 分钟后，材料不足不会因为倍率只有 5 倍而缩短等待。
export const SKIP_RETRY_RULES = Object.freeze({
  base: Object.freeze({ multiplier: 1, maxMs: 0 }),
  open: Object.freeze({ multiplier: 30, maxMs: 30 * MINUTE }),
  cap: Object.freeze({ multiplier: 15, maxMs: 30 * MINUTE }),
  queue: Object.freeze({ multiplier: 15, maxMs: 30 * MINUTE }),
  missing: Object.freeze({ multiplier: 5, maxMs: 5 * MINUTE }),
  idle: Object.freeze({ multiplier: 10, maxMs: 10 * MINUTE }),
  unknown: Object.freeze({ multiplier: 3, maxMs: 3 * MINUTE }),
});

// 这些状态很快会自行变化，或者已经在等待明确事件/推送，保持原检查间隔。
const KEEP_BASE = /下轮重试|下轮继续|下一轮|下一批|重新核对|等待本次连接|等待.*推送|航行中|等待.*到港|等待.*开市|提前停止派遣|停派时段|提前召回|活动窗口|活动时段/;
const OPEN = /尚未开放|未开放|活动已结束|活动结束|不在.*时间|尚未到.*时间|不属于当前赛季|请重新勾选|未选择/;
const CAP = /已达上限|已用完|次数已满|已满级|已集齐|全部通关|全部完成|已完成|均已领取|领取完毕|上限/;
const QUEUE = /队列已满|船位已满|已满仓|满仓/;
const MISSING = /材料不足|材料.*不足|缺少|不足|库存|未同步|待确认|未确认|尚未核对/;
const IDLE = /没有可|没有符合|没有空闲|没有允许|没有可用|没有.*目标|没有.*舰队|没有.*位置|暂无|当前没有|未满足|低于门槛|低于.*门槛/;

export function skipRetryKind(reason) {
  const text = String(reason ?? '').trim();
  if (!text) return 'base';
  if (KEEP_BASE.test(text)) return 'base';
  const kinds = [];
  if (OPEN.test(text)) kinds.push('open');
  if (CAP.test(text)) kinds.push('cap');
  if (QUEUE.test(text)) kinds.push('queue');
  if (MISSING.test(text)) kinds.push('missing');
  if (IDLE.test(text)) kinds.push('idle');
  if (!kinds.length) return 'unknown';
  // 同一段文本可能拼了多支舰队的跳过原因，按等待时间最短的一类处理。
  return ['base', 'unknown', 'missing', 'idle', 'cap', 'queue', 'open'].find(kind => kinds.includes(kind));
}

export function skipRetryDelayMs(entries, baseMs = MINUTE, { maxMs = Infinity } = {}) {
  const list = Array.isArray(entries) ? entries.filter(Boolean) : [];
  const base = Number.isFinite(baseMs) && baseMs > 0 ? baseMs : MINUTE;
  const limit = Number.isFinite(maxMs) && maxMs > 0 ? maxMs : Infinity;
  if (!list.length) return Math.min(base, limit);
  // 成功、失败或待确认都保持原节奏；只有本次检查全部是稳定的跳过结果才延后。
  if (list.some(entry => entry.pending || entry.status === 'pending'
    || entry.ok === true || (entry.ok === false && !entry.skipped))) return Math.min(base, limit);
  const skipped = list.filter(entry => entry.skipped === true);
  if (skipped.length !== list.length) return Math.min(base, limit);
  const reasons = skipped.map(entry => entry.reason ?? entry.error ?? '').filter(Boolean);
  if (!reasons.length) return Math.min(base, limit);
  let delay = Infinity;
  for (const reason of reasons) {
    const kind = skipRetryKind(reason);
    const rule = SKIP_RETRY_RULES[kind] ?? SKIP_RETRY_RULES.unknown;
    const own = kind === 'base' ? base : Math.max(base, Math.min(rule.maxMs, base * rule.multiplier));
    delay = Math.min(delay, own);
  }
  return Math.min(limit, Math.max(base, delay));
}
