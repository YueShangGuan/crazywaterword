// 装备、徽章与补给共用的属性数值换算。数值全部来自配置表和游戏协议。
export const RATING_LETTERS = { 0: '', 1: 'C', 2: 'B', 3: 'A', 4: 'S' };
const rows = (config, table) => config?.tables?.[table]?.data ?? [];

export function attrTables(config) {
  const list = rows(config, 'AdditionAttrOverviewCfg');
  return {
    byEnhance: new Map(list.filter(row => row.enhanceAttr).map(row => [row.enhanceAttr, row])),
    byId: new Map(list.map(row => [row.id, row])),
  };
}

// protobufjs 的枚举同时保存「名字→数字」和「数字→名字」，这里取后者。
export function enhanceNames(protocol) {
  const source = protocol?.EnhanceAttr;
  const map = new Map();
  if (!source || typeof source !== 'object') return map;
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === 'number' && Number.isNaN(Number(key))) map.set(value, key);
  }
  return map;
}

export function computeAttrs(list, tables, names) {
  return (Array.isArray(list) ? list : []).map(entry => {
    const id = Number(entry?.attr ?? 0);
    const key = names.get(id) ?? '';
    const row = tables.byEnhance.get(key) ?? tables.byId.get(key);
    const type = row?.type ?? '数值';
    const value = Number(entry?.value ?? 0);
    const rating = Number(entry?.rating ?? 0);
    return {
      name: row?.name ?? '属性' + id,
      type,
      value,
      display: type === '百分比' ? (value * 100).toFixed(2) + '%' : String(Math.round(value * 100) / 100),
      rating,
      letter: RATING_LETTERS[rating] ?? '',
    };
  });
}

export function computeBase(row, level, kind, tables) {
  const base = Array.isArray(row?.baseAttrs) ? row.baseAttrs : [];
  const grow = Array.isArray(row?.growAttrs) ? row.growAttrs : [];
  return base.map((entry, index) => {
    const key = entry?.[0] ?? '';
    const meta = tables.byId.get(key);
    const type = meta?.type ?? '数值';
    const value = Number(entry?.[1] ?? 0) + Number(grow[index]?.[1] ?? 0) * Number(level ?? 0);
    // 徽章的基础值游戏里取整；装备和补给保留一位小数。
    const display = type === '百分比' ? (value * 100).toFixed(2) + '%'
      : kind === 'badge' ? String(Math.floor(value))
        : String(Math.round(value * 10) / 10);
    return { name: meta?.name ?? key, type, value, display };
  });
}

export const bestRating = attrs => attrs.reduce((best, attr) => (attr.rating > best ? attr.rating : best), 0);
