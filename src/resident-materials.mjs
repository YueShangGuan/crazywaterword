export const residentMaterialReasons = {
  blockedMaterials: '包含不准消耗的材料',
  skipCrops: '订单含农作物或使用农作物的加工品',
  skipProduction: '可用库存不足，已设置跳过需生产的订单',
  skipTopTier: '订单含工厂能生产的最高级材料',
};

export function hasResidentMaterialRules(resident) {
  return !!(resident?.skipCrops || resident?.skipProduction || resident?.skipTopTier || resident?.blockedMaterials?.length);
}

export function cropRelatedMaterialIds(config, cropIds = config?.tables?.FarmlandPlantCfg?.data?.map(row => row.id)) {
  const related = new Set(cropIds);
  const recipes = config?.tables?.BuildingProduceCfg?.data ?? [];
  let previousSize;
  do {
    previousSize = related.size;
    for (const recipe of recipes) {
      if (recipe.costItem?.some(([id, num]) => num > 0 && related.has(id))) related.add(recipe.itemId);
    }
  } while (related.size !== previousSize);
  return related;
}

// 每个工厂按配方解锁等级取最高一档；同档并列的产物都算最高级。
export function factoryTopTierMaterialIds(config) {
  const recipes = (config?.tables?.BuildingProduceCfg?.data ?? [])
    .filter(recipe => typeof recipe?.buildType === 'string' && recipe.buildType
      && typeof recipe.itemId === 'string' && recipe.itemId)
    .map(recipe => {
      const level = Number(recipe.unlockLevel);
      return { buildType: recipe.buildType, itemId: recipe.itemId, level: Number.isFinite(level) ? level : 0 };
    });
  const highest = new Map();
  for (const recipe of recipes) highest.set(recipe.buildType, Math.max(highest.get(recipe.buildType) ?? -Infinity, recipe.level));
  return new Set(recipes.filter(recipe => recipe.level === highest.get(recipe.buildType)).map(recipe => recipe.itemId));
}

// available 只计算可支配的现货。整单命中任一项，其他材料也无需预留或排产。
export function residentMaterialRule(resident, requirements, cropRelatedIds, available, topTierIds) {
  if (!resident?.enabled) return null;
  if (requirements.some(item => resident.blockedMaterials?.includes(item.id))) return 'blockedMaterials';
  if (resident.skipCrops && requirements.some(item => cropRelatedIds.has(item.id))) return 'skipCrops';
  if (resident.skipProduction && available && requirements.some(item => available(item.id) < item.num)) return 'skipProduction';
  if (resident.skipTopTier && topTierIds && requirements.some(item => topTierIds.has(item.id))) return 'skipTopTier';
  return null;
}
