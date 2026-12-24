// 仓库属性筛选只匹配随机（额外）属性；基础属性由配置固定，不参与筛选。
export type InventoryAttr = { name: string };
export type InventoryAttrRow = { attrs: readonly InventoryAttr[] };

export function inventoryAttrFacets(
  rows: readonly InventoryAttrRow[],
): string[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    for (const item of row.attrs)
      counts.set(item.name, (counts.get(item.name) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"))
    .map(([name]) => name);
}

export function matchesInventoryAttr(
  row: InventoryAttrRow,
  name: string,
): boolean {
  return !name || row.attrs.some((item) => item.name === name);
}
