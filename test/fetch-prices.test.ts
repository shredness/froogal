import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyOp, isOp } from '../src/shared/ops.ts';
import { emptyState, type Item, type Offer } from '../src/shared/types.ts';
import { ean, normalize, openPrices, pick } from '../src/shared/prices/openprices.ts';
import { decide, parseSources, run, type Book } from '../src/shared/prices/run.ts';
import { readSecret, Redactor } from '../tools/prices/secrets.ts';
import type { Adapter, Context, Sources, Want } from '../src/shared/prices/types.ts';
import { sourcesFromState } from '../src/shared/prices/fromState.ts';

// All stores, barcodes and prices here are made up.
const TODAY = '2026-12-05';
const item = (id: string, offers: Item['offers'] = {}): Item => ({
  id, brand: 'Acme', product: 'mayonnaise', variant: '', aliases: '', perishable: false, genericOk: true, offers,
});
const sources = (more: Partial<Sources> = {}): Sources => ({
  stores: { costco: { name: 'Costco' }, 'stop-shop': { name: 'Stop & Shop' } },
  items: { mayo: { barcode: '012345678905' } },
  maxAgeDays: 90,
  keepOwnDays: 14,
  ...more,
});
const want = (store = 'Stop & Shop'): Want => ({ item: item('mayo'), priceKey: 'k', store: { name: store }, barcode: '012345678905', since: '2026-09-06' });
const ctx = (fetcher: typeof fetch = () => Promise.reject(new Error('no network in tests'))): Context => ({
  fetch: fetcher, pause: () => Promise.resolve(), log: () => {}, secrets: {},
});
const price = (more: Record<string, unknown> = {}) => ({
  price: 4.99, currency: 'USD', date: '2026-11-20', price_per: 'UNIT',
  location: { osm_name: 'Stop & Shop', osm_address_city: 'Anytown' },
  product: { product_quantity: 887, product_quantity_unit: 'ml' },
  ...more,
});

describe('Open Prices', () => {
  it('reads store names the same however "and" is written', () => {
    expect(normalize("Stop n' Shop")).toBe(normalize('Stop & Shop'));
    expect(normalize('STOP AND SHOP #123')).toContain(normalize('Stop & Shop'));
  });
  it('looks up a 12-digit UPC the way Open Food Facts stores it', () => {
    expect(ean('012345678905')).toBe('0012345678905');
    expect(ean('4006381333931')).toBe('4006381333931');
  });
  it('takes the newest matching price with its pack size', () => {
    const found = pick([price({ location: { osm_name: 'Other Market' } }), price()], want());
    expect(found).toMatchObject({ price: 4.99, size: 0.887, unit: 'l', seen: '2026-11-20' });
    expect(found!.note).toContain('Anytown');
  });
  it('ignores other stores the API returns anyway', () => {
    expect(pick([price({ location: { osm_name: 'Giant', osm_brand: 'Giant' } })], want())).toBeNull();
    expect(pick([price({ location: { osm_name: 'Costco Wholesale' } })], want('Costco'))).not.toBeNull();
  });
  it('skips old, foreign, duplicate and per-kilo prices', () => {
    for (const bad of [{ date: '2026-01-01' }, { currency: 'EUR' }, { duplicate_of: 7 }, { price_per: 'KILOGRAM' }]) {
      expect(pick([price(bad)], want())).toBeNull();
    }
  });
  it('uses the regular price of a reported sale, since its end date is unknown', () => {
    expect(pick([price({ price_is_discounted: true, price: 2.5, price_without_discount: 4.5 })], want())!.price).toBe(4.5);
    expect(pick([price({ price_is_discounted: true, price: 2.5 })], want())).toBeNull();
  });
  it('asks once, by barcode and place, and not at all without a barcode', async () => {
    const urls: string[] = [];
    const fake = (async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ items: [price()] }));
    }) as unknown as typeof fetch;
    const w = { ...want(), store: { name: 'Stop & Shop', near: { lat: 40, lon: -74, km: 10 } } };
    expect(await openPrices.lookup(w, ctx(fake))).not.toBeNull();
    expect(await openPrices.lookup({ ...w, barcode: undefined }, ctx(fake))).toBeNull();
    expect(urls).toHaveLength(1);
    const q = new URL(urls[0]!).searchParams;
    expect([q.get('product_code'), q.get('radius_km'), q.get('date__gte')]).toEqual(['0012345678905', '10', '2026-09-06']);
  });
});

