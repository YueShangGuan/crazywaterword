import { parseAttrNotes } from "./items";
import { isRecord } from "./login-settings";

export type SupplyAttr = {
  name: string;
  type: string;
  value: number;
  display: string;
  rating: number;
  letter: string;
};

export type SupplyAttrCatalogEntry = {
  name: string;
  type: string;
  note: string;
};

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
  baseAttrs: SupplyAttr[];
  attrs: SupplyAttr[];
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
  avatar: string;
  star: number;
  occupied: number;
  board: (string | null)[];
};

export type SupplyView = {
  rows: SupplyRow[];
  heroes: SupplyHero[];
  hint: string;
  attrNotes: Record<string, string>;
  attrCatalog: SupplyAttrCatalogEntry[];
  fingerprint: string;
};

export function parseSupplyAttrs(value: unknown): SupplyAttr[] {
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
      type: typeof item.type === "string" ? item.type : "",
      value:
        typeof item.value === "number" && Number.isFinite(item.value)
          ? item.value
          : 0,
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
    avatar: text(value.avatar),
    star: numberValue(value.star),
    occupied,
    board,
  };
}

function parseAttrCatalog(value: unknown): SupplyAttrCatalogEntry[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    if (
      !isRecord(item) ||
      typeof item.name !== "string" ||
      typeof item.type !== "string"
    )
      throw Error("补给属性目录格式无效");
    return {
      name: item.name,
      type: item.type,
      note: typeof item.note === "string" ? item.note : "",
    };
  });
}

export function parseSupplies(data: unknown): SupplyView {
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
    attrCatalog: parseAttrCatalog(data.attrCatalog),
    fingerprint: text(data.fingerprint),
  };
}

export type SupplyBatchRule = {
  name: string;
  ratio: number;
};

export type SupplyBatchHeroRule = {
  heroId: string;
  attributes: SupplyBatchRule[];
};

export type SupplyBatchRules = {
  scope: "inventory" | "all";
  heroes: SupplyBatchHeroRule[];
};

export type SupplyBatchPlacement = {
  uid: string;
  pos: number;
  attr: string;
  name: string;
  gridNum: number;
  overflow: boolean;
};

export type SupplyBatchHeroPlan = {
  heroId: string;
  name: string;
  placements: SupplyBatchPlacement[];
  empty: number[];
  filled: number;
  emptyCells: number;
  attributes: {
    name: string;
    ratio: number;
    cap: number;
    cells: number;
    over: number;
  }[];
};

export type SupplyBatchIssue = {
  code: string;
  heroId?: string;
  attribute?: string;
  cells?: number;
};

export type SupplyBatchPlan = {
  heroes: SupplyBatchHeroPlan[];
  filled: number;
  cells: number;
  emptyCells: number;
  complete: boolean;
  budgetExhausted: boolean;
  scope: "inventory" | "all";
  selected: SupplyBatchHeroRule[];
  issues: SupplyBatchIssue[];
};

export type SupplyBatchPreview = {
  snapshot: SupplyView;
  plan: SupplyBatchPlan;
};

export type SupplyBatchExecutionStep = {
  index: number;
  kind: "on" | "off";
  uid: string;
  heroId: string;
  pos?: number;
  ok: boolean;
  confirmed?: boolean;
  error?: string;
};

export type SupplyBatchExecution = {
  ok: boolean;
  stopped: string;
  message: string;
  completed: number;
  total: number;
  steps: SupplyBatchExecutionStep[];
  view?: SupplyView;
};

export function parseSupplyBatchPreview(data: unknown): SupplyBatchPreview {
  if (!isRecord(data)) throw Error("一键补给方案格式无效");
  const snapshot = parseSupplies(data.snapshot);
  if (!isRecord(data.plan) || !Array.isArray(data.plan.heroes))
    throw Error("一键补给方案格式无效");
  return { snapshot, plan: parseBatchPlan(data.plan) };
}

