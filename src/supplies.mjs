// 补给：仓库补给、造型（3/4 格，不可旋转）、额外属性，以及每个英雄的 6×6 补给盘。
// 数据来自 SuppliesRequest（DispSupply）和 AllHeroRequest（DisplayHero.sups）。
// 造型坐标来自 HeroSupplyShapeCfg.gridPos，格式为「x,y」；棋盘位置 pos = y * 6 + x。
import { iconEntry } from './art.mjs';
import { uidText, wireUid } from './hero-equipment.mjs';
import { attrTables, bestRating, computeAttrs, computeBase, enhanceNames, RATING_LETTERS } from './item-attrs.mjs';
import { attributeNotes } from './attr-notes.mjs';

export const SUPPLY_BOARD_SIZE = 6;
export const SUPPLY_BOARD_CELLS = SUPPLY_BOARD_SIZE * SUPPLY_BOARD_SIZE;
const rows = (config, table) => config?.tables?.[table]?.data ?? [];

function parseCell(value) {
  const parts = String(value ?? '').split(',');
  if (parts.length !== 2) return null;
  const x = Number(parts[0]);
  const y = Number(parts[1]);
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0) return null;
  return [x, y];
}

function shapeTable(config) {
  const shapes = new Map();
  for (const row of rows(config, 'HeroSupplyShapeCfg')) {
    const shapeId = Number(row?.shapeId);
    if (!Number.isInteger(shapeId) || !row?.name) continue;
    const cells = (Array.isArray(row.gridPos) ? row.gridPos : []).map(parseCell);
    if (!cells.length || cells.some(cell => !cell)) continue;
    shapes.set(shapeId, {
      id: shapeId,
      name: row.name,
      icon: row.itemIcon || row.icon || '',
      gridIcon: row.gridIcon || '',
      cells,
    });
  }
  return shapes;
}

// pos 是造型包围盒左上角的棋盘索引；返回占据的全部格子，越界时返回 null。
export function supplyBoardIndexes(cells, pos) {
  if (!Number.isInteger(pos) || pos < 0 || pos >= SUPPLY_BOARD_CELLS) return null;
  const left = pos % SUPPLY_BOARD_SIZE;
  const top = Math.floor(pos / SUPPLY_BOARD_SIZE);
  const indexes = [];
  for (const [x, y] of cells) {
    const column = left + x;
    const line = top + y;
    if (column < 0 || column >= SUPPLY_BOARD_SIZE || line < 0 || line >= SUPPLY_BOARD_SIZE) return null;
    indexes.push(line * SUPPLY_BOARD_SIZE + column);
  }
  return indexes;
}

