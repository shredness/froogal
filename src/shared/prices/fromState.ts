import { priceKeys } from '../pricing.ts';
import type { State, Store } from '../types.ts';
import type { Sources, StoreSource } from './types.ts';

const KM_PER_DEGREE = 111;
/** How far past the farthest store of a price list to accept prices from. */
const SLACK_KM = 25;

function near(stores: Store[]): StoreSource['near'] {
  const placed = stores.filter((s) => s.lat !== undefined && s.lon !== undefined);
  if (!placed.length) return undefined;
  const lat = placed.reduce((n, s) => n + s.lat!, 0) / placed.length;
  const lon = placed.reduce((n, s) => n + s.lon!, 0) / placed.length;
  const km = (s: Store) =>
    Math.hypot(s.lat! - lat, (s.lon! - lon) * Math.cos((lat * Math.PI) / 180)) * KM_PER_DEGREE;
  const far = Math.max(...placed.map(km));
  const round = (n: number) => Math.round(n * 1e4) / 1e4;
  return { lat: round(lat), lon: round(lon), km: Math.min(100, Math.ceil(far + SLACK_KM)) };
}

/**
 * What to look up, from the app's own data: each price list is looked for under
 * its chain name (as OpenStreetMap spells it, which Open Prices uses too), near
 * the stores that were found by search; barcodes come from the items.
 */
export function sourcesFromState(state: State): Sources {
  const stores: Sources['stores'] = {};
  for (const key of priceKeys(state.stores)) {
    const group = state.stores.filter((s) => s.priceKey === key);
    const name = (group[0]!.chain || group[0]!.name).trim();
    if (name) stores[key] = { name, near: near(group) };
  }
  const items: Sources['items'] = {};
  for (const item of state.items) if (item.barcode) items[item.id] = { barcode: item.barcode };
  return { stores, items, maxAgeDays: 90, keepOwnDays: 14 };
}
