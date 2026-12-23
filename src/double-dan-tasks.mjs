// 2026 双旦活动（festival:20261201）免费领取任务。
// 活动状态只由登录/重连的 SCAllActivity.festivalActivities 下发。
export const DOUBLE_DAN_TYPE = '双旦活动';

export const doubleDanTaskKeys = Object.freeze([
  'doubleDanSign', 'doubleDanActive', 'doubleDanDeal', 'doubleDanKoi', 'doubleDanParty', 'doubleDanPartyPass', 'doubleDanWish', 'doubleDanPlant',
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
});

export const doubleDanTaskLabels = Object.freeze({
  doubleDanSign: '双旦活动每日签到',
  doubleDanActive: '双旦活动活跃值奖励',
  doubleDanDeal: '双旦活动每日特惠免费礼包',
  doubleDanKoi: '双旦活动每天领号码',
  doubleDanParty: '双旦圣诞派对奖励',
  doubleDanPartyPass: '双旦圣诞派对战令奖励',
  doubleDanWish: '双旦圣诞星愿每日礼包',
  doubleDanPlant: '双旦圣诞袜自动种植',
});
