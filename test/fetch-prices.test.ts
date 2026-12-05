import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyOp, isOp } from '../src/shared/ops.ts';
import { emptyState, type Item, type Offer } from '../src/shared/types.ts';
import { ean, normalize, openPrices, pick } from '../tools/prices/openprices.ts';
import { decide, parseSources, run, type Book } from '../tools/prices/run.ts';
import { readSecret, Redactor } from '../tools/prices/secrets.ts';
import type { Adapter, Context, Sources, Want } from '../tools/prices/types.ts';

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

describe('a fetch run', () => {
  const fixed = (prices: Record<string, number | Error>): Adapter => ({
    name: 'openprices',
    secrets: [],
    lookup: async (w) => {
      if (!w.barcode) return null;
      const p = prices[w.priceKey];
      if (p instanceof Error) throw p;
      return p ? { price: p, seen: '2026-11-30', note: 'test' } : null;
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
