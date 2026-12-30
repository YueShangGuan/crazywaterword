// 与游戏客户端模型一致：连接后的全量响应初始化，之后用 WS 推送增量更新。
// 缓存只用于家园状态的规划与确认；任何缺失、过期或结果未知都会回退到真实读取。
const stores = new WeakMap();
const TTL_MS = 15 * 60_000;
const HOME_SHOP_TYPE = 15;

const clone = value => value === undefined ? undefined : structuredClone(value);
const numeric = value => typeof value === 'number' ? value : value && typeof value === 'object' && typeof value.low === 'number'
  ? (value.high ?? 0) * 4294967296 + (value.low >>> 0) : Number(value) || 0;
const list = value => Array.isArray(value) ? value : [];

function reset(store) {
  store.seeded = Object.create(null);
  store.pendingShop.length = 0;
  bump(store);
}

function bump(store) {
  store.revision++;
  for (const wake of [...store.waiters]) {
    try { wake(); } catch { /* A waiter cannot affect protocol state. */ }
  }
}

function seed(store, key, body) {
  store.seeded[key] = { at: Date.now(), body: clone(body) };
}

function updateCell(workshop, cell) {
  if (!workshop || cell?.cellId === undefined) return false;
  const cells = (workshop.cells ??= []);
  const index = cells.findIndex(row => row?.cellId === cell.cellId);
  if (index >= 0) cells[index] = clone(cell);
  else cells.push(clone(cell));
  return true;
}

function updateOrders(workshop, orders, slotCount) {
  if (!workshop) return false;
  const current = (workshop.orders ??= []);
  let changed = false;
  for (const order of list(orders)) {
    if (order?.slot === undefined) continue;
    const index = current.findIndex(row => row?.slot === order.slot);
    const next = clone(order);
    if (index >= 0) current[index] = next;
    else current.push(next);
    changed = true;
  }
  current.sort((a, b) => numeric(a?.slot) - numeric(b?.slot));
  if (slotCount !== undefined && slotCount !== null) {
    workshop.slotCount = slotCount;
    changed = true;
  }
  return changed;
}

function removeOrders(workshop, body) {
  if (!workshop) return false;
  const slots = new Set(list(body?.slots).map(slot => numeric(slot)));
  if (slots.size) workshop.orders = list(workshop.orders).filter(order => !slots.has(numeric(order?.slot)));
  if (body?.finishOrderCount !== undefined && body.finishOrderCount !== null) {
    workshop.finishOrderCount = body.finishOrderCount;
  }
  return true;
}