describe('merging found prices', () => {
  const found = { price: 5, size: 30, unit: 'oz' as const, seen: '2026-11-30', note: 'test' };
  const mine = (more: Partial<Offer>): Offer => ({ price: 6, size: 30, unit: 'oz', source: 'website', seen: '2026-10-01', ...more });

  it('fills an empty price', () => {
    expect(decide(undefined, found, TODAY, 14)).toEqual({ price: 5, size: 30, unit: 'oz', source: 'lookup', seen: '2026-11-30' });
  });
  it('never replaces a price that is as new', () => {
    expect(decide(mine({ seen: '2026-11-30' }), found, TODAY, 14)).toBeTypeOf('string');
  });
  it('keeps your own recent shelf or receipt price, but not an old one', () => {
    expect(decide(mine({ source: 'shelf', seen: '2026-11-25' }), { ...found, seen: '2026-12-01' }, TODAY, 14)).toBeTypeOf('string');
    expect(decide(mine({ source: 'receipt', seen: '2026-10-01' }), found, TODAY, 14)).toMatchObject({ price: 5 });
  });
  it('keeps a running sale and your pack size when the source has none', () => {
    const result = decide(mine({ sale: 4, saleEnd: '2026-12-10', clipRequired: true, clipped: true }), { ...found, size: undefined, unit: undefined }, TODAY, 14);
    expect(result).toMatchObject({ price: 5, size: 30, unit: 'oz', sale: 4, saleEnd: '2026-12-10', clipped: true });
    expect(decide(mine({ sale: 4, saleEnd: '2026-12-01' }), found, TODAY, 14)).not.toHaveProperty('sale');
  });
});

describe('only prices that compare by unit price are saved', () => {
  const found = { price: 5, size: 0.887, unit: 'l' as const, seen: '2026-11-30', note: 'test' };
  it('skips a price with no pack size from the source or from you', () => {
    expect(decide(undefined, { ...found, size: undefined, unit: undefined }, TODAY, 14)).toMatch(/no pack size/);
  });
  it('uses your pack size when the source measures the other way', () => {
    // Mayo priced by weight elsewhere, but the database lists it by volume.
    const mine: Offer = { price: 6, size: 30, unit: 'oz', source: 'website', seen: '2026-10-01' };
    expect(decide(mine, found, TODAY, 14, new Set(['oz']))).toMatchObject({ price: 5, size: 30, unit: 'oz' });
    expect(decide(undefined, found, TODAY, 14, new Set(['oz']))).toMatch(/sold by fl oz, your other prices by oz/);
  });
  it('takes the source size when it matches how the item is compared', () => {
    expect(decide(undefined, found, TODAY, 14, new Set(['fl oz']))).toMatchObject({ size: 0.887, unit: 'l' });
  });
});

