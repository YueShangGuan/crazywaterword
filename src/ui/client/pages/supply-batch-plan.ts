import type {
  SupplyAttrCatalogEntry,
  SupplyBatchHeroRule,
  SupplyBatchRules,
  SupplyHero,
  SupplyRow,
  SupplyView,
} from "../contracts/supplies";

export type BatchPlacement = { uid: string; pos: number };
export type BatchAssignments = Record<string, BatchPlacement[]>;

const BOARD_SIZE = 6;
const BOARD_CELLS = 36;

export function supplyBoardIndexes(
  cells: SupplyRow["cells"],
  pos: number,
): number[] | null {
  if (!Number.isInteger(pos) || pos < 0 || pos >= BOARD_CELLS) return null;
  const left = pos % BOARD_SIZE;
  const top = Math.floor(pos / BOARD_SIZE);
  const indexes: number[] = [];
  for (const [x, y] of cells) {
    const column = left + x;
    const line = top + y;
    if (column < 0 || column >= BOARD_SIZE || line < 0 || line >= BOARD_SIZE)
      return null;
    indexes.push(line * BOARD_SIZE + column);
  }
  return indexes;
}

export function defaultRulesForHero(
  view: SupplyView,
  heroId: string,
): SupplyBatchHeroRule {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const current = new Map<string, { count: number; value: number }>();
  for (const row of view.rows) {
    if (row.heroId !== heroId) continue;
    for (const attr of row.attrs) {
      if (!attr.name || attr.value <= 0) continue;
      const total = current.get(attr.name) ?? { count: 0, value: 0 };
      total.count++;
      total.value += attr.value;
      current.set(attr.name, total);
    }
  }
  const add = (name: string) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    ordered.push(name);
  };
  for (const [name] of [...current.entries()].sort(
    (a, b) => b[1].count - a[1].count || b[1].value - a[1].value,
  ))
    add(name);
  for (const entry of attributeCatalog(view)) add(entry.name);
  for (const row of view.rows) for (const attr of row.attrs) add(attr.name);
  return {
    heroId,
    attributes: ordered.map((name) => ({ name, ratio: 0 })),
  };
}

export function attributeCatalog(view: SupplyView): SupplyAttrCatalogEntry[] {
  const seen = new Set<string>();
  const result: SupplyAttrCatalogEntry[] = [];
  for (const entry of view.attrCatalog) {
    if (!entry.name || seen.has(entry.name)) continue;
    seen.add(entry.name);
    result.push({
      ...entry,
      note: entry.note || view.attrNotes[entry.name] || "",
    });
  }
  for (const row of view.rows) {
    for (const attr of row.attrs) {
      if (!attr.name || seen.has(attr.name)) continue;
      seen.add(attr.name);
      result.push({
        name: attr.name,
        type: attr.type,
        note: view.attrNotes[attr.name] || "",
      });
    }
  }
  return result;
}

export function rowMap(view: SupplyView): Map<string, SupplyRow> {
  return new Map(view.rows.map((row) => [row.uid, row]));
}

export function heroBoardEntries(
  rows: Map<string, SupplyRow>,
  placements: BatchPlacement[],
  ignoredUid = "",
): { board: (string | null)[]; anchors: Set<number> } {
  const board = new Array<string | null>(BOARD_CELLS).fill(null);
  const anchors = new Set<number>();
  for (const placement of placements) {
    if (placement.uid === ignoredUid) continue;
    const row = rows.get(placement.uid);
    if (!row) continue;
    for (const index of supplyBoardIndexes(row.cells, placement.pos) ?? [])
      board[index] = row.uid;
    anchors.add(placement.pos);
  }
  return { board, anchors };
}

function usedElsewhere(
  assignments: BatchAssignments,
  heroId: string,
  uid: string,
): boolean {
  return Object.entries(assignments).some(
    ([id, placements]) =>
      id !== heroId && placements.some((placement) => placement.uid === uid),
  );
}