function handle(store, name, body) {
  let changed = false;
  switch (name) {
    case 'SCDailyTaskReset':
      reset(store);
      return;
    case 'AllItemResponse':
      seed(store, 'item', { ...body, items: list(body.items) });
      changed = true;
      break;
    case 'SCUpdateItem': {
      const seeded = store.seeded.item;
      if (!seeded) break;
      const items = (seeded.body.items ??= []);
      for (const row of list(body.items)) {
        if (typeof row?.itemId !== 'string') continue;
        const index = items.findIndex(item => item?.itemId === row.itemId);
        if (numeric(row.num) <= 0) {
          if (index >= 0) items.splice(index, 1);
          else continue;
        } else if (index >= 0) items[index] = clone(row);
        else items.push(clone(row));
        changed = true;
      }
      break;
    }
    case 'AllResourceResponse':
      seed(store, 'resource', { ...body, list: list(body.list) });
      changed = true;
      break;
    case 'SCUpdateResource': {
      const seeded = store.seeded.resource;
      if (!seeded) break;
      const rows = (seeded.body.list ??= []);
      for (const row of list(body.list)) {
        if (row?.res === undefined) continue;
        const index = rows.findIndex(item => numeric(item?.res) === numeric(row.res));
        if (index >= 0) rows[index] = clone(row);
        else rows.push(clone(row));
        changed = true;
      }
      break;
    }
    case 'CounterInfoResponse':
      seed(store, 'counter', { ...body, counters: list(body.counters) });
      changed = true;
      break;
    case 'SCCounterUpdate': {
      const seeded = store.seeded.counter;
      if (!seeded) break;
      const info = body.info ?? body;
      if (typeof info?.type !== 'string') break;
      const rows = (seeded.body.counters ??= []);
      const index = rows.findIndex(row => row?.type === info.type);
      if (index >= 0) rows[index] = { ...rows[index], ...clone(info) };
      else rows.push(clone(info));
      changed = true;
      break;
    }
    case 'HomelandResponse':
      seed(store, 'home', { ...body, task: list(body.task), orna: list(body.orna) });
      changed = true;
      break;
    case 'SCHomelandFeat': {
      const seeded = store.seeded.home;
      if (!seeded || body?.feat === undefined) break;
      seeded.body.feat = body.feat;
      changed = true;
      break;
    }
    case 'SCHomelandOrnaDelete': {
      const seeded = store.seeded.home;
      if (!seeded) break;
      // 家具删除的索引字段未在本工具其它流程中使用；保守起见丢弃缓存，下次真实读取。
      delete store.seeded.home;
      changed = true;
      break;
    }
    case 'DualCombineInfoResponse':
      seed(store, 'workshop', { ...body, cells: list(body.cells), orders: list(body.orders) });
      changed = true;
      break;
    case 'DualCombineMoveResponse':
      for (const cell of list(body?.cells)) if (updateCell(store.seeded.workshop?.body, cell)) changed = true;
      break;
    case 'DualCombineProduceResponse':
      for (const cell of [body?.produceCell, body?.newPiece]) {
        if (cell && updateCell(store.seeded.workshop?.body, cell)) changed = true;
      }
      break;
    case 'SCDualCombineUpdate': {
      const workshop = store.seeded.workshop?.body;
      if (!workshop) break;
      for (const cell of list(body.cells)) if (updateCell(workshop, cell)) changed = true;
      if (body.chestCount !== undefined && body.chestCount !== null) { workshop.chestCount = body.chestCount; changed = true; }
      if (body.newestPieceCfgId !== undefined && body.newestPieceCfgId !== null) {
        workshop.newestPieceCfgId = body.newestPieceCfgId; changed = true;
      }
      break;
    }
    case 'SCDualCombineUpdateOrders': {
      if (updateOrders(store.seeded.workshop?.body, body.orders, body.slotCount)) changed = true;
      break;
    }
    case 'SCDualCombineRemoveOrder': {
      if (removeOrders(store.seeded.workshop?.body, body)) changed = true;
      break;
    }
    case 'ShopInfoResponse': {
      const entry = store.pendingShop.shift();
      if (entry && entry.type === HOME_SHOP_TYPE && Date.now() - entry.at <= 30_000) {
        seed(store, 'shop', { ...body, product: list(body.product) });
        changed = true;
      }
      break;
    }
    case 'AllHeroResponse':
      seed(store, 'hero', { ...body, heroes: list(body.heroes) });
      changed = true;
      break;
    case 'SCUpdateHero':
      delete store.seeded.hero;
      break;
    default:
      break;
  }
  if (changed) bump(store);
}

function attach(client, store) {
  if (store.attached || typeof client.on !== 'function') return;
  store.attached = true;
  client.on('login', () => reset(store));
  client.on('close', () => reset(store));
  client.on('frame', event => {
    if (event?.dir !== 'out' || event.name !== 'ShopInfoRequest') return;
    store.pendingShop.push({ type: numeric(event.body?.type), at: Date.now() });
    if (store.pendingShop.length > 16) store.pendingShop.shift();
  });
  client.on('message', ({ name, body } = {}) => {
    if (!body || typeof body !== 'object') return;
    handle(store, name, body);
  });
}

function inputs(store, { cloneBodies = true } = {}) {
  const now = Date.now();
  const out = {};
  const keys = [['home', 'home'], ['workshop', 'workshop'], ['shop', 'shop'],
    ['counter', 'counterInfo'], ['resource', 'resourceInfo'], ['item', 'itemInfo']];
  for (const [key, name] of keys) {
    const seeded = store.seeded[key];
    if (!seeded?.body || now - seeded.at > TTL_MS) return null;
    out[name] = cloneBodies ? clone(seeded.body) : seeded.body;
  }
  const hero = store.seeded.hero;
  if (hero?.body && now - hero.at <= TTL_MS) out.heroInfo = cloneBodies ? clone(hero.body) : hero.body;
  return out;
}

export function watchHomelandState(client) {
  let store = stores.get(client);
  if (!store) {
    store = { seeded: Object.create(null), pendingShop: [], revision: 0, waiters: new Set(), attached: false };
    stores.set(client, store);
  }
  attach(client, store);
  return {
    get revision() { return store.revision; },
    ready: () => inputs(store, { cloneBodies: false }) !== null,
    inputs: () => inputs(store),
    invalidate: () => { store.seeded = Object.create(null); store.pendingShop.length = 0; },
    waitForChange(since, timeoutMs = 300, settleMs = 12) {
      return new Promise(resolve => {
        let done = false, quiet = null;
        const finish = value => {
          if (done) return;
          done = true;
          clearTimeout(timeout);
          if (quiet) clearTimeout(quiet);
          store.waiters.delete(onChange);
          resolve(value);
        };
        const onChange = () => {
          if (done || store.revision <= since) return;
          if (quiet) clearTimeout(quiet);
          quiet = setTimeout(() => finish(true), settleMs);
        };
        const timeout = setTimeout(() => finish(false), timeoutMs);
        store.waiters.add(onChange);
        onChange();
      });
    },
  };
}
