import { itemFromText, type ReceiptLine } from './receipts.ts';
import type { Item, StoreCode } from './types.ts';

// Staples: what the family buys again and again, read from the receipts it
// brought in. Froogal only suggests them when they look due; nothing is put on
// the list without a person choosing it.

export interface Purchase {
  priceKey: string;
  date: string;
  lines: ReceiptLine[];
}

export interface Staple {
  /** The item when the product is paired with one, else priceKey:code. */
  key: string;
  itemId?: string;
  /** What goes on the list. */
  text: string;
  /** Different days it was bought. */
  times: number;
  first: string;
  last: string;
  /** Typical days between buys (median gap). */
  every: number;
  /** Typical packs per buy (median). */
  qty: number;
  /** When it is likely needed again. */
  due: string;
  /** Overdue by more than three gaps (or a year): probably no longer bought. */
  stopped: boolean;
}

export const MIN_TIMES = 3;
/** Bought less often than this (days between buys) is not a staple. */
export const MAX_EVERY = 180;

const DAY = 864e5;
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * Products bought on at least `MIN_TIMES` different days, typically no more
 * than `MAX_EVERY` days apart, with how often.
 * Receipt products paired with the same item count together, across stores.
 * Buys a few days apart (an order split in two) count as one.
 */
export function staples(purchases: Purchase[], codes: StoreCode[], items: Item[], today: string): Staple[] {
  const codeOf = new Map(codes.map((c) => [`${c.priceKey}\u0000${c.code}`, c]));
  const groups = new Map<string, { itemId?: string; text: string; buys: Map<string, number>; textDate: string }>();
  for (const p of purchases) {
    for (const l of p.lines) {
      const code = codeOf.get(`${p.priceKey}\u0000${l.code}`);
      if (code?.ignore) continue;
      const itemId = code?.itemId && items.some((i) => i.id === code.itemId) ? code.itemId : undefined;
      const key = itemId ? `item:${itemId}` : `${p.priceKey}:${l.code}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { itemId, text: l.text, buys: new Map(), textDate: p.date }));
      g.buys.set(p.date, (g.buys.get(p.date) ?? 0) + l.qty);
      if (p.date > g.textDate) Object.assign(g, { text: l.text, textDate: p.date });
    }
  }
  const out: Staple[] = [];
  for (const [key, g] of groups) {
    // Merge buys within 3 days of the one before.
    const dates = [...g.buys.keys()].sort();
    const visits: { date: string; qty: number }[] = [];
    for (const d of dates) {
      const prev = visits.at(-1);
      if (prev && days(prev.date, d) <= 3) prev.qty += g.buys.get(d)!;
      else visits.push({ date: d, qty: g.buys.get(d)! });
    }
    if (visits.length < MIN_TIMES) continue;
    const gaps = visits.slice(1).map((v, i) => days(visits[i]!.date, v.date));
    const every = Math.max(1, Math.round(median(gaps)));
    if (every > MAX_EVERY) continue;
    const last = visits.at(-1)!.date;
    const item = g.itemId ? items.find((i) => i.id === g.itemId) : undefined;
    out.push({
      key,
      itemId: g.itemId,
      text: item ? [item.brand, item.variant, item.product].filter(Boolean).join(' ') : listText(g.text),
      times: visits.length,
      first: visits[0]!.date,
      last,
      every,
      qty: Math.max(1, Math.round(median(visits.map((v) => v.qty)))),
      due: addDays(last, every),
      stopped: days(last, today) > Math.min(365, 3 * every + 14),
    });
  }
  return out.sort((a, b) => a.due.localeCompare(b.due) || b.times - a.times);
}

/** A receipt description as a shopping-list line: "Fresh Brand, Red Onions, 2 lb" is "Red Onions". */
export function listText(text: string): string {
  const { product } = itemFromText(text);
  const parts = product.split(/,\s*/).filter(Boolean);
  // Drop a leading store brand so the line matches any store's version.
  const brand = /^(365( by (whole foods market|wfm)| everyday value)?|amazon( brand| fresh( brand)?| grocery| kitchen)?|fresh brand|fresh prepared|whole foods market|happy belly|kirkland( signature)?)$/i;
  while (parts.length > 1 && brand.test(parts[0]!)) parts.shift();
  return parts.join(', ').slice(0, 80) || product;
}

/** Staples that look due by `today` (or within `ahead` days), still bought, and not already on the list. */
export function dueStaples(all: Staple[], today: string, onList: { text: string; itemId?: string }[], ahead = 3): Staple[] {
  const listed = new Set(onList.map((l) => l.text.trim().toLowerCase()));
  const listedItems = new Set(onList.flatMap((l) => (l.itemId ? [l.itemId] : [])));
  const by = addDays(today, ahead);
  return all.filter((s) => !s.stopped && s.due <= by && !listed.has(s.text.toLowerCase()) && !(s.itemId && listedItems.has(s.itemId)));
}
