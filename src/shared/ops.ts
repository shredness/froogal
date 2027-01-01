import { baseUnit, planLine, planList } from './pricing.ts';
import { addDays } from './fresh.ts';
import { applyCodeOffer, MAX_CODES, MAX_RECEIPT_LINES, type ReceiptLine } from './receipts.ts';
import { sameBarcode } from './barcode.ts';
import { validTemplate } from './storesearch.ts';
import { SOURCES, UNITS, type Item, type Line, type Offer, type Pack, type State, type Store, type StoreCode, type Unit } from './types.ts';

// Every change is an op. Phones queue ops while offline and the server applies
// them in arrival order, so two people never overwrite each other's whole list.

export type Action =
  | { type: 'addLine'; listId: string; lineId: string; text: string; qty: number; date: string; /** Straight onto next week's list. */ next?: true }
  | { type: 'editLine'; listId: string; lineId: string; text: string; qty: number; date: string }
  | { type: 'pickItem'; listId: string; lineId: string; itemId: string; date: string }
  | { type: 'removeLine'; listId: string; lineId: string }
  | { type: 'moveLine'; listId: string; lineId: string; to: 'this' | 'next'; date: string }
  | { type: 'tick'; listId: string; lineId: string; done: boolean }
  | { type: 'notHere'; listId: string; lineId: string; date: string }
  | { type: 'setReady'; listId: string; ready: boolean }
  | { type: 'finalize'; listId: string; date: string }
  | { type: 'resplit'; listId: string; date: string }
  | { type: 'reopen'; listId: string }
  | { type: 'finish'; listId: string }
  | { type: 'newList'; listId: string; newId: string }
  | { type: 'putItem'; item: Omit<Item, 'offers'> }
  | { type: 'deleteItem'; itemId: string }
  | { type: 'setOffer'; itemId: string; priceKey: string; offer: Offer | null }
  | { type: 'addPack'; itemId: string; pack: Pack }
  | { type: 'setStores'; stores: Store[] }
  | { type: 'setMaxStops'; value: number | null }
  | { type: 'setMinStopSavings'; value: number | null }
  | { type: 'setBulkRatio'; value: number | null }
  | { type: 'addReceipt'; receiptId: string; priceKey: string; date: string; lines: ReceiptLine[] }
  | {
    type: 'linkCode'; priceKey: string; code: string;
    /** Without a pack size the item gets the receipt price but no unit price until one is added. */
    link: { itemId: string; size?: number; unit?: Unit } | { ignore: true } | null;
  };

export type Op = Action & { id: string };

export const MAX_LINES = 300;
export const MAX_ITEMS = 1000;
export const MAX_STORES = 20;
export const MAX_PACKS = 30;

export interface Context {
  by: string;
  at: string;
}

function relock(state: State, line: Line, date: string) {
  if (state.list.status === 'open' || line.done) return;
  // Stay within the stops already chosen when the list was finalized.
  const limited = state.maxStops || state.minStopSavings;
  const used = limited
    ? [...new Set(state.list.lines.filter((l) => l !== line).flatMap((l) => l.plan?.priceKey ?? []))]
    : [];
  if (state.maxStops && used.length >= state.maxStops) {
    line.plan = planLine(line, state, date, used);
    return;
  }
  // A late line does not open a new stop for a small saving.
  const free = planLine(line, state, date);
  if (state.minStopSavings && used.length && free.priceKey && !used.includes(free.priceKey)) {
    const stay = planLine(line, state, date, used);
    const extra = stay.unitPrice && free.unitPrice && free.price
      ? (stay.unitPrice / free.unitPrice - 1) * free.price * line.qty
      : Infinity;
    if (stay.priceKey && extra < state.minStopSavings) {
      line.plan = stay;
      return;
    }
  }
  line.plan = free;
}

/** Take a line off this trip and onto next week's list. */
function putOff(state: State, line: Line) {
  state.list.lines = state.list.lines.filter((l) => l !== line);
  delete line.plan;
  delete line.missing;
  (state.next ??= []).push(line);
}

