// 补给：仓库补给、造型（3/4 格，不可旋转）、额外属性，以及每个英雄的 6×6 补给盘。
// 数据来自 SuppliesRequest（DispSupply）和 AllHeroRequest（DisplayHero.sups）。
// 造型坐标来自 HeroSupplyShapeCfg.gridPos，格式为「x,y」；棋盘位置 pos = y * 6 + x。
import { createHash } from 'node:crypto';
import { iconEntry } from './art.mjs';
import { uidText, wireUid } from './hero-equipment.mjs';
import { attrTables, bestRating, computeAttrs, computeBase, enhanceNames, RATING_LETTERS } from './item-attrs.mjs';
import { attributeNotes } from './attr-notes.mjs';
import { planSupplyBatch, validateSupplyPlan } from './supply-batch-planner.mjs';

export const SUPPLY_BOARD_SIZE = 6;
export const SUPPLY_BOARD_CELLS = SUPPLY_BOARD_SIZE * SUPPLY_BOARD_SIZE;
const rows = (config, table) => config?.tables?.[table]?.data ?? [];

function batchError(message, code, status = 400) {
  return Object.assign(new Error(message), { code, status });
}

export function supplySnapshotFingerprint(view) {
  const payload = {
    rows: [...view.rows].sort((a, b) => a.uid.localeCompare(b.uid)),
    heroes: view.heroes.map(hero => ({
      heroId: hero.heroId, name: hero.name, star: hero.star, occupied: hero.occupied, board: hero.board,
    })),
    catalog: view.attrCatalog ?? [],
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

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

export function createGameSupplies(client, { config, heroAvatar = () => null } = {}) {
  const tables = attrTables(config);
  const names = enhanceNames(client.protocol);
  const attrNotes = attributeNotes(config);
  const definitions = new Map(rows(config, 'HeroSupplyCfg').filter(row => row?.id).map(row => [row.id, row]));
  const shapes = shapeTable(config);
  const heroNames = new Map(rows(config, 'HeroCfg').filter(row => row?.id).map(row => [row.id, row.name]));
  const configuredAttrCatalog = [];
  const catalogNames = new Set();
  for (const row of rows(config, 'AdditionAttrOverviewCfg')) {
    if (typeof row?.name !== 'string' || !row.name || catalogNames.has(row.name)) continue;
    catalogNames.add(row.name);
    configuredAttrCatalog.push({ name: row.name, type: row.type ?? '数值', note: attrNotes[row.name] ?? '' });
  }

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
        avatar: heroAvatar(heroId)?.thumb ?? '',
        star: Number(hero.star ?? 0),
        occupied: board.filter(Boolean).length,
        board,
      });
    }

    for (const [uid, location] of placed) Object.assign(byUid.get(uid), location);
    const supplyRows = [...byUid.values()];
    const supplyAttrs = new Set(supplyRows.flatMap(row => row.attrs.map(entry => entry.name)));
    // 一键补给与补给页属性筛选同口径：只列出当前补给实际携带的额外属性，
    // 不把 AdditionAttrOverviewCfg 中仅供装备或徽章使用的属性也当成本次可配置项。
    const attrCatalog = configuredAttrCatalog.filter(entry => supplyAttrs.has(entry.name));
    const view = { rows: supplyRows, heroes, hint: '', attrNotes, attrCatalog };
    view.fingerprint = supplySnapshotFingerprint(view);
    return view;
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

  // 只生成虚拟方案；不写账号。快照在队列/只读插槽轮到后才读取，供页面基于同一份数据微调。
  async function preview(input, schedule, current) {
    return schedule(async () => {
      const snapshot = await load(current);
      const plan = planSupplyBatch({ rows: snapshot.rows, heroes: snapshot.heroes, rules: input });
      return { snapshot, plan };
    });
  }

  const locations = view => new Map(view.rows.map(row => [row.uid, { heroId: row.heroId, pos: row.pos }]));
  const sameLocations = (left, right) => left.size === right.size && [...left].every(([uid, value]) =>
    right.get(uid)?.heroId === value.heroId && right.get(uid)?.pos === value.pos);

  // 一个队列任务内先复读并核对指纹，再先取后放，逐件回读。中途停止时不回滚、不重试未知结果。
  async function execute(input, schedule, current) {
    return schedule(async () => {
      const before = await load(current);
      if (typeof input?.fingerprint !== 'string' || input.fingerprint !== before.fingerprint) {
        throw batchError('补给或英雄补给盘已变化，请重新读取并生成方案', 'supply-batch-stale', 409);
      }
      const validated = validateSupplyPlan({
        rows: before.rows, heroes: before.heroes, rules: input.rules, plan: input.plan,
      });
      const partial = validated.heroes.some(hero => hero.emptyCells > 0);
      if (partial && input.allowPartial !== true) {
        throw batchError('方案没有铺满所选英雄，请确认只执行已铺满的部分', 'supply-batch-partial', 400);
      }
      const selected = new Set(validated.rules.heroes.map(hero => hero.heroId));
      const final = new Map();
      for (const hero of validated.heroes) {
        for (const placement of hero.placements) final.set(placement.uid, { heroId: hero.heroId, pos: placement.pos });
      }
      const unchanged = new Set(before.rows.filter(row => {
        const target = final.get(row.uid);
        return target && target.heroId === row.heroId && target.pos === row.pos;
      }).map(row => row.uid));
      const removals = [];
      for (const hero of validated.rules.heroes) {
        for (const row of before.rows) {
          if (row.heroId === hero.heroId && !unchanged.has(row.uid)) {
            removals.push({ kind: 'off', uid: row.uid, heroId: row.heroId });
          }
        }
      }
      for (const row of before.rows) {
        if (row.heroId && !selected.has(row.heroId) && final.has(row.uid)) {
          removals.push({ kind: 'off', uid: row.uid, heroId: row.heroId });
        }
      }
      removals.sort((a, b) => a.uid.localeCompare(b.uid));
      const additions = [];
      for (const hero of validated.heroes) {
        for (const placement of [...hero.placements].sort((a, b) => a.pos - b.pos)) {
          const row = before.rows.find(item => item.uid === placement.uid);
          if (!unchanged.has(placement.uid)) {
            additions.push({
              kind: 'on', uid: placement.uid, heroId: hero.heroId, pos: placement.pos, name: row?.name ?? placement.uid,
            });
          }
        }
      }
      const operations = [...removals, ...additions];
      if (!operations.length) throw batchError('方案没有需要执行的改动', 'supply-batch-noop', 400);

      let expected = locations(before);
      let view = before;
      let completed = 0;
      const steps = [];
      const report = (ok, stopped, message) => ({
        ok, stopped, message, completed, total: operations.length, steps, view,
      });
      for (const [index, operation] of operations.entries()) {
        const step = {
          index: index + 1, kind: operation.kind, uid: operation.uid, heroId: operation.heroId,
          ...(operation.pos === undefined ? {} : { pos: operation.pos }),
        };
        let sendError;
        try {
          const body = operation.kind === 'off'
            ? { heroId: operation.heroId, uid: wireUid(operation.uid) }
            : { heroId: operation.heroId, uid: wireUid(operation.uid), pos: operation.pos };
          await client.sendWatch(operation.kind === 'off' ? 'TakeOffSupplyRequest' : 'PutOnSupplyRequest', body, {
            window: 900, beforeSend: current,
          });
        } catch (error) {
          sendError = error;
        }
        let after;
        try {
          after = await load(current);
        } catch (error) {
          steps.push({ ...step, ok: false, error: sendError?.message ?? error.message, stateUnavailable: true });
          return report(false, 'readback', `第 ${step.index} 步后无法读取账号状态：${error.message}`);
        }
        const next = new Map(expected);
        if (operation.kind === 'off') next.set(operation.uid, { heroId: '', pos: null });
        else next.set(operation.uid, { heroId: operation.heroId, pos: operation.pos });
        const actual = locations(after);
        const target = next.get(operation.uid);
        const achieved = actual.get(operation.uid)?.heroId === target.heroId && actual.get(operation.uid)?.pos === target.pos;
        if (sendError) {
          steps.push({ ...step, ok: false, confirmed: achieved, error: sendError.message });
          view = after;
          return report(false, 'send', `第 ${step.index} 步发送结果异常：${sendError.message}`);
        }
        if (!achieved) {
          steps.push({ ...step, ok: false, error: '服务端未确认这一步' });
          view = after;
          return report(false, 'confirm', `第 ${step.index} 步未被服务端确认，已停止后续操作`);
        }
        if (!sameLocations(next, actual)) {
          steps.push({ ...step, ok: true, error: '执行期间其他补给位置发生变化' });
          view = after;
          return report(false, 'drift', `第 ${step.index} 步已确认，但补给盘出现其他变化，已停止后续操作`);
        }
        expected = next;
        view = after;
        completed++;
        steps.push({ ...step, ok: true });
      }
      return report(true, '', `已完成 ${operations.length} 步补给调整`);
    });
  }

  return { read, place, takeOff, takeOffAll, preview, execute };
}
