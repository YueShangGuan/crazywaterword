// 可选的请求节奏随机化：让检查和单个写操作不必总在固定时刻、以固定节拍发生。
// 这里只产生时间偏移；是否可在偏置后的时间发送仍须由调用方重新读取并确认业务状态。

const clampPercent = value => Number.isSafeInteger(value) ? Math.max(0, Math.min(50, value)) : 0;
const sample = random => {
  const value = Number(random());
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.5;
};

// 0% 时严格返回原值，保证没有启用随机化的旧账号与原调度完全一致。
export function pacedIntervalMs(baseMs, jitterPercent = 0, random = Math.random) {
  if (!Number.isFinite(baseMs) || baseMs <= 0) return baseMs;
  const percent = clampPercent(jitterPercent);
  if (!percent) return Math.round(baseMs);
  return Math.max(1000, Math.round(baseMs * (1 + (percent / 100) * (sample(random) * 2 - 1))));
}

// 在 [0, maxSeconds] 内均匀取毫秒；0 秒时返回 0，不另外发计时器。
export function pacedActionDelayMs(maxSeconds = 0, random = Math.random) {
  if (!Number.isSafeInteger(maxSeconds) || maxSeconds <= 0) return 0;
  return Math.floor(sample(random) * maxSeconds * 1000);
}
