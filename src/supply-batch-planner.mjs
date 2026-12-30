// 英雄补给盘的一键补给方案。只做虚拟分配与拼盘，不发送协议请求。
// 排序口径：属性名次为外层、英雄顺序为内层；所有属性都轮完后再按同一顺序补空位。
export const SUPPLY_BATCH_SCOPE_ALL = 'all';
export const SUPPLY_BATCH_SCOPE_INVENTORY = 'inventory';
export const SUPPLY_BATCH_MAX_RATIO = 10;
export const SUPPLY_BATCH_BOARD_CELLS = 36;
const BOARD_SIZE = 6;

const boardIndexes = (cells, pos) => {
  if (!Number.isInteger(pos) || pos < 0 || pos >= SUPPLY_BATCH_BOARD_CELLS) return null;
  const left = pos % BOARD_SIZE, top = Math.floor(pos / BOARD_SIZE);
  const indexes = [];
  for (const cell of cells ?? []) {
    const x = left + Number(cell?.[0]), y = top + Number(cell?.[1]);
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= BOARD_SIZE || y < 0 || y >= BOARD_SIZE) return null;
    indexes.push(y * BOARD_SIZE + x);
  }
  return indexes.length ? indexes : null;
};

const text = value => typeof value === 'string' ? value : '';
const finite = value => Number.isFinite(Number(value)) ? Number(value) : 0;

function valueOf(row, attr) {
  let total = 0;
  for (const item of row.attrs ?? []) if (item?.name === attr) total += finite(item.value);
  return total;
}

// 同一件补给命中多个属性时，只归到该英雄排在最前的属性，避免一件补给被重复分配。
function bucketFor(row, attributes) {
  for (const attr of attributes) if (valueOf(row, attr.name) > 0) return attr.name;
  return '';
}

function candidateCompare(attr) {
  return (a, b) => valueOf(b.row, attr) - valueOf(a.row, attr)
    || finite(b.row.rating) - finite(a.row.rating)
    || finite(b.row.qualityIndex) - finite(a.row.qualityIndex)
    || finite(b.row.star) - finite(a.row.star)
    || (b.row.cells?.length ?? 0) - (a.row.cells?.length ?? 0)
    || a.row.uid.localeCompare(b.row.uid);
}

function fallbackCompare(a, b) {
  return finite(b.row.rating) - finite(a.row.rating)
    || finite(b.row.qualityIndex) - finite(a.row.qualityIndex)
    || finite(b.row.star) - finite(a.row.star)
    || (b.row.cells?.length ?? 0) - (a.row.cells?.length ?? 0)
    || a.row.uid.localeCompare(b.row.uid);
}

function normalizeRules(rules, heroes) {
  if (!rules || typeof rules !== 'object') throw Error('请选择英雄与属性顺序');
  const scope = rules.scope === SUPPLY_BATCH_SCOPE_ALL ? SUPPLY_BATCH_SCOPE_ALL : rules.scope === SUPPLY_BATCH_SCOPE_INVENTORY ? SUPPLY_BATCH_SCOPE_INVENTORY : '';
  if (!scope) throw Error('请选择补给材料范围');
  if (!Array.isArray(rules.heroes) || !rules.heroes.length) throw Error('请至少选择一个英雄');
  const known = new Map(heroes.map(hero => [hero.heroId, hero]));
  const seen = new Set();
  const normalized = rules.heroes.map(entry => {
    const heroId = text(entry?.heroId);
    if (!heroId || !known.has(heroId)) throw Error('选择的英雄不存在');
    if (seen.has(heroId)) throw Error('同一个英雄不能重复选择');
    seen.add(heroId);
    if (!Array.isArray(entry.attributes)) throw Error('请为每个英雄配置属性顺序');
    const names = new Set();
    const attributes = entry.attributes.map(attr => {
      const name = text(attr?.name);
      const ratio = Number(attr?.ratio);
      if (!name) throw Error('属性名称不能为空');
      if (names.has(name)) throw Error('同一英雄不能重复配置属性');
      if (!Number.isInteger(ratio) || ratio < 0 || ratio > SUPPLY_BATCH_MAX_RATIO) throw Error('属性占比必须是 0 到 10 的整数');
      names.add(name);
      return { name, ratio, cap: Math.floor(SUPPLY_BATCH_BOARD_CELLS * ratio / SUPPLY_BATCH_MAX_RATIO) };
    });
    return { heroId, name: known.get(heroId).name || heroId, attributes };
  });
  return { scope, heroes: normalized };
}