export function addEligible(
  view: SupplyView,
  rules: SupplyBatchRules,
  assignments: BatchAssignments,
  heroId: string,
): SupplyRow[] {
  const selected = new Set(rules.heroes.map((rule) => rule.heroId));
  const used = new Set(
    Object.values(assignments).flatMap((placements) =>
      placements.map((placement) => placement.uid),
    ),
  );
  return view.rows.filter((row) => {
    if (used.has(row.uid) || !row.cells.length) return false;
    if (rules.scope === "inventory" && row.heroId && !selected.has(row.heroId))
      return false;
    return !usedElsewhere(assignments, heroId, row.uid);
  });
}

export function movePlacement(
  view: SupplyView,
  assignments: BatchAssignments,
  heroId: string,
  uid: string,
  pos: number,
): { assignments?: BatchAssignments; error?: string } {
  const row = rowMap(view).get(uid);
  if (!row) return { error: "找不到这件补给" };
  const current = assignments[heroId] ?? [];
  const existing = current.find((placement) => placement.uid === uid);
  const cells = supplyBoardIndexes(row.cells, pos);
  if (!cells) return { error: "这个位置放不下：补给会超出棋盘" };
  const { board } = heroBoardEntries(rowMap(view), current, uid);
  if (!existing && usedElsewhere(assignments, heroId, uid))
    return { error: "这件补给已经安排到其他英雄" };
  if (cells.some((index) => board[index] !== null))
    return { error: "这个位置放不下：与已有补给重叠" };
  const next = { ...assignments };
  next[heroId] = existing
    ? current.map((placement) =>
        placement.uid === uid ? { uid, pos } : placement,
      )
    : [...current, { uid, pos }];
  return { assignments: next };
}

export function removePlacement(
  assignments: BatchAssignments,
  heroId: string,
  uid: string,
): BatchAssignments {
  return {
    ...assignments,
    [heroId]: (assignments[heroId] ?? []).filter(
      (placement) => placement.uid !== uid,
    ),
  };
}

export function attributedAttr(row: SupplyRow, rule: SupplyBatchHeroRule) {
  return (
    rule.attributes.find((attr) =>
      row.attrs.some((item) => item.name === attr.name && item.value > 0),
    )?.name ?? ""
  );
}

export function actualAttrs(row: SupplyRow): SupplyRow["attrs"] {
  return row.attrs.filter((attr) => attr.name && attr.value > 0);
}

export function formatActual(type: string, value: number): string {
  return type === "百分比"
    ? `${(value * 100).toFixed(2)}%`
    : String(Math.round(value * 100) / 100);
}

export type HeroSummary = {
  placements: SupplyBatchPlacementView[];
  board: (string | null)[];
  anchors: Set<number>;
  filled: number;
  emptyCells: number;
  attributes: {
    name: string;
    cap: number;
    cells: number;
    over: number;
    actual: { name: string; value: number; type: string }[];
  }[];
  overflowCells: Set<number>;
  empty: number[];
};

export type SupplyBatchPlacementView = BatchPlacement & {
  row: SupplyRow;
  attr: string;
  cells: number[];
};

