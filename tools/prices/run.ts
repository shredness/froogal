import { isOp } from '../../src/shared/ops.ts';
import { baseUnit } from '../../src/shared/pricing.ts';
import type { Item, Offer, Store } from '../../src/shared/types.ts';
import type { Adapter, Context, Found, Sources, StoreSource } from './types.ts';

/** What Froogal's Prices tab exports and imports. */
export interface Book {
  stores?: Store[];
  items: Item[];
}

export interface Report {
  updated: string[];
  kept: string[];
  notFound: string[];
  noBarcode: string[];
  errors: string[];
}

const DAY_MS = 86_400_000;
export const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

const isNum = (v: unknown, min = -Infinity, max = Infinity) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

/** Checks the sources file. Throws a plain-language error for the first problem. */
export function parseSources(raw: unknown): Sources {
  const fail = (why: string): never => { throw new Error(`Sources file: ${why}`); };
  if (!raw || typeof raw !== 'object') fail('expected a JSON object');
  const r = raw as Record<string, unknown>;
  if (/"(user(name)?|password|passwd|pin|secret|token|cookie)"\s*:/i.test(JSON.stringify(r))) {
    fail('sign-in details do not belong here. Put them in the environment or a secret file (see the README).');
  }
  const stores: Record<string, StoreSource> = {};
  for (const [key, s] of Object.entries((r.stores ?? {}) as Record<string, Record<string, unknown>>)) {
    if (typeof s?.name !== 'string' || !s.name.trim()) fail(`store "${key}" needs a name`);
    const near = s.near as Record<string, unknown> | undefined;
    if (near && !(isNum(near.lat, -90, 90) && isNum(near.lon, -180, 180) && isNum(near.km, 0.1, 100))) {
      fail(`store "${key}": near needs lat, lon and km (0.1 to 100)`);
    }
    const adapters = s.adapters as unknown;
    if (adapters !== undefined && !(Array.isArray(adapters) && adapters.every((a) => typeof a === 'string'))) {
      fail(`store "${key}": adapters must be a list of names`);
    }
    stores[key] = { name: s.name as string, near: near as StoreSource['near'], adapters: adapters as string[] | undefined };
  }
  if (!Object.keys(stores).length) fail('list at least one store under "stores"');
  const items: Sources['items'] = {};
  for (const [id, i] of Object.entries((r.items ?? {}) as Record<string, Record<string, unknown>>)) {
    const barcode = i?.barcode;
    if (barcode !== undefined && !(typeof barcode === 'string' && /^\d{8,14}$/.test(barcode))) {
      fail(`item "${id}": barcode must be 8 to 14 digits`);
    }
    items[id] = { barcode: barcode as string | undefined };
  }
  const maxAgeDays = r.maxAgeDays ?? 90;
  const keepOwnDays = r.keepOwnDays ?? 14;
  if (!isNum(maxAgeDays, 1, 3650) || !isNum(keepOwnDays, 0, 3650)) fail('maxAgeDays and keepOwnDays must be numbers of days');
  return { stores, items, maxAgeDays: maxAgeDays as number, keepOwnDays: keepOwnDays as number };
}

/**
 * The offer to save for a found price, or why it is not saved.
 * `compareBy` holds the units (oz, fl oz, ct) the item's saved prices are in: a price is only worth saving if its unit price can be set against them.
 */
export function decide(current: Offer | undefined, found: Found, today: string, keepOwnDays: number, compareBy: Set<string> = new Set()): Offer | string {
  if (current && current.seen >= found.seen) return 'yours is as new';
  if (current && (current.source === 'shelf' || current.source === 'receipt') && current.seen >= addDays(today, -keepOwnDays)) {
    return `your ${current.source} price is recent`;
  }
  const fits = (unit: Offer['unit']) => !!unit && (!compareBy.size || compareBy.has(baseUnit(unit)));
  // The source's pack size first, then the one you saved, whichever compares with your other stores.
  const size =
    found.size && fits(found.unit) ? { size: found.size, unit: found.unit! }
    : current?.size && fits(current.unit) ? { size: current.size, unit: current.unit! }
    : null;
  if (!size) {
    const got = found.size && found.unit ? ` (it is sold by ${baseUnit(found.unit)}, your other prices by ${[...compareBy].join(' or ')})` : '';
    return `no pack size to compare by unit price${got}`;
  }
  const offer: Offer = { price: found.price, ...size, source: 'lookup', seen: found.seen };
  // A sale you saved that is still running is kept.
  if (current?.sale && current.saleEnd && current.saleEnd >= today) {
    offer.sale = current.sale;
    offer.saleEnd = current.saleEnd;
    if (current.clipRequired !== undefined) offer.clipRequired = current.clipRequired;
    if (current.clipped !== undefined) offer.clipped = current.clipped;
  }
  return offer;
}

const label = (item: Item) => [item.brand, item.product, item.variant].filter(Boolean).join(' ');

/** Looks up every item at every listed store and returns a book of only the changed prices. */
export async function run(book: Book, sources: Sources, adapters: Adapter[], ctx: Context, today: string): Promise<{ book: Book; report: Report }> {
  const report: Report = { updated: [], kept: [], notFound: [], noBarcode: [], errors: [] };
  const since = addDays(today, -sources.maxAgeDays);
  const byName = new Map(adapters.map((a) => [a.name, a]));
  const out: Item[] = [];

  for (const item of book.items) {
    const barcode = sources.items[item.id]?.barcode;
    if (!barcode) report.noBarcode.push(label(item));
    const offers: Record<string, Offer> = {};
    for (const [priceKey, store] of Object.entries(sources.stores)) {
      const want = { item, priceKey, store, barcode, current: item.offers[priceKey], since };
      let found: Found | null = null;
      let failed = false;
      for (const name of store.adapters ?? ['openprices']) {
        const adapter = byName.get(name);
        if (!adapter) continue;
        try {
          found = await adapter.lookup(want, ctx);
        } catch (e) {
          failed = true;
          report.errors.push(`${label(item)} at ${store.name} (${name}): ${(e as Error).message}`);
        }
        if (found) break;
      }
      if (!found) {
        if (barcode && !failed) report.notFound.push(`${label(item)} at ${store.name}`);
        continue;
      }
      const compareBy = new Set(
        Object.values(item.offers)
          .filter((o) => o.size && o.unit)
          .map((o) => baseUnit(o.unit!)),
      );
      const result = decide(want.current, found, today, sources.keepOwnDays, compareBy);
      if (typeof result === 'string') {
        report.kept.push(`${label(item)} at ${store.name}: ${result}`);
      } else {
        offers[priceKey] = result;
        report.updated.push(`${label(item)} at ${store.name}: $${found.price.toFixed(2)} seen ${found.seen} (${found.note})`);
      }
    }
    if (Object.keys(offers).length) out.push({ ...item, offers });
  }

  const result: Book = { items: out };
  assertImportable(result);
  return { book: result, report };
}

/** Throws unless the Prices tab would accept every entry, the same check it makes. */
export function assertImportable(book: Book) {
  for (const { offers, ...item } of book.items) {
    if (!isOp({ id: 'check', type: 'putItem', item })) throw new Error(`Item "${item.id}" is not in Froogal's format`);
    for (const [priceKey, offer] of Object.entries(offers)) {
      if (!isOp({ id: 'check', type: 'setOffer', itemId: item.id, priceKey, offer })) {
        throw new Error(`Price for "${item.id}" at "${priceKey}" is not in Froogal's format`);
      }
    }
  }
}