function emptyState(hero) {
  return { heroId: hero.heroId, board: new Array(SUPPLY_BATCH_BOARD_CELLS).fill(null), placements: [], usedCells: 0 };
}

// 优先选择贴合边界与已有补给的定位点，减少把空区切成窄缝的情况。
function placementOptions(row, state) {
  const options = [];
  for (let pos = 0; pos < SUPPLY_BATCH_BOARD_CELLS; pos++) {
    const indexes = boardIndexes(row.cells, pos);
    if (!indexes || indexes.some(index => state.board[index] !== null)) continue;
    let contact = 0;
    for (const index of indexes) {
      const x = index % BOARD_SIZE, y = Math.floor(index / BOARD_SIZE);
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || nx >= BOARD_SIZE || ny < 0 || ny >= BOARD_SIZE) contact++;
        else if (state.board[ny * BOARD_SIZE + nx] !== null) contact++;
      }
    }
    options.push({ pos, indexes, contact });
  }
  return options.sort((a, b) => b.contact - a.contact || a.pos - b.pos);
}

function addPlacement(state, row, option, attr, used, attributed) {
  for (const index of option.indexes) state.board[index] = row.uid;
  const placement = {
    uid: row.uid, pos: option.pos, cells: option.indexes, attr,
    name: row.name, gridNum: option.indexes.length, overflow: false,
    qualityIndex: finite(row.qualityIndex), star: finite(row.star), rating: finite(row.rating),
  };
  state.placements.push(placement);
  state.usedCells += option.indexes.length;
  used.add(row.uid);
  if (attr) attributed.set(attr, (attributed.get(attr) ?? 0) + option.indexes.length);
  return placement;
}

function removePlacement(state, placement, used, attributed) {
  for (const index of placement.cells) state.board[index] = null;
  state.placements.pop();
  state.usedCells -= placement.gridNum;
  used.delete(placement.uid);
  if (placement.attr) attributed.set(placement.attr, (attributed.get(placement.attr) ?? 0) - placement.gridNum);
}

function exactFill(state, candidates, attributes, used, attributed, budget) {
  if (!state.board.includes(null)) return true;
  const attrs = attributes.map(attr => attr.name);
  const sortItems = (a, b) => {
    const ai = a.attr ? attrs.indexOf(a.attr) : attrs.length;
    const bi = b.attr ? attrs.indexOf(b.attr) : attrs.length;
    return ai - bi || (a.attr ? candidateCompare(a.attr)(a, b) : fallbackCompare(a, b));
  };
  const available = candidates.filter(item => !used.has(item.row.uid) && item.row.cells?.length)
    .map(item => ({ ...item, options: [] }));
  // 每次选最难覆盖的空格，再枚举能盖住它的补给与定位点。
  function search() {
    let target = -1, targetOptions = null;
    for (let index = 0; index < state.board.length; index++) {
      if (state.board[index] !== null) continue;
      const options = [];
      for (const item of available) {
        if (used.has(item.row.uid)) continue;
        for (let pos = 0; pos < SUPPLY_BATCH_BOARD_CELLS; pos++) {
          if (budget.left <= 0) return false;
          budget.left--;
          const cells = boardIndexes(item.row.cells, pos);
          if (!cells || !cells.includes(index) || used.has(item.row.uid) || cells.some(cell => state.board[cell] !== null)) continue;
          options.push({ item, pos, cells });
        }
      }
      if (!options.length) return false;
      if (target === -1 || options.length < targetOptions.length) {
        target = index;
        targetOptions = options.sort((a, b) => sortItems(a.item, b.item) || a.pos - b.pos);
      }
      if (options.length === 1) break;
    }
    if (target === -1) return true;
    for (const option of targetOptions) {
      if (used.has(option.item.row.uid)) continue;
      const placement = addPlacement(state, option.item.row, option, option.item.attr, used, attributed);
      if (search()) return true;
      removePlacement(state, placement, used, attributed);
    }
    return false;
  }
  return search();
}

