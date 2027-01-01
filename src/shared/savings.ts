import { daysBetween, isStale, staleDays } from './fresh.ts';
import { itemLabel, words } from './matching.ts';
import { baseFactor, baseUnit, isCostco, priceKeys, priceOn } from './pricing.ts';
import { sizeFromText, type ReceiptLine } from './receipts.ts';
import type { Purchase } from './staples.ts';
import type { Item, Offer, State, StoreCode, Unit } from './types.ts';

// What shopping around really saved. Receipts say what was bought and paid; it
// is set against buying the same amounts at the one store that would have been
// cheapest for the whole trip. Anything without a price on both sides is left
// out and counted as such, so the total can be low but not made up.

/** Receipts this many days after a trip's first one are still the same trip. */
export const TRIP_DAYS = 2;
/** A store can stand in for the whole trip when it prices this share of what can be compared. */
export const MIN_COVER = 0.8;

export interface PricedItem {
  itemId: string;
  priceKey: string;
  offer: Offer;
}

export interface TripLine {
  text: string;
  /** Where it was bought. */
  priceKey: string;
  paid: number;
  /** The same amount at the trip's best single store. */
  there: number;
  perishable: boolean;
}

export interface Trip {
  /** The first and last receipt's day. */
  from: string;
  to: string;
  stores: string[];
  /** Everything on the receipts, before tax. */
  spent: number;
  /** Receipt lines, without the ones marked as not compared. */
  items: number;
  /** The best single store. Unset when nothing could be compared. */
  best?: string;
  /** Against the best single store; negative when that store would have been cheaper. */
  saved: number;
  /** The part of `saved` that is perishables. */
  perishable: number;
  lines: TripLine[];
  /** Why the other lines do not count. */
  left: { unpaired: number; size: number; price: number };
}

const SEP = '\u0000';
const cents = (n: number) => Math.round(n * 100) / 100;
const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((n, x) => n + f(x), 0);

/** How much one pack (or one lb) is, for a receipt line paired with an item. */
function packOf(line: ReceiptLine, code: StoreCode, item: Item): { size: number; unit: Unit } | undefined {
  if (line.weight) return { size: 1, unit: line.weight.unit };
  if (code.size && code.unit) return { size: code.size, unit: code.unit };
  const saved = item.offers[code.priceKey];
  if (saved?.size && saved.unit) return { size: saved.size, unit: saved.unit };
  return sizeFromText(line.text);
}

interface Bought extends TripLine {
  /** What the same amount costs at each store with a fresh price, the one it was bought at included. */
  at: Map<string, number>;
}

