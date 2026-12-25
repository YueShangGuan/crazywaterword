// 属性说明来自官方属性总览；占位符按官方客户端公式换算，筛选项没有单件数值时展示公式。
import assert from "node:assert/strict";

const { attributeNotes } = await import("../src/attr-notes.mjs");

const config = {
  tables: {
    BattleAttrOverviewCfg: {
      data: [
        {
          id: "生命",
          name: "生命",
          note: "英雄可承受的最大伤害量，此值归0即英雄死亡\n（总生命=基础生命*（1+百分比生命加成）+额外生命）",
        },
        {
          id: "护甲",
          name: "护甲",
          note: "令英雄受到的物理伤害降低{1}\n（攻击方护甲穿透为0时，护甲换算物理减伤为{1}，此值会受到攻击者护甲穿透修正）",
        },
        {
          id: "强攻",
          name: "强攻",
          note: "造成伤害时，无视敌人的{1}护甲\n\n优先计算无视护甲，再计算护甲穿透",
        },
        {
          id: "威仪",
          name: "威慑",
          note: "与玩家战斗时，受到此属性低于自身的英雄造成的伤害降低，在敌人此属性为0时达到最大值{1}",
        },
        {
          id: "压制",
          name: "压制",
          note: "与玩家战斗时，对此属性低于自身的英雄造成的伤害提高，在敌人此属性为0时达到最大值{1}",
        },
        {
          id: "移动速度",
          name: "移动速度",
          note: "属性说明 移动速度",
        },
      ],
    },
    AdditionAttrOverviewCfg: {
      data: [
        { id: "最终生命", name: "额外生命", attrId: "生命" },
        { id: "威仪", name: "威慑", attrId: "威仪" },
      ],
    },
  },
};

const notes = attributeNotes(config);
assert.match(notes["威慑"], /受到此属性低于自身的英雄造成的伤害降低/);
assert.match(notes["威慑"], /威慑÷\(威慑\+7500\)×100%/);
assert.match(notes["压制"], /对此属性低于自身的英雄造成的伤害提高/);
assert.match(notes["压制"], /压制÷\(压制\+5000\)×100%/);
assert.match(notes["护甲"], /护甲÷\(护甲\+1000\)×100%/);
assert.match(notes["强攻"], /最高30%/);
assert.equal(notes["额外生命"], notes["生命"], "额外生命沿用生命说明");
assert.equal(notes["移动速度"], undefined, "无实际含义的占位说明不展示");
assert.equal(
  Object.values(notes).some((note) => /\{\d+\}/.test(note)),
  false,
  "提示中不能残留未替换的占位符",
);
assert.deepEqual(attributeNotes({ tables: {} }), {}, "缺少配置表时返回空说明");

console.log(
  "selftest-attr-notes ok: 官方属性说明 / 占位符换算 / 别名复用",
);