export function createGameSupplies(client, { config } = {}) {
  const tables = attrTables(config);
  const names = enhanceNames(client.protocol);
  const attrNotes = attributeNotes(config);
  const definitions = new Map(rows(config, 'HeroSupplyCfg').filter(row => row?.id).map(row => [row.id, row]));
  const shapes = shapeTable(config);
  const heroNames = new Map(rows(config, 'HeroCfg').filter(row => row?.id).map(row => [row.id, row.name]));

  function shapeRow(base) {
    const definition = definitions.get(base?.supId) ?? {};
    const shape = shapes.get(Number(base?.shapeId ?? 0));
    const attrs = base?.attr ? computeAttrs([base.attr], tables, names) : [];
    const rating = bestRating(attrs);
    return {
      kind: 'supply',
      uid: '',
      supId: base?.supId ?? '',
      shapeId: Number(base?.shapeId ?? 0),
      name: shape?.name || definition.name || base?.supId || '',
      templateName: definition.name ?? '',
      shapeName: shape?.name ?? '',
      gridIcon: shape?.gridIcon ?? '',
      icon: iconEntry(shape?.icon || definition.icon)?.thumb || '',
      cells: shape?.cells ?? [],
      gridNum: shape?.cells.length ?? 0,
      quality: definition.quality ?? '',
      qualityIndex: Number(definition.qualityIndex ?? 0),
      star: Number(definition.star ?? 0),
      level: Number(definition.level ?? 0),
      baseAttrs: computeBase(definition, 0, 'supply', tables),
      attrs,
      rating,
      ratingLetter: RATING_LETTERS[rating] ?? '',
      locked: Boolean(base?.lock),
      heroId: '',
      heroName: '',
      pos: null,
    };
  }

  function buildView(warehouse, allHeroes) {
    const supplies = warehouse?.Supply ?? warehouse?.supply;
    const byUid = new Map();
    for (const entry of supplies) {
      const uid = uidText(entry?.uid);
      if (!uid) throw Error('补给标识无效');
      if (byUid.has(uid)) throw Error('补给仓库中存在重复条目');
      byUid.set(uid, { ...shapeRow(entry), uid });
    }

    const heroes = [];
    const placed = new Map();
    for (const hero of allHeroes.heroes) {
      const heroId = typeof hero?.heroId === 'string' ? hero.heroId : '';
      if (!heroId) continue;
      const name = hero.showName || heroNames.get(heroId) || heroId;
      const board = new Array(SUPPLY_BOARD_CELLS).fill(null);
      for (const sitting of Array.isArray(hero.sups) ? hero.sups : []) {
        const uid = uidText(sitting?.uid);
        if (!uid) throw Error('无法确认补给归属');
        if (placed.has(uid)) throw Error('同一件补给被记到两个英雄名下');
        let row = byUid.get(uid);
        if (!row) {
          // SuppliesResponse 偶尔晚于英雄数据；先把棋盘上这一件列出来，避免整页报错。
          row = { ...shapeRow({ ...sitting, lock: false }), uid };
          byUid.set(uid, row);
        }
        const pos = Number(sitting?.pos);
        if (!Number.isInteger(pos) || pos < 0 || pos >= SUPPLY_BOARD_CELLS) throw Error('英雄补给位置无效');
        const shape = shapes.get(Number(sitting?.shapeId)) ?? shapes.get(row.shapeId);
        if (!shape) throw Error('缺少补给造型配置：' + (sitting?.shapeId ?? row.shapeId));
        const indexes = supplyBoardIndexes(shape.cells, pos);
        if (!indexes) throw Error('英雄补给位置超出棋盘');
        for (const index of indexes) {
          if (board[index] !== null) throw Error('英雄补给位置重叠');
          board[index] = uid;
        }
        placed.set(uid, { heroId, heroName: name, pos });
      }
      heroes.push({
        heroId,
        name,
        star: Number(hero.star ?? 0),
        occupied: board.filter(Boolean).length,
        board,
      });
    }

    for (const [uid, location] of placed) Object.assign(byUid.get(uid), location);
    return { rows: [...byUid.values()], heroes, hint: '', attrNotes };
  }

  async function load(current) {
    current();
    const [warehouse, allHeroes] = await Promise.all([
      client.request('SuppliesRequest', {}, 'SuppliesResponse', 12000, current),
      client.request('AllHeroRequest', {}, 'AllHeroResponse', 12000, current),
    ]);
    if (!Array.isArray(warehouse?.Supply ?? warehouse?.supply)) throw Error('未能读取补给仓库');
    if (!Array.isArray(allHeroes?.heroes)) throw Error('未能读取英雄补给位置');
    current();
    return buildView(warehouse, allHeroes);
  }

  function read(schedule, current) {
    return schedule(async () => load(current));
  }

  async function place(input, schedule, current) {
    const uid = uidText(input?.uid);
    const heroId = typeof input?.heroId === 'string' ? input.heroId : '';
    const pos = input?.pos;
    if (!uid) throw Error('请选择要摆放的补给');
    if (!heroId) throw Error('请选择要摆放到的英雄');
    if (!Number.isInteger(pos) || pos < 0 || pos >= SUPPLY_BOARD_CELLS) throw Error('摆放位置无效');
    return schedule(async () => {
      const before = await load(current);
      const target = before.rows.find(row => row.uid === uid);
      if (!target) throw Error('补给仓库里找不到这件补给');
      if (target.heroId) throw Error(`这件补给已装备在${target.heroName}身上，请先取下`);
      if (!target.cells.length) throw Error('补给造型未知，无法摆放');
      const hero = before.heroes.find(item => item.heroId === heroId);
      if (!hero) throw Error('找不到要摆放的英雄');
      const indexes = supplyBoardIndexes(target.cells, pos);
      if (!indexes) throw Error('这个位置放不下：补给会超出棋盘');
      if (indexes.some(index => hero.board[index] !== null)) throw Error('这个位置放不下：与已有补给重叠');
      await client.sendWatch('PutOnSupplyRequest', { heroId, uid: wireUid(uid), pos }, {
        window: 900, beforeSend: current,
      });
      const after = await load(current);
      const saved = after.rows.find(row => row.uid === uid);
      if (saved?.heroId !== heroId || saved.pos !== pos) throw Error('服务端未确认摆放，请刷新后重试');
      return after;
    });
  }

  async function takeOff(input, schedule, current) {
    const uid = uidText(input?.uid);
    const heroId = typeof input?.heroId === 'string' ? input.heroId : '';
    if (!uid) throw Error('请选择要取下的补给');
    if (!heroId) throw Error('请选择补给所属的英雄');
    return schedule(async () => {
      const before = await load(current);
      const target = before.rows.find(row => row.uid === uid);
      if (!target) throw Error('补给仓库里找不到这件补给');
      if (!target.heroId) throw Error('这件补给没有装备在英雄身上');
      if (target.heroId !== heroId) throw Error('这件补给不属于该英雄，请刷新后重试');
      await client.sendWatch('TakeOffSupplyRequest', { heroId, uid: wireUid(uid) }, {
        window: 900, beforeSend: current,
      });
      const after = await load(current);
      const saved = after.rows.find(row => row.uid === uid);
      if (!saved) throw Error('取下后没有读回这件补给');
      if (saved.heroId) throw Error('服务端未确认取下，请刷新后重试');
      return after;
    });
  }

  async function takeOffAll(input, schedule, current) {
    const heroId = typeof input?.heroId === 'string' ? input.heroId : '';
    if (!heroId) throw Error('请选择要取下补给的英雄');
    return schedule(async () => {
      const before = await load(current);
      const hero = before.heroes.find(item => item.heroId === heroId);
      if (!hero) throw Error('找不到要取下补给的英雄');
      if (hero.occupied === 0) throw Error('这个英雄没有已摆放的补给');
      await client.sendWatch('TakeOffAllSupplyRequest', { heroId }, { window: 900, beforeSend: current });
      const after = await load(current);
      const left = after.heroes.find(item => item.heroId === heroId);
      if (!left) throw Error('取下后没有读回英雄补给盘');
      if (left.occupied > 0) throw Error('服务端未确认全部取下，请刷新后重试');
      return after;
    });
  }

  return { read, place, takeOff, takeOffAll };
}
