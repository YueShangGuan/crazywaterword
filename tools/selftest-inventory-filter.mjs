// 装备/徽章/补给的属性筛选项与匹配只看随机（额外）属性，基础属性不参与。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cw-inventory-filter-"));
try {
  const outfile = path.join(directory, "inventory-filter.mjs");
  await build({
    stdin: {
      contents: 'export * from "./src/ui/client/lib/inventory-filter.ts";',
      resolveDir: path.resolve(import.meta.dirname, ".."),
    },
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
  });
  const { inventoryAttrFacets, matchesInventoryAttr } = await import(
    pathToFileURL(outfile).href
  );

  const badgeWithBaseAttack = {
    attrs: [{ name: "命中" }],
    baseAttrs: [{ name: "攻击" }, { name: "生命" }],
  };
  const badgeWithRandomAttack = {
    attrs: [{ name: "攻击" }],
    baseAttrs: [{ name: "攻击" }, { name: "生命" }],
  };
  const badgeWithoutRandom = {
    attrs: [],
    baseAttrs: [{ name: "攻击" }],
  };
  const equip = {
    attrs: [{ name: "攻击" }],
    baseAttrs: [{ name: "攻击" }, { name: "技能强度" }],
  };
  const supply = {
    attrs: [{ name: "命中" }],
    baseAttrs: [{ name: "攻击" }],
  };
  const rows = [
    badgeWithBaseAttack,
    badgeWithRandomAttack,
    badgeWithoutRandom,
    equip,
    supply,
  ];

  assert.deepEqual(
    inventoryAttrFacets(rows),
    ["攻击", "命中"],
    "属性筛选项只收随机/额外属性，基础属性独有的名称不出现",
  );
  assert.equal(
    matchesInventoryAttr(badgeWithBaseAttack, "攻击"),
    false,
    "徽章自带基础攻击不能被随机属性攻击筛选命中",
  );
  assert.equal(matchesInventoryAttr(badgeWithRandomAttack, "攻击"), true);
  assert.equal(matchesInventoryAttr(equip, "攻击"), true);
  assert.equal(matchesInventoryAttr(equip, "技能强度"), false);
  assert.equal(matchesInventoryAttr(supply, "命中"), true);
  assert.equal(matchesInventoryAttr(supply, "攻击"), false);
  assert.equal(matchesInventoryAttr(badgeWithoutRandom, "攻击"), false);
  assert.equal(
    matchesInventoryAttr(badgeWithBaseAttack, ""),
    true,
    "未选属性时不限制",
  );
} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}
console.log(
  "selftest-inventory-filter ok: 属性筛选只按随机/额外属性匹配，基础属性不参与",
);