function parseBatchPlan(value: Record<string, unknown>): SupplyBatchPlan {
  const heroes = (value.heroes as unknown[]).map((item) => {
    if (!isRecord(item) || typeof item.heroId !== "string")
      throw Error("一键补给方案英雄格式无效");
    if (!Array.isArray(item.placements) || !Array.isArray(item.empty))
      throw Error("一键补给方案摆放格式无效");
    return {
      heroId: item.heroId,
      name: text(item.name),
      placements: item.placements.map((entry) => {
        if (
          !isRecord(entry) ||
          typeof entry.uid !== "string" ||
          typeof entry.pos !== "number" ||
          !Number.isInteger(entry.pos)
        )
          throw Error("一键补给方案摆放格式无效");
        return {
          uid: entry.uid,
          pos: entry.pos,
          attr: text(entry.attr),
          name: text(entry.name),
          gridNum: numberValue(entry.gridNum),
          overflow: entry.overflow === true,
        };
      }),
      empty: item.empty.filter(
        (index): index is number =>
          typeof index === "number" && Number.isInteger(index),
      ),
      filled: numberValue(item.filled),
      emptyCells: numberValue(item.emptyCells),
      attributes: Array.isArray(item.attributes)
        ? item.attributes.map((attr) => {
            if (!isRecord(attr) || typeof attr.name !== "string")
              throw Error("一键补给方案属性格式无效");
            return {
              name: attr.name,
              ratio: numberValue(attr.ratio),
              cap: numberValue(attr.cap),
              cells: numberValue(attr.cells),
              over: numberValue(attr.over),
            };
          })
        : [],
    };
  });
  return {
    heroes,
    filled: numberValue(value.filled),
    cells: numberValue(value.cells),
    emptyCells: numberValue(value.emptyCells),
    complete: value.complete === true,
    budgetExhausted: value.budgetExhausted === true,
    scope: value.scope === "all" ? "all" : "inventory",
    selected: Array.isArray(value.selected)
      ? value.selected.flatMap((entry) =>
          isRecord(entry) && typeof entry.heroId === "string"
            ? [
                {
                  heroId: entry.heroId,
                  attributes: Array.isArray(entry.attributes)
                    ? entry.attributes.flatMap((attr) =>
                        isRecord(attr) && typeof attr.name === "string"
                          ? [
                              {
                                name: attr.name,
                                ratio: numberValue(attr.ratio),
                              },
                            ]
                          : [],
                      )
                    : [],
                },
              ]
            : [],
        )
      : [],
    issues: Array.isArray(value.issues)
      ? value.issues.flatMap((issue) =>
          isRecord(issue) && typeof issue.code === "string"
            ? [
                {
                  code: issue.code,
                  ...(typeof issue.heroId === "string"
                    ? { heroId: issue.heroId }
                    : {}),
                  ...(typeof issue.attribute === "string"
                    ? { attribute: issue.attribute }
                    : {}),
                  ...(typeof issue.cells === "number"
                    ? { cells: issue.cells }
                    : {}),
                },
              ]
            : [],
        )
      : [],
  };
}

export function parseSupplyBatchExecution(data: unknown): SupplyBatchExecution {
  if (!isRecord(data) || typeof data.message !== "string")
    throw Error("一键补给执行结果格式无效");
  const steps: SupplyBatchExecutionStep[] = Array.isArray(data.steps)
    ? data.steps.map((step) => {
        if (
          !isRecord(step) ||
          typeof step.uid !== "string" ||
          typeof step.heroId !== "string" ||
          (step.kind !== "on" && step.kind !== "off")
        )
          throw Error("一键补给执行步骤格式无效");
        return {
          index: numberValue(step.index),
          kind: step.kind,
          uid: step.uid,
          heroId: step.heroId,
          ...(typeof step.pos === "number" ? { pos: step.pos } : {}),
          ok: step.ok === true,
          ...(typeof step.confirmed === "boolean"
            ? { confirmed: step.confirmed }
            : {}),
          ...(typeof step.error === "string" ? { error: step.error } : {}),
        };
      })
    : [];
  return {
    ok: data.ok === true,
    stopped: text(data.stopped),
    message: data.message,
    completed: numberValue(data.completed),
    total: numberValue(data.total),
    steps,
    ...(isRecord(data.view) ? { view: parseSupplies(data.view) } : {}),
  };
}
