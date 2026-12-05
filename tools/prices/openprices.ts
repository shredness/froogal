// Open Prices (https://prices.openfoodfacts.org) is an open database of prices
// that shoppers report from shelf tags and receipts, each tied to a store on
// OpenStreetMap. Its data is under the Open Database License: say where prices
// came from if you share them. Reading needs no account.
import type { Unit } from '../../src/shared/types.ts';
import type { Adapter, Found, Want } from './types.ts';

export const API = 'https://prices.openfoodfacts.org/api/v1/prices';

interface Price {
  price?: number | null;
  price_is_discounted?: boolean | null;
  price_without_discount?: number | null;
  price_per?: string | null;
  currency?: string | null;
  date?: string | null;
  duplicate_of?: number | null;
  location?: { osm_name?: string | null; osm_brand?: string | null; osm_address_city?: string | null } | null;
  product?: { product_quantity?: number | null; product_quantity_unit?: string | null } | null;
}

/** "Stop & Shop", "Stop and Shop" and "Stop n' Shop" all read the same. */
export const normalize = (s: string) =>
  s.toLowerCase().replace(/[&+]/g, ' and ').replace(/\bn'?(?=\s)/g, 'and').replace(/[^a-z0-9]+/g, '');

/** Open Food Facts stores a 12-digit UPC as a 13-digit EAN with a leading 0. */
export const ean = (barcode: string) => (barcode.length === 12 ? `0${barcode}` : barcode);

/** The pack size Open Food Facts lists, in a unit Froogal knows. */
function packSize(p: Price['product']): { size?: number; unit?: Unit } {
  const q = p?.product_quantity;
  if (!q || q <= 0) return {};
  const u = (p?.product_quantity_unit ?? 'g').toLowerCase();
  if (u === 'g') return { size: q, unit: 'g' };
  if (u === 'ml') return { size: q / 1000, unit: 'l' };
  return {};
}

/** The best price in a page of results, or null. Exported for tests. */
export function pick(prices: Price[], want: Want): Found | null {
  const store = normalize(want.store.name);
  for (const p of prices) {
    if (p.duplicate_of || (p.currency && p.currency !== 'USD') || !p.date || p.date < want.since) continue;
    // A price per kilo or per item is for loose goods, not this pack.
    if (p.price_per && p.price_per !== 'UNIT') continue;
    // The API does not filter by store name, so it is checked here.
    const where = [p.location?.osm_name, p.location?.osm_brand].filter(Boolean).map((s) => normalize(s!));
    if (!where.some((w) => w.includes(store))) continue;
    // A sale price with no end date would count forever, so use the regular one.
    const price = p.price_is_discounted ? p.price_without_discount : p.price;
    if (!price || price <= 0) continue;
    const city = p.location?.osm_address_city ? `, ${p.location.osm_address_city}` : '';
    return { price, ...packSize(p.product), seen: p.date.slice(0, 10), note: `Open Prices: ${p.location?.osm_name ?? want.store.name}${city}` };
  }
  return null;
}

export const openPrices: Adapter = {
  name: 'openprices',
  secrets: [],
  async lookup(want, ctx) {
    if (!want.barcode) return null;
    const query: Record<string, string> = {
      product_code: ean(want.barcode),
      currency: 'USD',
      date__gte: want.since,
      order_by: '-date',
      size: '50',
    };
    if (want.store.near) {
      query.lat = String(want.store.near.lat);
      query.lon = String(want.store.near.lon);
      query.radius_km = String(want.store.near.km);
    }
    await ctx.pause();
    const res = await ctx.fetch(`${API}?${new URLSearchParams(query)}`, {
      headers: { accept: 'application/json', 'user-agent': 'froogal-fetch/0.1 (family grocery list)' },
    });
    if (!res.ok) throw new Error(`Open Prices answered ${res.status}`);
    const body = (await res.json()) as { items?: Price[] };
    return pick(body.items ?? [], want);
  },
};