function lockUnticked(state: State, date: string) {
  const open = state.list.lines.filter((l) => !l.done);
  const plans = planList(open, state, date);
  for (const line of open) line.plan = plans.get(line.id);
}

/**
 * A looked-up price is only kept if its unit price can be set against the
 * item's other prices: it needs a pack size, in the same unit group (oz, fl oz
 * or ct) as theirs. Prices you type yourself are always kept.
 */
export function comparable(item: Item, priceKey: string, offer: Offer): boolean {
  if (offer.source !== 'lookup') return true;
  if (!offer.size || !offer.unit) return false;
  const others = Object.entries(item.offers)
    .filter(([key, o]) => key !== priceKey && o.size && o.unit)
    .map(([, o]) => baseUnit(o.unit!));
  return !others.length || others.includes(baseUnit(offer.unit));
}

/**
 * A phone that was offline may send a price after someone saved a newer one.
 * The newest look at the shelf wins, whatever order they arrive in. A saved
 * date in the future (a phone with a wrong clock) does not block anything.
 */
const outdated = (now: Offer | undefined, offer: Offer, at: string) =>
  !!now && now.seen > offer.seen && now.seen <= addDays(at.slice(0, 10), 1);

const cents = (n: number) => Math.round(n * 100) / 100;

/**
 * Remember what a receipt says each product cost. A linked product with a pack
 * size also prices its item, unless the item already has a newer price there,
 * so loading old receipts never undoes a fresh one.
 */
function addReceipt(state: State, op: Extract<Action, { type: 'addReceipt' }>) {
  const codes = (state.codes ??= []);
  const touched = new Set<StoreCode>();
  for (const line of op.lines) {
    // By weight, the price is for one lb (or kg, or oz); otherwise for one pack.
    const each = line.weight ? line.weight.size : line.qty;
    const price = cents(line.amount / each);
    const sale = line.savings > 0 ? cents((line.amount - line.savings) / each) : undefined;
    if (!(price > 0)) continue;
    let code = codes.find((c) => c.priceKey === op.priceKey && c.code === line.code);
    if (!code) {
      if (codes.length >= MAX_CODES) continue;
      code = { priceKey: op.priceKey, code: line.code, text: line.text, last: { date: op.date, price }, receipts: 0 };
      codes.push(code);
    }
    if (!touched.has(code)) code.receipts++;
    touched.add(code);
    if (op.date >= code.last.date) {
      code.last = { date: op.date, price, ...(sale === undefined ? {} : { sale }), ...(line.weight ? { per: line.weight.unit } : {}) };
      code.text = line.text;
    }
  }
  return [...touched].map((c) => applyCodeOffer(state, c)).filter((x) => x !== null);
}

/** Item prices an op wrote from receipts, so the server can keep their history. */
export function receiptPrices(state: State, op: Op): { itemId: string; priceKey: string }[] {
  if (op.type === 'addReceipt') {
    const codes = new Set(op.lines.map((l) => l.code));
    return (state.codes ?? []).filter((c) => c.priceKey === op.priceKey && codes.has(c.code))
      .map((c) => ({ itemId: c.itemId ?? '', priceKey: c.priceKey }))
      .filter((x) => state.items.find((i) => i.id === x.itemId)?.offers[x.priceKey]?.source === 'receipt');
  }
  if (op.type === 'linkCode' && op.link && 'itemId' in op.link) {
    const offer = state.items.find((i) => i.id === (op.link as { itemId: string }).itemId)?.offers[op.priceKey];
    return offer?.source === 'receipt' ? [{ itemId: op.link.itemId, priceKey: op.priceKey }] : [];
  }
  return [];
}

