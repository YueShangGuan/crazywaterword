import { type ItemAttr, parseAttrNotes } from "./items";
import { isRecord } from "./login-settings";

export type SupplyRow = {
  uid: string;
  supId: string;
  shapeId: number;
  kind: "supply";
  name: string;
  templateName: string;
  shapeName: string;
  gridIcon: string;
  icon: string;
  cells: [number, number][];
  gridNum: number;
  quality: string;
  qualityIndex: number;
  star: number;
  level: number;
  baseAttrs: ItemAttr[];
  attrs: ItemAttr[];
  rating: number;
  ratingLetter: string;
  locked: boolean;
  heroId: string;
  heroName: string;
  pos: number | null;
};

export type SupplyHero = {
  heroId: string;
  name: string;
  star: number;
  occupied: number;
  board: (string | null)[];
};

export function parseSupplyAttrs(value: unknown): ItemAttr[] {
  if (!Array.isArray(value)) throw Error("补给属性列表格式无效");
  return value.map((item) => {
    if (
      !isRecord(item) ||
      typeof item.name !== "string" ||
      typeof item.display !== "string"
    )
      throw Error("补给属性格式无效");
    return {
      name: item.name,
      display: item.display,
      rating: numberValue(item.rating),
      letter: text(item.letter),
    };
  });
}

function text(value: unknown) {
  return typeof value === "string" ? value : "";
}

function numberValue(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function parseCells(value: unknown): [number, number][] {
  if (!Array.isArray(value)) throw Error("补给造型格式无效");
  return value.map((cell) => {
    if (
      !Array.isArray(cell) ||
      cell.length !== 2 ||
      !Number.isInteger(cell[0]) ||
      !Number.isInteger(cell[1]) ||
      cell[0] < 0 ||
      cell[1] < 0
    )
      throw Error("补给造型格式无效");
    return [cell[0] as number, cell[1] as number];
  });
}

function parseRow(value: unknown): SupplyRow {
  if (
    !isRecord(value) ||
    typeof value.uid !== "string" ||
    !/^[1-9]\d{0,18}$/.test(value.uid) ||
    typeof value.name !== "string" ||
    value.kind !== "supply"
  )
    throw Error("补给条目格式无效");
  if (
    typeof value.icon !== "string" ||
    (value.icon && !value.icon.startsWith("/api/art/icon/"))
  )
    throw Error("补给图标格式无效");
  const heroId = text(value.heroId);
  const pos =
    typeof value.pos === "number" && Number.isInteger(value.pos)
      ? value.pos
      : null;
  if (heroId && (pos === null || pos < 0 || pos >= 36))
    throw Error("补给摆放位置格式无效");
  if (!heroId && pos !== null) throw Error("补给摆放位置格式无效");
  const cells = parseCells(value.cells);
  return {
    uid: value.uid,
    supId: text(value.supId),
    shapeId: numberValue(value.shapeId),
    kind: "supply",
    name: value.name,
    templateName: text(value.templateName),
    shapeName: text(value.shapeName),
    gridIcon: text(value.gridIcon),
    icon: value.icon,
    cells,
    gridNum: numberValue(value.gridNum),
    quality: text(value.quality),
    qualityIndex: numberValue(value.qualityIndex),
    star: numberValue(value.star),
    level: numberValue(value.level),
    baseAttrs: parseSupplyAttrs(value.baseAttrs),
    attrs: parseSupplyAttrs(value.attrs),
    rating: numberValue(value.rating),
    ratingLetter: text(value.ratingLetter),
    locked: value.locked === true,
    heroId,
    heroName: text(value.heroName),
    pos,
  };
}

function parseHero(value: unknown): SupplyHero {
  if (
    !isRecord(value) ||
    typeof value.heroId !== "string" ||
    typeof value.name !== "string" ||
    !Array.isArray(value.board) ||
    value.board.length !== 36
  )
    throw Error("英雄补给盘格式无效");
  const board = value.board.map((entry) => {
    if (entry === null || entry === "") return null;
    if (typeof entry !== "string") throw Error("英雄补给盘格式无效");
    return entry;
  });
  const occupied = board.filter(Boolean).length;
  if (numberValue(value.occupied) !== occupied)
    throw Error("英雄补给盘数量不一致");
  return {
    heroId: value.heroId,
    name: value.name,
    star: numberValue(value.star),
    occupied,
    board,
  };
}

export function parseSupplies(data: unknown) {
  if (
    !isRecord(data) ||
    !Array.isArray(data.rows) ||
    !Array.isArray(data.heroes)
  )
    throw Error("补给列表格式无效");
  const rows = data.rows.map(parseRow);
  const byUid = new Set<string>();
  for (const row of rows) {
    if (byUid.has(row.uid)) throw Error("补给列表存在重复条目");
    byUid.add(row.uid);
  }
  const heroes = data.heroes.map(parseHero);
  for (const hero of heroes) {
    for (const uid of hero.board) {
      if (uid === null) continue;
      if (!byUid.has(uid)) throw Error("英雄补给盘包含未知补给");
      const row = rows.find((item) => item.uid === uid);
      if (!row || row.heroId !== hero.heroId)
        throw Error("英雄补给盘归属不一致");
    }
  }
  return {
    rows,
    heroes,
    hint: text(data.hint),
    attrNotes: parseAttrNotes(data.attrNotes),
  };
}