describe('a fetch run', () => {
  const fixed = (prices: Record<string, number | Error>): Adapter => ({
    name: 'openprices',
    secrets: [],
    lookup: async (w) => {
      if (!w.barcode) return null;
      const p = prices[w.priceKey];
      if (p instanceof Error) throw p;
      return p ? { price: p, size: 30, unit: 'oz', seen: '2026-11-30', note: 'test' } : null;
    },
  });

  it('writes only changed prices, in a book the Prices tab accepts', async () => {
    const book: Book = { items: [item('mayo', { costco: { price: 9, source: 'shelf', seen: '2026-12-01' } }), item('other')] };
    const { book: out, report } = await run(book, sources(), [fixed({ costco: 8, 'stop-shop': 4 })], ctx(), TODAY);
    expect(out.items.map((i) => [i.id, Object.keys(i.offers)])).toEqual([['mayo', ['stop-shop']]]);
    expect(report.kept).toHaveLength(1);
    expect(report.noBarcode).toEqual(['Acme mayonnaise']);

    // Importing it the way the Prices tab does changes only that price.
    const state = { ...emptyState(), items: book.items.map((i) => structuredClone(i)) };
    for (const { offers, ...rest } of out.items) {
      const ops = [{ id: 'a', type: 'putItem', item: rest }, ...Object.entries(offers).map(([priceKey, offer]) => ({ id: 'b', type: 'setOffer', itemId: rest.id, priceKey, offer }))];
      for (const op of ops) {
        expect(isOp(op)).toBe(true);
        applyOp(state, op as never, { by: 'test', at: TODAY });
      }
    }
    expect(state.items[0]!.offers).toMatchObject({ costco: { price: 9 }, 'stop-shop': { price: 4, source: 'lookup' } });
  });
  it('compares against how the item is priced at the other stores', async () => {
    const byVolume: Adapter = { name: 'openprices', secrets: [], lookup: async () => ({ price: 4, size: 1, unit: 'l', seen: '2026-11-30', note: 'test' }) };
    const book: Book = { items: [item('mayo', { costco: { price: 9, size: 64, unit: 'oz', source: 'website', seen: '2026-10-01' } })] };
    const { book: out, report } = await run(book, sources(), [byVolume], ctx(), TODAY);
    // Costco keeps its own 64 oz size; Stop & Shop has no weight to compare by, so nothing is saved there.
    expect(out.items[0]!.offers).toEqual({ costco: { price: 4, size: 64, unit: 'oz', source: 'lookup', seen: '2026-11-30' } });
    expect(report.kept.join()).toMatch(/Stop & Shop: no pack size/);
  });
  it('reports a failing source and carries on', async () => {
    const { book: out, report } = await run({ items: [item('mayo')] }, sources(), [fixed({ costco: new Error('busy'), 'stop-shop': 4 })], ctx(), TODAY);
    expect(report.errors[0]).toContain('busy');
    expect(out.items[0]!.offers).toHaveProperty('stop-shop');
  });
});

describe('sources file', () => {
  it('reads the sample', async () => {
    const { readFileSync } = await import('node:fs');
    const s = parseSources(JSON.parse(readFileSync('deploy/price-sources.sample.json', 'utf8')));
    expect(Object.keys(s.stores)).toEqual(['costco', 'stop-shop']);
  });
  it('refuses sign-in details', () => {
    expect(() => parseSources({ stores: { costco: { name: 'Costco', password: 'x' } } })).toThrow(/environment or a secret file/);
  });
  it('refuses a bad barcode or place', () => {
    expect(() => parseSources({ stores: { a: { name: 'A' } }, items: { x: { barcode: '12ab' } } })).toThrow(/barcode/);
    expect(() => parseSources({ stores: { a: { name: 'A', near: { lat: 200, lon: 0, km: 5 } } } })).toThrow(/near/);
  });
});

describe('sign-in secrets', () => {
  it('come from a secret file first, then the environment', () => {
    const dir = mkdtempSync(join(tmpdir(), 'froogal-'));
    const file = join(dir, 'pw');
    writeFileSync(file, 'from-file\n');
    chmodSync(file, 0o600);
    expect(readSecret('STORE_PASSWORD', { STORE_PASSWORD_FILE: file, STORE_PASSWORD: 'from-env' })).toEqual({ value: 'from-file' });
    expect(readSecret('STORE_PASSWORD', { STORE_PASSWORD: 'from-env' })).toEqual({ value: 'from-env' });
    expect(readSecret('STORE_PASSWORD', {})).toBeNull();
  });
  it.skipIf(process.platform === 'win32')('warn when the file is readable by others', () => {
    const dir = mkdtempSync(join(tmpdir(), 'froogal-'));
    const file = join(dir, 'pw');
    writeFileSync(file, 'hunter22');
    chmodSync(file, 0o644);
    expect(readSecret('STORE_PASSWORD', { STORE_PASSWORD_FILE: file })!.warning).toMatch(/chmod 600/);
  });
  it('are scrubbed from output, also when encoded', () => {
    const r = new Redactor();
    r.add('p@ss word"1');
    expect(r.scrub('login p@ss word"1 / p%40ss%20word%221 / {"pw":"p@ss word\\"1"}')).toBe('login *** / *** / {"pw":"***"}');
  });
});