/** Apply an op in place. Ops that no longer make sense are ignored. */
export function applyOp(state: State, op: Op, ctx: Context): void {
  const list = state.list;
  const find = (id: string) => list.lines.find((l) => l.id === id);
  const later = (id: string) => state.next?.find((l) => l.id === id);
  // A change meant for an earlier list is ignored, except to a line put off from it that is on this list now.
  const earlier = 'listId' in op && op.listId !== list.id;
  if (earlier) {
    const carried = (op.type === 'editLine' || op.type === 'pickItem' || op.type === 'removeLine') && (find(op.lineId) || later(op.lineId));
    if (!carried && !(op.type === 'addLine' && op.next)) return;
  }

  switch (op.type) {
    case 'addLine': {
      if (find(op.lineId) || later(op.lineId)) return;
      const line: Line = { id: op.lineId, text: op.text, qty: op.qty, addedBy: ctx.by };
      // "Next week" sent late, after that list was started, means the list that is open now.
      if (op.next && (!earlier || list.status === 'done')) {
        if ((state.next?.length ?? 0) < MAX_LINES) (state.next ??= []).push(line);
        return;
      }
      if (list.status === 'done' || list.lines.length >= MAX_LINES) return;
      list.lines.push(line);
      relock(state, line, op.date);
      return;
    }
    case 'editLine': {
      const waiting = later(op.lineId);
      if (waiting) {
        if (waiting.text !== op.text) delete waiting.itemId;
        waiting.text = op.text;
        waiting.qty = op.qty;
        return;
      }
      const line = find(op.lineId);
      if (!line || line.done || list.status === 'done') return;
      if (line.text !== op.text) delete line.itemId;
      line.text = op.text;
      line.qty = op.qty;
      relock(state, line, op.date);
      return;
    }
    case 'pickItem': {
      const waiting = later(op.lineId);
      if (waiting) {
        waiting.itemId = op.itemId;
        return;
      }
      const line = find(op.lineId);
      if (!line || line.done || list.status === 'done') return;
      line.itemId = op.itemId;
      relock(state, line, op.date);
      return;
    }
    case 'removeLine':
      if (later(op.lineId)) state.next = state.next!.filter((l) => l.id !== op.lineId);
      else if (list.status !== 'done') list.lines = list.lines.filter((l) => l.id !== op.lineId);
      return;
    case 'moveLine': {
      if (op.to === 'next') {
        // Allowed on a finished list too, so a phone that was offline does not lose the item.
        const line = find(op.lineId);
        if (!line || line.done || (state.next?.length ?? 0) >= MAX_LINES) return;
        putOff(state, line);
        return;
      }
      const line = later(op.lineId);
      if (!line || list.status === 'done' || list.lines.length >= MAX_LINES) return;
      state.next = state.next!.filter((l) => l !== line);
      list.lines.push(line);
      relock(state, line, op.date);
      return;
    }
    case 'tick': {
      // Bought by a phone that was offline while someone else closed the trip or put the item off.
      const bought = op.done && list.status !== 'open' && later(op.lineId);
      if (bought) {
        state.next = state.next!.filter((l) => l !== bought);
        list.lines.push(bought);
        relock(state, bought, ctx.at.slice(0, 10));
        bought.done = { by: ctx.by, at: ctx.at };
        if (list.status === 'final') list.status = 'shopping';
        return;
      }
      const line = find(op.lineId);
      if (!line || (list.status !== 'final' && list.status !== 'shopping')) return;
      if (op.done) line.done ??= { by: ctx.by, at: ctx.at };
      else delete line.done;
      list.status = list.lines.some((l) => l.done) ? 'shopping' : 'final';
      return;
    }
    case 'finalize':
      if (list.status !== 'open' || !list.lines.length) return;
      lockUnticked(state, op.date);
      list.status = list.lines.some((l) => l.done) ? 'shopping' : 'final';
      list.finalizedOn = op.date;
      delete list.ready;
      return;
    case 'resplit':
      if (list.status === 'final' || list.status === 'shopping') lockUnticked(state, op.date);
      return;
    case 'reopen':
      if (list.status === 'open') return;
      list.status = 'open';
      delete list.finalizedOn;
      delete list.finished;
      // Ticked lines keep the record of where they were bought.
      for (const line of list.lines) {
        if (line.done) continue;
        delete line.plan;
        delete line.missing;
      }
      return;
    case 'notHere': {
      // The store did not have it: send it to the next-best stop.
      const line = find(op.lineId);
      const key = line?.plan?.priceKey;
      if (!line || !key || line.done || (list.status !== 'final' && list.status !== 'shopping')) return;
      line.missing = [...new Set([...(line.missing ?? []), key])].slice(0, MAX_STORES);
      relock(state, line, op.date);
      return;
    }
    case 'setReady':
      if (list.status !== 'open') return;
      if (op.ready) list.ready ??= { by: ctx.by, at: ctx.at };
      else delete list.ready;
      return;
    case 'finish':
      if (list.status !== 'final' && list.status !== 'shopping') return;
      list.status = 'done';
      list.finished = ctx.at;
      // What was not bought is still needed. None is dropped, even past the usual limit.
      for (const line of list.lines.filter((l) => !l.done)) putOff(state, line);
      return;
    case 'newList':
      if (list.status !== 'done') return;
      state.list = { id: op.newId, status: 'open', lines: state.next ?? [] };
      delete state.next;
      return;
    case 'putItem': {
      const old = state.items.find((i) => i.id === op.item.id);
      if (old) {
        // Changing or clearing the barcode by hand undoes a scan onto the wrong item.
        const was = old.barcode;
        if (was && was !== op.item.barcode && !op.item.packs) old.packs = old.packs?.filter((p) => !sameBarcode(p.barcode, was));
        Object.assign(old, op.item);
        if (!old.packs?.length) delete old.packs;
        if (op.item.barcode === undefined) delete old.barcode;
      }
      else if (state.items.length < MAX_ITEMS) state.items.push({ ...op.item, offers: {} });
      return;
    }
    case 'deleteItem':
      state.items = state.items.filter((i) => i.id !== op.itemId);
      for (const code of state.codes ?? []) {
        if (code.itemId !== op.itemId) continue;
        delete code.itemId;
        delete code.size;
        delete code.unit;
      }
      return;
    case 'setOffer': {
      const item = state.items.find((i) => i.id === op.itemId);
      if (!item) return;
      if (op.offer && !comparable(item, op.priceKey, op.offer)) return;
      if (op.offer && outdated(item.offers[op.priceKey], op.offer, ctx.at)) return;
      if (!op.offer) delete item.offers[op.priceKey];
      else item.offers[op.priceKey] = op.offer;
      return;
    }
    case 'addPack': {
      const item = state.items.find((i) => i.id === op.itemId);
      if (!item) return;
      // A barcode is one product: scanning it onto another item moves it.
      for (const i of state.items) {
        if (i.packs) i.packs = i.packs.filter((p) => !sameBarcode(p.barcode, op.pack.barcode));
        if (i !== item && i.barcode && sameBarcode(i.barcode, op.pack.barcode)) delete i.barcode;
      }
      item.packs = [...(item.packs ?? []), op.pack].slice(-MAX_PACKS);
      item.barcode ??= op.pack.barcode;
      return;
    }
    case 'setStores':
      state.stores = op.stores;
      return;
    case 'setMaxStops':
      state.maxStops = op.value;
      return;
    case 'setMinStopSavings':
      state.minStopSavings = op.value;
      return;
    case 'setBulkRatio':
      state.bulkRatio = op.value;
      return;
    case 'addReceipt':
      addReceipt(state, op);
      return;
    case 'linkCode': {
      const code = state.codes?.find((c) => c.priceKey === op.priceKey && c.code === op.code);
      if (!code) return;
      delete code.itemId;
      delete code.size;
      delete code.unit;
      delete code.ignore;
      if (op.link && 'ignore' in op.link) code.ignore = true;
      else if (op.link) {
        if (!state.items.some((i) => i.id === (op.link as { itemId: string }).itemId)) return;
        Object.assign(code, op.link);
        applyCodeOffer(state, code);
      }
      return;
    }
  }
}

