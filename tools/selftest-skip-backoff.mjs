import assert from 'node:assert/strict';
import { skipRetryDelayMs, skipRetryKind } from '../src/skip-backoff.mjs';

let passed = 0;
function check(name, work) {
  work();
  passed++;
  console.log('通过：' + name);
}
const skip = reason => [{ skipped: true, reason }];
const MINUTE = 60_000;

check('没有结果、成功、失败或待确认时保持基础间隔', () => {
  assert.equal(skipRetryDelayMs([], MINUTE), MINUTE);
  assert.equal(skipRetryDelayMs([{ ok: true, label: '已完成' }], MINUTE), MINUTE);
  assert.equal(skipRetryDelayMs([{ ok: false, error: '读取失败' }], MINUTE), MINUTE);
  assert.equal(skipRetryDelayMs([{ skipped: true, pending: true, reason: '材料不足' }], MINUTE), MINUTE);
  assert.equal(skipRetryDelayMs([{ skipped: true, status: 'pending', reason: '材料不足' }], MINUTE), MINUTE);
  assert.equal(skipRetryDelayMs([{ ok: true }, { skipped: true, reason: '材料不足' }], MINUTE), MINUTE);
  assert.equal(skipRetryDelayMs([{ ok: false, skipped: true, reason: '材料不足' }], MINUTE), 5 * MINUTE);
});

for (const [reason, kind] of [
  ['海商王本期尚未开放', 'open'],
  ['联盟商船活动未开放', 'open'],
  ['第 410 关已战败 11 次，本期该关的 10 次重试已用完', 'cap'],
  ['当前战令达成档位均已领取', 'cap'],
  ['游戏商船队列已满（2/2）', 'queue'],
  ['保留其他订单材料后缺少：珍珠项链、深潜套装、壁挂闹钟', 'missing'],
  ['情报材料不足、未允许耗材或前次请求待确认', 'missing'],
  ['所选科技暂无可用升级或科技点不足', 'missing'],
  ['当前没有新的联盟福利礼包', 'idle'],
  ['没有可维修的空闲舰队（仅修理耐久低于 80% 的舰队）', 'idle'],
  ['当前没有符合矿级、安全名单、战力及次数限制的位置', 'idle'],
  ['橙船 #30：船长英雄星级条件未满足', 'idle'],
  ['已收到新的商船或联盟状态，重新核对船位', 'base'],
  ['第 2000 关连续战败 3/10 次，下轮重试', 'base'],
  ['1远征船：已进入活动提前停止派遣时段，暂停自动占矿', 'base'],
  ['1远征船：已进入活动提前召回时段，暂停自动占矿', 'base'],
  ['航行中，预计 12:30 到港', 'base'],
  ['尚未识别的其他跳过原因', 'unknown'],
]) {
  check('按原因归类：' + reason, () => {
    assert.equal(skipRetryKind(reason), kind);
  });
}

check('一分钟基础间隔按原因延后到对应时间', () => {
  assert.equal(skipRetryDelayMs(skip('海商王本期尚未开放'), MINUTE), 30 * MINUTE);
  assert.equal(skipRetryDelayMs(skip('本期该关的 10 次重试已用完'), MINUTE), 15 * MINUTE);
  assert.equal(skipRetryDelayMs(skip('游戏商船队列已满（2/2）'), MINUTE), 15 * MINUTE);
  assert.equal(skipRetryDelayMs(skip('所选科技暂无可用升级或科技点不足'), MINUTE), 5 * MINUTE);
  assert.equal(skipRetryDelayMs(skip('没有可维修的空闲舰队'), MINUTE), 10 * MINUTE);
  assert.equal(skipRetryDelayMs(skip('尚未识别的其他跳过原因'), MINUTE), 3 * MINUTE);
  assert.equal(skipRetryDelayMs(skip('第 2000 关连续战败 3/10 次，下轮重试'), MINUTE), MINUTE);
});

check('倍率跟随用户配置的基础间隔，并用原因上限封顶', () => {
  assert.equal(skipRetryDelayMs(skip('当前没有可参与的商船'), 5000), 50_000);
  assert.equal(skipRetryDelayMs(skip('材料不足'), 5000), 25_000);
  assert.equal(skipRetryDelayMs(skip('尚未开放'), 5000), 150_000);
  assert.equal(skipRetryDelayMs(skip('当前没有符合条件的位置'), 600_000), 600_000);
  assert.equal(skipRetryDelayMs(skip('尚未开放'), 600_000), 30 * MINUTE);
  assert.equal(skipRetryDelayMs(skip('游戏商船队列已满'), 600_000), 30 * MINUTE);
});

check('混合原因取最短等待，调用方可用上限进一步封顶', () => {
  assert.equal(skipRetryDelayMs(skip('尚未开放；材料不足'), MINUTE), 5 * MINUTE);
  assert.equal(skipRetryDelayMs(skip('尚未开放；第 2000 关连续战败 3/10 次，下轮重试'), MINUTE), MINUTE);
  assert.equal(skipRetryDelayMs(skip('海商王本期尚未开放'), 10_000, { maxMs: 5 * MINUTE }), 5 * MINUTE);
  assert.equal(skipRetryDelayMs(skip('海商王本期尚未开放'), 10_000, { maxMs: 2 * MINUTE }), 2 * MINUTE);
});

console.log('跳过退避离线专项 ' + passed + '/' + passed + ' 通过');