describe('Looking up from the app', () => {
  const store = (id: string, chain: string, priceKey: string, at?: [number, number]) =>
    ({ id, name: `${chain} ${id}`, chain, address: '', priceKey, ...(at ? { lat: at[0], lon: at[1] } : {}) });

  it('looks for each price list under its chain name, near the stores found by search', () => {
    const state = emptyState();
    state.stores = [store('a', 'Costco', 'costco', [41.0, -73.0]), store('b', 'Costco', 'costco', [41.2, -73.0]), store('c', 'Stop & Shop', 'stop-shop')];
    state.items = [{ ...item('mayo'), barcode: '012345678905' }, item('plain')];
    const s = sourcesFromState(state);
    expect(s.stores['stop-shop']).toEqual({ name: 'Stop & Shop', near: undefined });
    expect(s.stores.costco!.name).toBe('Costco');
    expect(s.stores.costco!.near).toMatchObject({ lat: 41.1, lon: -73 });
    expect(s.stores.costco!.near!.km).toBeGreaterThanOrEqual(36);
    expect(s.items).toEqual({ mayo: { barcode: '012345678905' } });
  });

  it('uses the barcode saved on the item when the sources file has none', async () => {
    const asked: string[] = [];
    const fetcher = ((url: string) => {
      asked.push(new URL(url).searchParams.get('product_code')!);
      return Promise.resolve(new Response(JSON.stringify({ items: [price()] })));
    }) as typeof fetch;
    const book: Book = { items: [{ ...item('mayo'), barcode: '012345678905' }] };
    const { book: out } = await run(book, sources({ items: {} }), [openPrices], ctx(fetcher), TODAY);
    expect(asked).toContain('0012345678905');
    expect(out.items[0]!.offers['stop-shop']).toMatchObject({ price: 4.99, source: 'lookup' });
  });

  it('accepts a barcode and a store location, and nothing odd in them', () => {
    const put = (barcode: unknown) => isOp({ id: 'o', type: 'putItem', item: { ...item('x', undefined), offers: undefined, barcode } });
    const { offers: _, ...plain } = item('x');
    expect(isOp({ id: 'o', type: 'putItem', item: { ...plain, barcode: '012345678905' } })).toBe(true);
    expect(isOp({ id: 'o', type: 'putItem', item: { ...plain, barcode: '12ab' } })).toBe(false);
    expect(put('012345678905')).toBe(false); // offers is not part of an item op
    expect(isOp({ id: 'o', type: 'setStores', stores: [store('a', 'Costco', 'costco', [41, -73])] })).toBe(true);
    expect(isOp({ id: 'o', type: 'setStores', stores: [store('a', 'Costco', 'costco', [91, -73])] })).toBe(false);
  });

  it('clears a barcode when the item is saved without one', () => {
    const state = emptyState();
    const { offers: _, ...plain } = item('x');
    const at = { by: 'me', at: TODAY };
    applyOp(state, { id: '1', type: 'putItem', item: { ...plain, barcode: '012345678905' } }, at);
    applyOp(state, { id: '2', type: 'putItem', item: plain }, at);
    expect(state.items[0]!.barcode).toBeUndefined();
  });

  it('never saves a looked-up price that cannot be compared by unit price', () => {
    const state = emptyState();
    state.items = [item('mayo', { costco: { price: 9, size: 30, unit: 'fl oz', source: 'shelf', seen: TODAY } })];
    const at = { by: 'me', at: TODAY };
    const set = (offer: Offer) => applyOp(state, { id: 'o', type: 'setOffer', itemId: 'mayo', priceKey: 'stop-shop', offer }, at);
    set({ price: 4, source: 'lookup', seen: TODAY });
    set({ price: 4, size: 400, unit: 'g', source: 'lookup', seen: TODAY });
    expect(state.items[0]!.offers['stop-shop']).toBeUndefined();
    set({ price: 4, size: 0.887, unit: 'l', source: 'lookup', seen: TODAY });
    expect(state.items[0]!.offers['stop-shop']).toMatchObject({ unit: 'l' });
    // A price typed by hand is always saved.
    set({ price: 5, source: 'shelf', seen: TODAY });
    expect(state.items[0]!.offers['stop-shop']).toMatchObject({ price: 5, source: 'shelf' });
  });
});