// ---- validation: the server is public, so nothing unchecked reaches state ----

type Check = (v: unknown) => boolean;

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (max: number, min = 0): Check => (v) =>
  typeof v === 'string' && v.length >= min && v.length <= max;
const id: Check = (v) =>
  typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v) && !(v in Object.prototype);
const int = (min: number, max: number): Check => (v) =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const num: Check = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100000;
const bool: Check = (v) => typeof v === 'boolean';
const date: Check = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const oneOf = (values: readonly string[]): Check => (v) => values.includes(v as string);
const optional = (c: Check): Check => (v) => v === undefined || c(v);
const nullable = (c: Check): Check => (v) => v === null || c(v);

/** Exact shape: every listed key passes and there are no others. */
const shape = (spec: Record<string, Check>): Check => (v) =>
  isObj(v) &&
  Object.keys(v).every((k) => Object.hasOwn(spec, k)) &&
  Object.entries(spec).every(([k, c]) => c(v[k]));

const offer = shape({
  price: optional(num),
  size: optional(num),
  unit: optional(oneOf(UNITS)),
  sale: optional(num),
  saleEnd: optional(date),
  clipRequired: optional(bool),
  clipped: optional(bool),
  source: oneOf(SOURCES),
  seen: date,
});
const barcode: Check = (v) => typeof v === 'string' && /^\d{8,14}$/.test(v);
const pack = shape({ barcode, size: optional((v) => num(v) && (v as number) > 0), unit: optional(oneOf(UNITS)) });
const item = shape({
  id,
  brand: str(80),
  product: str(80, 1),
  variant: str(80),
  aliases: str(300),
  perishable: bool,
  genericOk: bool,
  barcode: optional(barcode),
  packs: optional((v) => Array.isArray(v) && v.length <= MAX_PACKS && v.every(pack)),
});
const coord = (limit: number): Check => (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= limit;
const store = shape({
  id, name: str(80, 1), chain: str(80), address: str(200), priceKey: id, lat: optional(coord(90)), lon: optional(coord(180)),
  searchUrl: optional(validTemplate),
});
const stores: Check = (v) => Array.isArray(v) && v.length <= MAX_STORES && v.every(store);

const storeCode: Check = (v) => typeof v === 'string' && /^[A-Z0-9 ]{1,40}$/.test(v);
const receiptLine = shape({
  code: storeCode,
  text: str(80, 1),
  qty: int(1, 99),
  amount: (v) => num(v) && (v as number) > 0,
  savings: num,
  weight: optional(shape({ size: (v) => num(v) && (v as number) > 0, unit: oneOf(['lb', 'kg', 'oz']) })),
});
const receiptLines: Check = (v) =>
  Array.isArray(v) && v.length >= 1 && v.length <= MAX_RECEIPT_LINES && v.every(receiptLine) &&
  v.every((l: ReceiptLine) => l.savings < l.amount);
const codeLink: Check = (v) =>
  v === null || shape({ ignore: (x) => x === true })(v) || shape({ itemId: id })(v) ||
  shape({ itemId: id, size: (x) => num(x) && (x as number) > 0, unit: oneOf(UNITS) })(v);

const line = { listId: id, lineId: id };
const text = { text: str(120, 1), qty: int(1, 99), date };

const ACTIONS: Record<Action['type'], Record<string, Check>> = {
  addLine: { ...line, ...text, next: optional((v) => v === true) },
  editLine: { ...line, ...text },
  pickItem: { ...line, itemId: id, date },
  removeLine: line,
  moveLine: { ...line, to: oneOf(['this', 'next']), date },
  tick: { ...line, done: bool },
  setReady: { listId: id, ready: bool },
  notHere: { ...line, date },
  finalize: { listId: id, date },
  resplit: { listId: id, date },
  reopen: { listId: id },
  finish: { listId: id },
  newList: { listId: id, newId: id },
  putItem: { item },
  deleteItem: { itemId: id },
  setOffer: { itemId: id, priceKey: id, offer: nullable(offer) },
  addPack: { itemId: id, pack },
  setStores: { stores },
  setMaxStops: { value: nullable(int(1, MAX_STORES)) },
  setMinStopSavings: { value: nullable(num) },
  setBulkRatio: { value: nullable(int(2, 20)) },
  addReceipt: { receiptId: id, priceKey: id, date, lines: receiptLines },
  linkCode: { priceKey: id, code: storeCode, link: codeLink },
};

export function isOp(v: unknown): v is Op {
  if (!isObj(v) || typeof v.type !== 'string' || !Object.hasOwn(ACTIONS, v.type)) return false;
  return shape({ id, type: () => true, ...ACTIONS[v.type as Action['type']] })(v);
}