function summarize(heroes, rules, issues) {
  let filled = 0, cells = 0;
  const result = heroes.map(hero => {
    const rule = rules.heroes.find(item => item.heroId === hero.heroId);
    const state = hero.state;
    const byAttr = new Map(rule.attributes.map(attr => [attr.name, { name: attr.name, ratio: attr.ratio, cap: attr.cap, cells: 0 }]));
    for (const placement of state.placements) {
      if (!placement.attr || !byAttr.has(placement.attr)) continue;
      byAttr.get(placement.attr).cells += placement.gridNum;
    }
    for (const attr of byAttr.values()) attr.over = Math.max(0, attr.cells - attr.cap);
    const empty = SUPPLY_BATCH_BOARD_CELLS - state.usedCells;
    filled += state.usedCells;
    cells += SUPPLY_BATCH_BOARD_CELLS;
    return {
      heroId: hero.heroId, name: rule.name,
      placements: state.placements.map(placement => ({ ...placement })),
      empty: state.board.map((uid, index) => uid === null ? index : -1).filter(index => index >= 0),
      filled: state.usedCells, cells: SUPPLY_BATCH_BOARD_CELLS, emptyCells: empty,
      attributes: [...byAttr.values()],
    };
  });
  return {
    heroes: result,
    filled, cells, emptyCells: cells - filled,
    complete: cells === filled,
    issues: [...issues],
  };
}

export function planSupplyBatch({ rows, heroes, rules, budget = 200000 }) {
  if (!Array.isArray(rows) || !Array.isArray(heroes)) throw Error('补给快照格式无效');
  const normalized = normalizeRules(rules, heroes);
  const selected = new Set(normalized.heroes.map(hero => hero.heroId));
  const selectedHeroes = normalized.heroes.map(rule => ({ hero: heroes.find(hero => hero.heroId === rule.heroId), rule }));
  const pool = rows.filter(row => {
    if (!text(row?.uid) || !Array.isArray(row.cells) || !row.cells.length) return false;
    if (normalized.scope === SUPPLY_BATCH_SCOPE_ALL) return true;
    return !row.heroId || selected.has(row.heroId);
  });
  const items = pool.map(row => ({ row }));
  const states = new Map(selectedHeroes.map(({ rule }) => [rule.heroId, emptyState(rule)]));
  const attributed = new Map(selectedHeroes.map(({ rule }) => [rule.heroId, new Map()]));
  const used = new Set();
  const issues = [];
  const budgetState = { left: Math.max(1, Math.floor(finite(budget))) };
  const bucketForItem = (item, rule) => bucketFor(item.row, rule.attributes);
  const rowAttrs = new Set(pool.flatMap(row => (row.attrs ?? []).map(attr => attr.name)));
  for (const { rule } of selectedHeroes) {
    for (const attr of rowAttrs) if (!rule.attributes.some(item => item.name === attr)) {
      issues.push({ code: 'unconfigured-attribute', heroId: rule.heroId, attribute: attr });
    }
  }

  const placeInto = (rule, state, attr, options = {}) => {
    if (options.respectCap) {
      const cap = rule.attributes.find(item => item.name === attr)?.cap ?? 0;
      const already = attributed.get(rule.heroId).get(attr) ?? 0;
      if (already >= cap) return false;
    }
    const bucketItems = items.filter(item => !used.has(item.row.uid) && bucketForItem(item, rule) === attr && item.row.cells.length);
    bucketItems.sort(attr ? candidateCompare(attr) : fallbackCompare);
    for (const item of bucketItems) {
      if (budgetState.left <= 0) return false;
      budgetState.left--;
      if (options.respectCap) {
        const cap = rule.attributes.find(entry => entry.name === attr)?.cap ?? 0;
        const already = attributed.get(rule.heroId).get(attr) ?? 0;
        if (already + item.row.cells.length > cap) continue;
      }
      if (state.usedCells + item.row.cells.length > SUPPLY_BATCH_BOARD_CELLS) continue;
      const option = placementOptions(item.row, state)[0];
      if (!option) continue;
      addPlacement(state, item.row, option, attr, used, attributed.get(rule.heroId));
      return true;
    }
    return false;
  };

  // 上限轮次：外层属性名次，内层英雄顺序，同一个属性先到者先选。
  for (let rank = 0; rank < Math.max(0, ...selectedHeroes.map(({ rule }) => rule.attributes.length)); rank++) {
    for (const { rule, state } of selectedHeroes.map(({ rule }) => ({ rule, state: states.get(rule.heroId) }))) {
      const attr = rule.attributes[rank];
      if (!attr || attr.cap <= 0) continue;
      while (placeInto(rule, state, attr.name, { respectCap: true })) {
        if (budgetState.left <= 0) break;
      }
    }
  }

  // 补空位不再受占比限制。每个英雄每轮最多拿一块，先按自己的属性顺序选，
  // 没有配置到的属性或无属性补给最后兜底。这样同属性材料不会被靠前英雄一次拿空，
  // 总量足够时各英雄都还能铺满；每轮仍从英雄列表靠前者开始。
  let fillProgressed = true;
  while (fillProgressed && budgetState.left > 0) {
    fillProgressed = false;
    for (const { rule } of selectedHeroes) {
      const state = states.get(rule.heroId);
      if (state.usedCells >= SUPPLY_BATCH_BOARD_CELLS) continue;
      let placed = false;
      for (const attr of rule.attributes) {
        if (!placeInto(rule, state, attr.name)) continue;
        placed = true;
        break;
      }
      if (!placed) placed = placeInto(rule, state, '');
      if (placed) fillProgressed = true;
      if (budgetState.left <= 0) break;
    }
  }

  // 已放入的块不再移动；对剩余空区做有界精确覆盖，尝试用尚未使用的补给补齐。
  for (const { rule } of selectedHeroes) {
    const state = states.get(rule.heroId);
    if (state.usedCells === SUPPLY_BATCH_BOARD_CELLS || budgetState.left <= 0) continue;
    const candidates = items
      .filter(item => !used.has(item.row.uid))
      .map(item => ({ row: item.row, attr: bucketForItem(item, rule) }));
    exactFill(state, candidates, rule.attributes, used, attributed.get(rule.heroId), budgetState);
  }

  // 重新按最终顺序标记超占比：实际摆放顺序可能不同于分配顺序。
  for (const { rule, state } of selectedHeroes.map(({ rule }) => ({ rule, state: states.get(rule.heroId) }))) {
    const running = new Map();
    for (const placement of state.placements) {
      if (!placement.attr) continue;
      const cap = rule.attributes.find(attr => attr.name === placement.attr)?.cap ?? 0;
      const before = running.get(placement.attr) ?? 0;
      const after = before + placement.gridNum;
      placement.overflow = after > cap;
      running.set(placement.attr, after);
    }
  }
  const exhausted = budgetState.left <= 0;
  if (exhausted) issues.push({ code: 'budget-exhausted' });
  const result = summarize(selectedHeroes.map(({ rule }) => ({ heroId: rule.heroId, state: states.get(rule.heroId) })), normalized, issues);
  result.budgetExhausted = exhausted;
  result.scope = normalized.scope;
  result.selected = normalized.heroes.map(rule => ({ ...rule }));
  result.available = items.length;
  for (const hero of result.heroes) {
    if (hero.emptyCells > 0) result.issues.push({ code: 'not-full', heroId: hero.heroId, cells: hero.emptyCells });
  }
  result.complete = result.heroes.every(hero => hero.emptyCells === 0);
  result.issues = [...new Map(result.issues.map(issue => [JSON.stringify(issue), issue])).values()];
  return result;
}

