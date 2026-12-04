import { itemLabel, matchItems } from './matching.ts';
import type { Item, Line, Offer, Plan, State, Store, Unit } from './types.ts';

const BASE: Record<Unit, [number, string]> = {
  oz: [1, 'oz'],
  lb: [16, 'oz'],
  g: [1 / 28.3495, 'oz'],
  kg: [35.274, 'oz'],
  'fl oz': [1, 'fl oz'],
  qt: [32, 'fl oz'],
  gal: [128, 'fl oz'],
  l: [33.814, 'fl oz'],
  ct: [1, 'ct'],
};

export interface Priced {
  price: number;
  onSale: boolean;
  baseQty?: number;
  baseUnit?: string;
  unitPrice?: number;
}

/** The price that applies on `date`, or null if there is none. */
export function priceOn(offer: Offer, date: string): Priced | null {
  const saleLive =
    !!offer.sale &&
    offer.sale > 0 &&
    (!offer.saleEnd || offer.saleEnd >= date) &&
    (!offer.clipRequired || !!offer.clipped);
  const price = saleLive ? offer.sale! : offer.price;
  if (!price || price <= 0) return null;
  if (!offer.size || offer.size <= 0 || !offer.unit) return { price, onSale: saleLive };
  const [factor, baseUnit] = BASE[offer.unit];
  const baseQty = offer.size * factor;
  return { price, onSale: saleLive, baseQty, baseUnit, unitPrice: price / baseQty };
}

export const priceKeys = (stores: Store[]): string[] => [...new Set(stores.map((s) => s.priceKey))];

export function keyLabel(stores: Store[], key: string): string {
  const group = stores.filter((s) => s.priceKey === key);
  if (!group.length) return 'Removed store';
  return group.length > 1 ? group[0]!.chain || group[0]!.name : group[0]!.name;
}

const isCostco = (stores: Store[], key: string) =>
  stores.some((s) => s.priceKey === key && /costco/i.test(s.chain || s.name));

interface Candidate extends Priced {
  item: Item;
  key: string;
  offer: Offer;
}

type LineLike = Pick<Line, 'text' | 'qty' | 'itemId'>;

function resolve(line: LineLike, items: Item[]) {
  const picked = line.itemId ? items.find((i) => i.id === line.itemId) : undefined;
  if (picked) return { kind: 'match' as const, items: [picked] };
  return matchItems(line.text, items);
}

function candidates(items: Item[], keys: string[], date: string): Candidate[] {
  const out: Candidate[] = [];
  for (const item of items) {
    for (const key of keys) {
      const offer = item.offers[key];
      const priced = offer && priceOn(offer, date);
      if (priced) out.push({ ...priced, item, key, offer });
    }
  }
  return out;
}

const comparable = (c: Candidate[]) =>
  c.every((x) => x.unitPrice !== undefined && x.baseUnit === c[0]!.baseUnit);

/**
 * Plan one line. `allowed` limits where it may be bought; savings are still
 * measured against every price group the family shops.
 */
export function planLine(line: LineLike, state: State, date: string, allowed?: string[]): Plan {
  const blank = { save: 0, perishable: false };
  const match = resolve(line, state.items);
  if (match.kind !== 'match') {
    return { ...blank, status: match.kind === 'none' ? 'unmatched' : 'ambiguous', label: line.text };
  }

  const keys = priceKeys(state.stores);
  const all = candidates(match.items, keys, date);
  const usable = allowed ? all.filter((c) => allowed.includes(c.key)) : all;
  const first = match.items[0]!;
  if (!usable.length) {
    return { ...blank, status: 'unpriced', label: itemLabel(first), itemId: first.id, perishable: first.perishable };
  }

  const describe = (c: Candidate) => ({
    label: itemLabel(c.item),
    itemId: c.item.id,
    priceKey: c.key,
    price: c.price,
    onSale: c.onSale,
    saleEnd: c.onSale ? c.offer.saleEnd : undefined,
    size: c.offer.size,
    unit: c.offer.unit,
    unitPrice: c.unitPrice,
    baseUnit: c.baseUnit,
    perishable: c.item.perishable,
  });

  if (usable.length === 1) {
    const only = usable[0]!;
    // Other places may still sell it when stops are limited.
    if (all.length === 1) return { save: 0, status: 'only', ...describe(only) };
  }

  if (!comparable(usable)) {
    // Never fall back to sticker price: that is not a comparison.
    const oneKey = usable.every((c) => c.key === usable[0]!.key) ? usable[0]!.key : undefined;
    return {
      ...blank,
      status: 'check',
      label: itemLabel(first),
      itemId: first.id,
      priceKey: oneKey,
      perishable: first.perishable,
    };
  }

  const best = usable.reduce((a, b) => (b.unitPrice! < a.unitPrice! ? b : a));
  const others = all.filter(
    (c) => c.key !== best.key && c.unitPrice !== undefined && c.baseUnit === best.baseUnit,
  );
  if (!others.length) return { save: 0, status: 'only', ...describe(best) };

  const next = others.reduce((a, b) => (b.unitPrice! < a.unitPrice! ? b : a));
  const estimate = others.find((c) => c.offer.source === 'website' && isCostco(state.stores, c.key));
  return {
    status: 'ok',
    ...describe(best),
    otherKey: next.key,
    otherUnitPrice: next.unitPrice,
    save: Math.max(0, (next.unitPrice! - best.unitPrice!) * best.baseQty! * line.qty),
    checkShelf: estimate?.key,
  };
}

function subsets<T>(all: T[], size: number): T[][] {
  if (size === 0) return [[]];
  return all.flatMap((x, i) => subsets(all.slice(i + 1), size - 1).map((rest) => [x, ...rest]));
}

/** The price groups to visit when stops are limited, or undefined for no limit. */
export function chooseStops(lines: LineLike[], state: State, date: string): string[] | undefined {
  const keys = priceKeys(state.stores);
  const max = state.maxStops;
  if (!max || max >= keys.length) return undefined;

  let best: { keys: string[]; covered: number; extra: number } | undefined;
  for (const set of subsets(keys, max)) {
    let covered = 0;
    let extra = 0; // money lost against buying each line at its cheapest
    for (const line of lines) {
      const free = planLine(line, state, date);
      const limited = planLine(line, state, date, set);
      if (!limited.priceKey) continue;
      covered++;
      if (free.unitPrice && limited.unitPrice && free.price) {
        extra += (limited.unitPrice / free.unitPrice - 1) * free.price * line.qty;
      }
    }
    if (!best || covered > best.covered || (covered === best.covered && extra < best.extra)) {
      best = { keys: set, covered, extra };
    }
  }
  return best?.keys;
}

export function planList(lines: Line[], state: State, date: string): Map<string, Plan> {
  const stops = chooseStops(lines, state, date);
  return new Map(lines.map((l) => [l.id, planLine(l, state, date, stops)]));
}

export function totals(plans: Plan[]) {
  const save = plans.reduce((n, p) => n + p.save, 0);
  const perishable = plans.reduce((n, p) => n + (p.perishable ? p.save : 0), 0);
  return { save, perishable };
}
