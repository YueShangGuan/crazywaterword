// 2026 双旦活动（festival:20261201）免费领取任务。
// 活动状态只由登录/重连的 SCAllActivity.festivalActivities 下发。
export const DOUBLE_DAN_TYPE = '双旦活动';

export const doubleDanTaskKeys = Object.freeze([
  'doubleDanSign', 'doubleDanActive', 'doubleDanDeal', 'doubleDanKoi', 'doubleDanParty', 'doubleDanPartyPass', 'doubleDanWish',
  'doubleDanMakeWish', 'doubleDanPlant',
  'doubleDanMakeFood', 'doubleDanFeastPack', 'doubleDanFoodPass', 'doubleDanFoodScore', 'doubleDanFeastDeal', 'doubleDanFoodAid',
]);

// 「圣诞狂欢·种袜得礼」是 limitTimeItem 的活动作物，不是 SubActivityType。
export const STOCKING_LIMIT_TYPE = '2026双旦活动';
export const STOCKING_CROP_ID = '活动26双旦_圣诞袜';
export const STOCKING_SEED_ID = '活动26双旦_圣诞种子';

// 每个任务需要的子活动类型；同一任务可任选一组（与 activity-availability 的 alternatives 同形）。
export const doubleDanTaskAlternatives = Object.freeze({
  doubleDanSign: [[11]],
  doubleDanActive: [[11]],
  doubleDanDeal: [[6]],
  doubleDanKoi: [[20]],
  doubleDanParty: [[31]],
  doubleDanPartyPass: [[31]],
  doubleDanWish: [[10]],
  doubleDanMakeWish: [[19]],
  doubleDanMakeFood: [[21]],
  doubleDanFeastPack: [[10]],
  doubleDanFoodPass: [[21]],
  doubleDanFoodScore: [[21]],
  doubleDanFeastDeal: [[6]],
  doubleDanFoodAid: [[21]],
});

// 同一子活动类型分两个实例：圣诞狂欢=1，破浪迎新=2。未列出的任务不按实例过滤。
export const doubleDanTaskInstance = Object.freeze({
  doubleDanDeal: 1,
  doubleDanFeastDeal: 2,
  doubleDanWish: 1,
  doubleDanFeastPack: 2,
});

export const doubleDanTaskLabels = Object.freeze({
  doubleDanSign: '双旦活动每日签到',
  doubleDanActive: '双旦活动活跃值奖励',
  doubleDanDeal: '双旦活动每日特惠免费礼包',
  doubleDanKoi: '双旦活动每天领号码',
  doubleDanParty: '双旦圣诞派对奖励',
  doubleDanPartyPass: '双旦圣诞派对战令奖励',
  doubleDanWish: '双旦圣诞星愿每日礼包',
  doubleDanMakeWish: '双旦圣诞星愿自动许愿',
  doubleDanPlant: '双旦圣诞袜自动种植',
  doubleDanMakeFood: '双旦美食盛宴自动做菜',
  doubleDanFeastPack: '双旦超值礼包免费与广告礼包',
  doubleDanFoodPass: '双旦美食战令奖励',
  doubleDanFoodScore: '双旦美食积分奖励',
  doubleDanFeastDeal: '双旦破浪迎新每日特惠免费礼包',
  doubleDanFoodAid: '双旦美食食材互助',
});

// 活动页按三组折叠展示；任务仍共用双旦总开关，分组只影响界面。
export const doubleDanTaskGroups = Object.freeze([
  { key: 'carnival', label: '圣诞狂欢', taskKeys: [
    'doubleDanSign', 'doubleDanActive', 'doubleDanDeal', 'doubleDanKoi', 'doubleDanParty', 'doubleDanPartyPass', 'doubleDanPlant',
  ] },
  { key: 'newYear', label: '破浪迎新', taskKeys: [
    'doubleDanMakeFood', 'doubleDanFeastPack', 'doubleDanFoodPass', 'doubleDanFoodScore', 'doubleDanFeastDeal', 'doubleDanFoodAid',
  ] },
  { key: 'wish', label: '圣诞星愿', taskKeys: ['doubleDanWish', 'doubleDanMakeWish'] },
]);

// 美食食材互助允许操作的材料：YuanDanFoodCfg 中所有菜谱使用过的食材。
export function doubleDanFoodIngredientIds(config) {
  const rows = config?.tables?.YuanDanFoodCfg?.data;
  if (!Array.isArray(rows)) return [];
  const ids = new Set();
  for (const row of rows) {
    for (const [itemId] of row?.ingredients ?? []) {
      if (typeof itemId === 'string' && itemId) ids.add(itemId);
    }
  }
  return [...ids];
}

// 圣诞星愿许愿券的自动使用策略；排行目标与 ActivityRank 的 AR_DAILY_CAKE 名次对应。
export const doubleDanWishTargetLabels = Object.freeze({
  none: '不许愿',
  all: '全部使用',
  1: '排名第一',
  2: '排名前2',
  3: '排名前3',
  10: '排名前10',
  20: '排名前20',
  50: '排名前50',
  100: '排名前100',
});
export const doubleDanWishTargets = Object.freeze(['none', 'all', '1', '2', '3', '10', '20', '50', '100']);

// 美食盛宴做菜策略：daily 只做当日推荐菜；数字为目标名次，达到后当天停止做菜。
export const doubleDanFoodTargetLabels = Object.freeze({
  none: '不做菜',
  daily: '每天只做推荐菜品',
  1: '排名第一',
  2: '排名前2',
  3: '排名前3',
  10: '排名前10',
  20: '排名前20',
  50: '排名前50',
  100: '排名前100',
});
export const doubleDanFoodTargets = Object.freeze(['none', 'daily', '1', '2', '3', '10', '20', '50', '100']);
