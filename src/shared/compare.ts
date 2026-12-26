import { words } from './matching.ts';
import { baseUnit, priceOn } from './pricing.ts';
import { sizeFromText } from './receipts.ts';
import { listText, type Staple } from './staples.ts';
import type { Item, Offer, StoreCode } from './types.ts';

// What the family bought, priced per ounce (or fl oz, or each) at every store
// Froogal knows a price for, so it is clear where each thing is cheapest.
// Products paired with one item compare exactly. Unpaired ones get likely
// matches at other stores, by name and unit, for a person to confirm.

export interface StorePrice {
  priceKey: string;
  /** The price per pack and the pack it is for. */
  price: number;
  size?: number;
  unit?: string;
  /** Per oz, fl oz or ct. */
  unitPrice?: number;
  seen: string;
  /** A receipt product, when the price comes from one. */
  code?: string;
  /** The price-book item, when the price comes from one. */
  itemId?: string;
  text: string;
}

export interface Comparison {
  /** item:<id> when paired, else priceKey:code. */
  key: string;
  itemId?: string;
  text: string;
  baseUnit?: string;
  /** The receipt products this row is about. */
  codes: { priceKey: string; code: string }[];
  /** Exact prices: this product, or every store's price for its item. Cheapest first. */
  prices: StorePrice[];
  /** Unpaired: likely the same product at another store. Cheapest first. */
  likely: StorePrice[];
  /** How much cheaper per unit the best other store is than the cheapest place it was bought (0 to 1). */
  saving: number;
  staple?: Staple;
}

const MIN_SHARED = 2;

function codePrice(c: StoreCode, items: Item[]): StorePrice {
  const item = c.itemId ? items.find((i) => i.id === c.itemId) : undefined;
  const fromItem = item?.offers[c.priceKey];
  const size = c.last.per ? { size: 1, unit: c.last.per } : c.size && c.unit ? { size: c.size, unit: c.unit } : fromItem?.size && fromItem.unit ? { size: fromItem.size, unit: fromItem.unit } : sizeFromText(c.text);
  const price = c.last.sale ?? c.last.price;
  const offer: Offer = { price, source: 'receipt', seen: c.last.date, ...size };
  const p = priceOn(offer, c.last.date);
  return { priceKey: c.priceKey, price, ...size, unitPrice: p?.unitPrice, seen: c.last.date, code: c.code, text: c.text };
}

function offerPrice(priceKey: string, o: Offer, text: string, date: string): StorePrice | null {
  const p = priceOn(o, date);
  if (!p) return null;
  return { priceKey, price: p.price, size: o.size, unit: o.unit, unitPrice: p.unitPrice, seen: o.seen, text };
}

// Amazon often writes liquids in oz ("Whole Milk, 128 Ounces"), so an ounce of
// weight and a fluid ounce count as the same here: close enough to see which
// store is cheaper (water-like food is within a few percent).
const unitOf = (p: StorePrice) => (p.unit ? baseUnit(p.unit as never).replace('fl oz', 'oz') : undefined);
const byUnitPrice = (a: StorePrice, b: StorePrice) => (a.unitPrice ?? Infinity) - (b.unitPrice ?? Infinity);

/** Name words that say what a product is, without the store brand or the size. */
const nameWords = (text: string) => new Set(words(listText(text)).filter((w) => !/^\d/.test(w)));

/**
 * One row per thing bought: paired receipt products grouped by item with every
 * store's price for it, and each unpaired product with likely matches at other
 * stores (at least two name words in common and the same kind of unit).
 */
export function compare(codes: StoreCode[], items: Item[], today: string, staples: Staple[] = []): Comparison[] {
  const live = codes.filter((c) => !c.ignore);
  const rows = new Map<string, Comparison>();
  const stapleOf = new Map(staples.map((s) => [s.key, s]));
  for (const c of live) {
    const item = c.itemId ? items.find((i) => i.id === c.itemId) : undefined;
    const key = item ? `item:${item.id}` : `${c.priceKey}:${c.code}`;
    let row = rows.get(key);
    if (!row) {
      row = { key, itemId: item?.id, text: item ? [item.brand, item.variant, item.product].filter(Boolean).join(' ') : listText(c.text), codes: [], prices: [], likely: [], saving: 0, staple: stapleOf.get(key) };
      rows.set(key, row);
      if (item) {
        for (const [pk, o] of Object.entries(item.offers)) {
          const p = offerPrice(pk, o, row.text, today);
          if (p) row.prices.push(p);
        }
      }
    }
    row.codes.push({ priceKey: c.priceKey, code: c.code });
    if (!item) row.prices.push(codePrice(c, items));
  }

  // Everything priced, to look for the same thing elsewhere.
  const pool: { p: StorePrice; words: Set<string>; itemId?: string }[] = [];
  for (const c of live) if (!c.itemId) pool.push({ p: codePrice(c, items), words: nameWords(c.text) });
  for (const it of items) {
    const label = [it.brand, it.variant, it.product].filter(Boolean).join(' ');
    for (const [pk, o] of Object.entries(it.offers)) {
      const p = offerPrice(pk, o, label, today);
      if (p) pool.push({ p: { ...p, itemId: it.id }, words: new Set(words(`${it.product} ${it.variant} ${it.aliases}`)), itemId: it.id });
    }
  }

  for (const row of rows.values()) {
    row.prices.sort(byUnitPrice);
    const mine = row.prices[0];
    row.baseUnit = mine && unitOf(mine);
    if (!row.itemId && mine) {
      const w = nameWords(mine.text);
      const need = Math.min(MIN_SHARED, w.size);
      row.likely = pool
        .filter((x) => x.p.priceKey !== mine.priceKey && x.p.unitPrice !== undefined && unitOf(x.p) === row.baseUnit)
        .filter((x) => need > 0 && [...w].filter((v) => x.words.has(v)).length >= need)
        .map((x) => x.p)
        .sort(byUnitPrice)
        .slice(0, 5);
    }
    // Compare the cheapest place it was bought with the cheapest other store.
    const bought = new Set(row.codes.map((c) => c.priceKey));
    const all = [...row.prices, ...row.likely].filter((p) => p.unitPrice !== undefined);
    const home = all.filter((p) => bought.has(p.priceKey)).sort(byUnitPrice)[0];
    const away = all.filter((p) => !bought.has(p.priceKey) && unitOf(p) === (home && unitOf(home))).sort(byUnitPrice)[0];
    row.saving = home && away && away.unitPrice! < home.unitPrice! ? 1 - away.unitPrice! / home.unitPrice! : 0;
  }
  return [...rows.values()].sort((a, b) => b.saving - a.saving || (b.staple?.times ?? 0) - (a.staple?.times ?? 0) || a.text.localeCompare(b.text));
}
