// 到港售罄只冷却当前刷新周期：记录来自本港实测库存，不预测下一次刷新。
import { natural, positive } from './activity-actions.mjs';

const scopeOf = event => 'merchant-stockout:' + event.startTime + ':' + event.period;
const keyOf = (event, cityId, refreshAt) => scopeOf(event) + ':' + cityId + ':' + refreshAt;

export function recordMerchantStockout(ledger, event, { cityId, refreshAt, until, observedAt, goodsIds } = {}) {
  if (!ledger || !positive(event?.startTime) || !natural(event?.period) || !positive(cityId) ||
    !natural(refreshAt) || !natural(until) || until <= refreshAt || !natural(observedAt) ||
    !Array.isArray(goodsIds) || !goodsIds.length || goodsIds.some(id => !positive(id))) return false;
  const key = keyOf(event, cityId, refreshAt), records = ledger.keyRecords();
  if (records[key]) return false;
  const details = { scope: scopeOf(event), cityId, refreshAt, until, observedAt,
    goodsIds: [...new Set(goodsIds)].sort((a, b) => a - b) };
  ledger.confirm(ledger.reserve({}, {}, {}, { uniqueKey: key, details }));
  return true;
}

export function merchantStockoutUntil(records, event, cityId, time) {
  if (!positive(event?.startTime) || !natural(event?.period) || !positive(cityId) || !natural(time)) return 0;
  const scope = scopeOf(event);
  let until = 0;
  for (const record of records ?? []) {
    const details = record?.details;
    if (!record?.confirmed || details?.scope !== scope || details.cityId !== cityId) continue;
    if (!positive(details.until) || details.until <= time || !natural(details.observedAt) || details.observedAt > time) continue;
    until = Math.max(until, details.until);
  }
  return until;
}