export function summarizeHero(
  view: SupplyView,
  rule: SupplyBatchHeroRule,
  placements: BatchPlacement[],
): HeroSummary {
  const rows = rowMap(view);
  const { board, anchors } = heroBoardEntries(rows, placements);
  const views: SupplyBatchPlacementView[] = [];
  const attributed = new Map<string, number>();
  const actual = new Map<
    string,
    { name: string; value: number; type: string }
  >();
  for (const placement of placements) {
    const row = rows.get(placement.uid);
    if (!row) continue;
    const cells = supplyBoardIndexes(row.cells, placement.pos) ?? [];
    const attr = attributedAttr(row, rule);
    if (attr) attributed.set(attr, (attributed.get(attr) ?? 0) + cells.length);
    for (const item of actualAttrs(row)) {
      const entry = actual.get(item.name) ?? {
        name: item.name,
        value: 0,
        type: item.type,
      };
      entry.value += item.value;
      actual.set(item.name, entry);
    }
    views.push({ ...placement, row, attr, cells });
  }
  const overflowCells = new Set<number>();
  const running = new Map<string, number>();
  for (const attr of rule.attributes) {
    const cap = Math.floor((BOARD_CELLS * attr.ratio) / 10);
    if ((attributed.get(attr.name) ?? 0) <= cap) continue;
    for (const placement of views) {
      if (placement.attr !== attr.name) continue;
      const before = running.get(attr.name) ?? 0;
      if (before + placement.cells.length > cap)
        for (const index of placement.cells) overflowCells.add(index);
      running.set(attr.name, before + placement.cells.length);
    }
  }
  const attributes = rule.attributes.map((attr) => {
    const cells = attributed.get(attr.name) ?? 0;
    const cap = Math.floor((BOARD_CELLS * attr.ratio) / 10);
    const actualValue = actual.get(attr.name);
    return {
      name: attr.name,
      cap,
      cells,
      over: Math.max(0, cells - cap),
      actual: actualValue ? [actualValue] : [],
    };
  });
  for (const [name, entry] of actual) {
    if (rule.attributes.some((attr) => attr.name === name)) continue;
    attributes.push({
      name,
      cap: 0,
      cells: 0,
      over: 0,
      actual: [entry],
    });
  }
  const filled = views.reduce((count, item) => count + item.cells.length, 0);
  return {
    placements: views,
    board,
    anchors,
    filled,
    emptyCells: BOARD_CELLS - filled,
    attributes,
    overflowCells,
    empty: board
      .map((uid, index) => (uid ? -1 : index))
      .filter((index) => index >= 0),
  };
}

export type BatchChanges = {
  removals: { uid: string; heroId: string }[];
  additions: BatchPlacement[];
  donorHeroes: SupplyHero[];
  total: number;
};

export function batchChanges(
  view: SupplyView,
  rules: SupplyBatchRules,
  assignments: BatchAssignments,
): BatchChanges {
  const selected = new Set(rules.heroes.map((hero) => hero.heroId));
  const final = new Map<string, string>();
  for (const rule of rules.heroes) {
    for (const placement of assignments[rule.heroId] ?? [])
      final.set(placement.uid, rule.heroId);
  }
  const unchanged = new Set(
    view.rows
      .filter((row) => {
        const target = final.get(row.uid);
        if (!target || target !== row.heroId) return false;
        return (assignments[target] ?? []).some(
          (placement) => placement.uid === row.uid && placement.pos === row.pos,
        );
      })
      .map((row) => row.uid),
  );
  const removals = view.rows
    .filter(
      (row) =>
        row.heroId &&
        !unchanged.has(row.uid) &&
        (selected.has(row.heroId) ||
          (final.has(row.uid) && final.get(row.uid) !== row.heroId)),
    )
    .map((row) => ({ uid: row.uid, heroId: row.heroId }));
  const additions: BatchPlacement[] = [];
  for (const rule of rules.heroes) {
    for (const placement of assignments[rule.heroId] ?? []) {
      if (!unchanged.has(placement.uid))
        additions.push({ uid: placement.uid, pos: placement.pos });
    }
  }
  const donors = new Set(
    removals
      .filter((item) => {
        const row = view.rows.find((entry) => entry.uid === item.uid);
        return row?.heroId && !selected.has(row.heroId);
      })
      .map((item) => item.heroId),
  );
  return {
    removals,
    additions,
    donorHeroes: view.heroes.filter((hero) => donors.has(hero.heroId)),
    total: removals.length + additions.length,
  };
}

export function planAssignmentsToPayload(
  rules: SupplyBatchRules,
  assignments: BatchAssignments,
) {
  return {
    heroes: rules.heroes.map((rule) => ({
      heroId: rule.heroId,
      placements: (assignments[rule.heroId] ?? []).map(({ uid, pos }) => ({
        uid,
        pos,
      })),
    })),
  };
}