// 执行前按快照核对最终摆放。只校验客户端可以合法表达的内容，不复算生成规则。
export function validateSupplyPlan({ rows, heroes, rules, plan }) {
  if (!plan || typeof plan !== 'object' || !Array.isArray(plan.heroes)) throw Error('补给方案格式无效');
  const normalized = normalizeRules(rules, heroes);
  const selected = new Set(normalized.heroes.map(hero => hero.heroId));
  const selectedHeroes = new Set(plan.heroes.map(hero => hero.heroId));
  if (selectedHeroes.size !== plan.heroes.length || [...selectedHeroes].some(heroId => !selected.has(heroId)) ||
    [...selected].some(heroId => !selectedHeroes.has(heroId))) throw Error('方案中的英雄与所选英雄不一致');
  const byUid = new Map(rows.map(row => [row.uid, row]));
  const donorAllowed = normalized.scope === SUPPLY_BATCH_SCOPE_ALL;
  const placed = new Set();
  const result = [];
  for (const hero of plan.heroes) {
    if (!Array.isArray(hero.placements)) throw Error('英雄摆放列表格式无效');
    const board = new Array(SUPPLY_BATCH_BOARD_CELLS).fill(null);
    const placements = [];
    for (const entry of hero.placements) {
      const uid = text(entry?.uid);
      const row = byUid.get(uid);
      if (!row) throw Error('方案包含未知补给');
      if (placed.has(uid)) throw Error('同一件补给不能摆放两次');
      if (!donorAllowed && row.heroId && !selected.has(row.heroId)) throw Error('仅限库存时不能使用其他英雄的补给');
      const cells = boardIndexes(row.cells, entry.pos);
      if (!cells) throw Error('方案中的补给位置无效');
      if (cells.some(index => board[index] !== null)) throw Error('方案中的补给位置重叠');
      for (const index of cells) board[index] = uid;
      placed.add(uid);
      placements.push({ uid, pos: entry.pos, cells, gridNum: cells.length });
    }
    result.push({ heroId: hero.heroId, placements, board, emptyCells: board.filter(uid => !uid).length });
  }
  return { rules: normalized, heroes: result };
}