/** Every trip, newest first. `history` is every price saved so far. */
export function savings(state: State, purchases: Purchase[], history: PricedItem[]): Trip[] {
  const items = new Map(state.items.map((i) => [i.id, i]));
  const codes = new Map((state.codes ?? []).map((c) => [c.priceKey + SEP + c.code, c]));

  // Every price known for an item at a store, whenever it was seen.
  const seen = new Map<string, Offer[]>();
  const note = (itemId: string, key: string, offer: Offer) => {
    // costco.com is often dearer than the warehouse, which would inflate the saving.
    if (!offer.size || !offer.unit || (offer.source === 'website' && isCostco(state.stores, key))) return;
    const k = itemId + SEP + key;
    const list = seen.get(k);
    if (list) list.push(offer);
    else seen.set(k, [offer]);
  };
  for (const item of state.items) for (const [key, offer] of Object.entries(item.offers)) note(item.id, key, offer);
  for (const { itemId, priceKey, offer } of history) {
    // Receipt prices are read from the receipts below, with the pack size as it is set now.
    // A price someone deleted was wrong, so its past does not count either.
    if (offer.source !== 'receipt' && items.get(itemId)?.offers[priceKey]) note(itemId, priceKey, offer);
  }
  for (const p of purchases) {
    for (const line of p.lines) {
      const code = codes.get(p.priceKey + SEP + line.code);
      const item = code?.itemId && !code.ignore ? items.get(code.itemId) : undefined;
      const pack = item && packOf(line, code!, item);
      if (!pack) continue;
      const each = line.weight ? line.weight.size : line.qty;
      note(item.id, p.priceKey, {
        price: line.amount / each, ...pack, source: 'receipt', seen: p.date,
        ...(line.savings > 0 ? { sale: (line.amount - line.savings) / each, saleEnd: p.date } : {}),
      });
    }
  }

  // Brands that may stand in for each other, as on the shopping list.
  const kind = (i: Item) => words(`${i.variant} ${i.product}`).sort().join(' ');
  const kinds = new Map<string, Item[]>();
  for (const i of state.items) if (i.genericOk) kinds.set(kind(i), [...(kinds.get(kind(i)) ?? []), i]);
  const alike = (i: Item) => (i.genericOk ? kinds.get(kind(i))! : [i]);

  /** The price per base unit at a store around that day: the last one seen by then, or else the first one after. */
  function unitPriceAt(item: Item, key: string, unit: string, date: string): number | undefined {
    let before: { seen: string; price: number } | undefined;
    let after: { seen: string; price: number } | undefined;
    for (const offer of seen.get(item.id + SEP + key) ?? []) {
      if (baseUnit(offer.unit!) !== unit) continue;
      if (offer.seen <= date) {
        const price = isStale(item, offer, date) ? undefined : priceOn(offer, date)?.unitPrice;
        // Two prices from one day: the lower one claims less.
        if (price !== undefined && (!before || offer.seen > before.seen || (offer.seen === before.seen && price < before.price))) before = { seen: offer.seen, price };
      } else if (offer.price && daysBetween(date, offer.seen) <= staleDays(item)) {
        // A sale seen later says nothing about that day.
        const price = offer.price / (offer.size! * baseFactor(offer.unit!));
        if (!after || offer.seen < after.seen || (offer.seen === after.seen && price < after.price)) after = { seen: offer.seen, price };
      }
    }
    return (before ?? after)?.price;
  }

  const trips: { from: string; to: string; parts: Purchase[] }[] = [];
  for (const p of [...purchases].sort((a, b) => a.date.localeCompare(b.date))) {
    const last = trips.at(-1);
    if (last && daysBetween(last.from, p.date) <= TRIP_DAYS) {
      last.parts.push(p);
      last.to = p.date;
    } else trips.push({ from: p.date, to: p.date, parts: [p] });
  }

  return trips.map(({ from, to, parts }): Trip => {
    const stores = [...new Set(parts.map((p) => p.priceKey))];
    const keys = [...new Set([...stores, ...priceKeys(state.stores)])];
    const left = { unpaired: 0, size: 0, price: 0 };
    const bought: Bought[] = [];
    let count = 0;
    for (const p of parts) {
      for (const line of p.lines) {
        const code = codes.get(p.priceKey + SEP + line.code);
        if (code?.ignore) continue;
        count++;
        const item = code?.itemId ? items.get(code.itemId) : undefined;
        if (!item) { left.unpaired++; continue; }
        const pack = packOf(line, code!, item);
        if (!pack) { left.size++; continue; }
        const paid = cents(line.amount - line.savings);
        const amount = (line.weight ? line.weight.size : line.qty) * pack.size * baseFactor(pack.unit);
        const at = new Map([[p.priceKey, paid]]);
        for (const key of keys) {
          if (key === p.priceKey) continue;
          const prices = alike(item).map((i) => unitPriceAt(i, key, baseUnit(pack.unit), p.date)).filter((x) => x !== undefined);
          if (prices.length) at.set(key, Math.min(...prices) * amount);
        }
        if (at.size < 2) { left.price++; continue; }
        bought.push({ text: itemLabel(item), priceKey: p.priceKey, paid, there: 0, perishable: item.perishable, at });
      }
    }

    // Stores that could have supplied about the whole trip, compared on the same items.
    const cover = (key: string) => sum(bought.filter((b) => b.at.has(key)), (b) => b.paid);
    const most = Math.max(0, ...keys.map(cover));
    const enough = Math.min(most, MIN_COVER * sum(bought, (b) => b.paid));
    const able = bought.length ? keys.filter((k) => cover(k) >= enough - 1e-9) : [];
    const counted = bought.filter((b) => able.every((k) => b.at.has(k)));
    left.price += bought.length - counted.length;
    const cost = (key: string) => sum(counted, (b) => b.at.get(key)!);
    const best = counted.length ? able.reduce((a, b) => (cost(b) < cost(a) ? b : a)) : undefined;
    const lines = counted.map(({ at, ...b }) => ({ ...b, there: at.get(best!)! }))
      .sort((a, b) => Math.abs(b.there - b.paid) - Math.abs(a.there - a.paid));
    return {
      from, to, stores, best, lines, left, items: count,
      spent: cents(sum(parts, (p) => sum(p.lines, (l) => l.amount - l.savings))),
      saved: cents(sum(lines, (l) => l.there - l.paid)),
      perishable: cents(sum(lines.filter((l) => l.perishable), (l) => l.there - l.paid)),
    };
  }).reverse();
}

export interface Month {
  /** YYYY-MM. A trip belongs to the month it began in. */
  month: string;
  trips: Trip[];
  saved: number;
}

/** Trips by month, in the order given. */
export function byMonth(trips: Trip[]): Month[] {
  const out = new Map<string, Trip[]>();
  for (const t of trips) out.set(t.from.slice(0, 7), [...(out.get(t.from.slice(0, 7)) ?? []), t]);
  return [...out].map(([month, ts]) => ({ month, trips: ts, saved: cents(sum(ts, (t) => t.saved)) }));
}
