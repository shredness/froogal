import { itemLabel, matchItems } from './matching.ts';
import type { Item, Offer, State, StoreCode } from './types.ts';

// How old a price is, and which ones are worth another look. An old price still
// counts in the split (it is the best guess there is) but it is marked.

const DAY_MS = 86_400_000;

export const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/** Shelf-stable prices move slowly; fresh food changes with the season. */
export const STALE_DAYS = 90;
export const STALE_DAYS_PERISHABLE = 30;
/** A sale saved without an end date is believed this long. */
export const OPEN_SALE_DAYS = 14;

export const staleDays = (item: Pick<Item, 'perishable'>): number => (item.perishable ? STALE_DAYS_PERISHABLE : STALE_DAYS);

export const isStale = (item: Pick<Item, 'perishable'>, offer: Offer, date: string): boolean =>
  daysBetween(offer.seen, date) > staleDays(item);

export const saleRunning = (offer: Offer, date: string): boolean =>
  offer.saleEnd ? offer.saleEnd >= date : daysBetween(offer.seen, date) <= OPEN_SALE_DAYS;

export function age(seen: string, date: string): string {
  const days = daysBetween(seen, date);
  if (days <= 0) return 'today';
  if (days < 60) return `${days} day${days === 1 ? '' : 's'} ago`;
  return days < 730 ? `${Math.round(days / 30.4)} months ago` : `${Math.round(days / 365)} years ago`;
}

/** The newest receipt line for an item, at any store. */
export function lastPaid(codes: StoreCode[] | undefined, itemId: string): StoreCode | undefined {
  let last: StoreCode | undefined;
  for (const c of codes ?? []) if (c.itemId === itemId && !c.ignore && (!last || c.last.date > last.last.date)) last = c;
  return last;
}

export interface ToCheck {
  item: Item;
  why: 'none' | 'size' | 'old';
  onList: boolean;
  /** The day the saved price was seen. */
  seen?: string;
}

/**
 * What is worth reading off the shelf at one store: things on the list it has
 * no usable price for, then saved prices that have gone old. A list line that
 * any brand is allowed to fill needs only one good price here.
 */
export function toCheck(state: State, key: string, date: string): ToCheck[] {
  const why = (item: Item): ToCheck['why'] | undefined => {
    const o = item.offers[key];
    if (!o || !(o.price || o.sale)) return 'none';
    if (!o.size || !o.unit) return 'size';
    return isStale(item, o, date) ? 'old' : undefined;
  };
  const costco = state.stores.some((s) => s.priceKey === key && /costco/i.test(s.chain || s.name));
  const out = new Map<string, ToCheck>();
  const add = (item: Item, reason: ToCheck['why'], onList: boolean) => {
    if (!out.has(item.id)) out.set(item.id, { item, why: reason, onList, seen: item.offers[key]?.seen });
  };

  for (const line of state.list.status === 'done' ? [] : state.list.lines) {
    if (line.done || line.missing?.includes(key)) continue;
    const picked = state.items.find((i) => i.id === line.itemId);
    const match = picked ? { kind: 'match' as const, items: [picked] } : matchItems(line.text, state.items);
    if (match.kind !== 'match') continue;
    // Kirkland is sold only at Costco, so there is nothing to look for elsewhere.
    const here = match.items.filter((i) => costco || !/^kirkland\b/i.test(i.brand) || i.offers[key]);
    const reasons = here.map((item) => ({ item, reason: why(item) }));
    if (!reasons.length || reasons.some((r) => !r.reason)) continue;
    const known = reasons.filter((r) => r.reason !== 'none');
    for (const r of known.length ? known : reasons.slice(0, 1)) add(r.item, r.reason!, true);
  }
  for (const item of state.items) {
    const reason = why(item);
    if (reason && reason !== 'none') add(item, reason, false);
  }
  return [...out.values()].sort((a, b) =>
    Number(b.onList) - Number(a.onList) || (a.seen ?? '').localeCompare(b.seen ?? '') || itemLabel(a.item).localeCompare(itemLabel(b.item)));
}
