import { isStale, saleRunning } from './fresh.ts';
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

/** The unit prices in `unit` are compared in: oz, fl oz or ct. */
export const baseUnit = (unit: Unit): string => BASE[unit][1];
/** How many of its base unit one `unit` is: 16 for lb. */
export const baseFactor = (unit: Unit): number => BASE[unit][0];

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
    saleRunning(offer, date) &&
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

export const isCostco = (stores: Store[], key: string) =>
  stores.some((s) => s.priceKey === key && /costco/i.test(s.chain || s.name));

interface Candidate extends Priced {
  item: Item;
  key: string;
  offer: Offer;
}

type LineLike = Pick<Line, 'text' | 'qty' | 'itemId' | 'missing'>;

/** Price lists this line can still be bought at. */
const keysFor = (line: LineLike, state: State) => priceKeys(state.stores).filter((k) => !line.missing?.includes(k));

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
 * What each candidate costs for this line. Normally that is unit price times the
 * amount wanted, so the cheapest unit price wins. With a bulk ratio set, a
 * perishable pack more than that many times the smallest pack on offer costs
 * its whole sticker price: you pay for it all even if half goes off.
 */
function costing(line: LineLike, pool: Candidate[], state: State) {
  const smallest = Math.min(...pool.map((c) => c.baseQty!));
  const need = smallest * line.qty;
  const ratio = state.bulkRatio;
  const big = (c: Candidate) => !!ratio && c.item.perishable && c.baseQty! > ratio * smallest;
  const cost = (c: Candidate) => (big(c) ? Math.ceil(need / c.baseQty! - 1e-9) * c.price : c.unitPrice! * need);
  return { cost, wholePack: pool.some(big) };
}

const cheapest = <T>(xs: T[], by: (x: T) => number) => xs.reduce((a, b) => (by(b) < by(a) ? b : a));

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

  const keys = keysFor(line, state);
  const all = candidates(match.items, keys, date);
  const usable = allowed ? all.filter((c) => allowed.includes(c.key)) : all;
  const first = match.items[0]!;
  if (!usable.length) {
    return { ...blank, status: 'unpriced', label: itemLabel(first), itemId: first.id, perishable: first.perishable };
  }

  const old = (...cs: Candidate[]) => {
    const keys = [...new Set(cs.filter((c) => isStale(c.item, c.offer, date)).map((c) => c.key))];
    return keys.length ? { stale: keys } : {};
  };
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
    if (all.length === 1) return { save: 0, status: 'only', ...describe(only), ...old(only) };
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

  const pool = all.filter((c) => c.unitPrice !== undefined && c.baseUnit === usable[0]!.baseUnit);
  const { cost, wholePack } = costing(line, pool, state);
  const best = cheapest(usable, cost);
  const others = pool.filter((c) => c.key !== best.key);
  if (!others.length) return { save: 0, status: 'only', ...describe(best), ...old(best) };

  const next = cheapest(others, cost);
  const estimate = others.find((c) => c.offer.source === 'website' && isCostco(state.stores, c.key));
  return {
    status: 'ok',
    ...describe(best),
    otherKey: next.key,
    otherUnitPrice: next.unitPrice,
    save: wholePack
      ? Math.max(0, cost(next) - cost(best))
      : Math.max(0, (next.unitPrice! - best.unitPrice!) * best.baseQty! * line.qty),
    ...old(best, next),
    checkShelf: estimate?.key,
    wholePack: wholePack || undefined,
  };
}

/**
 * What the line would cost in each price group that can supply it. Lines that
 * cannot be compared by unit price cost 0 wherever they are sold, so they only
 * count towards keeping a store they need.
 */
function costsByKey(line: LineLike, state: State, date: string): Map<string, number> {
  const out = new Map<string, number>();
  const match = resolve(line, state.items);
  if (match.kind !== 'match') return out;
  const all = candidates(match.items, keysFor(line, state), date);
  if (!all.length) return out;
  if (!comparable(all)) {
    for (const c of all) out.set(c.key, 0);
    return out;
  }
  const { cost } = costing(line, all, state);
  for (const c of all) out.set(c.key, Math.min(out.get(c.key) ?? Infinity, cost(c)));
  return out;
}

function bestIn(costs: Map<string, number>, keys: string[]): { key: string; cost: number } | undefined {
  let best: { key: string; cost: number } | undefined;
  for (const key of keys) {
    const cost = costs.get(key);
    if (cost !== undefined && (!best || cost < best.cost)) best = { key, cost };
  }
  return best;
}

function subsets<T>(all: T[], size: number): T[][] {
  if (size === 0) return [[]];
  return all.flatMap((x, i) => subsets(all.slice(i + 1), size - 1).map((rest) => [x, ...rest]));
}

/**
 * Drop stops that save less than `min` over buying their lines at the
 * next-cheapest remaining stop, the weakest first. A stop that is the only
 * source of some line is kept.
 */
function dropSmallStops(keys: string[], lines: Map<string, number>[], min: number): string[] {
  let kept = keys;
  while (kept.length > 1) {
    let weakest: { key: string; loss: number } | undefined;
    for (const key of kept) {
      const rest = kept.filter((k) => k !== key);
      let loss = 0;
      for (const costs of lines) {
        const here = bestIn(costs, kept);
        if (here?.key !== key) continue;
        const alt = bestIn(costs, rest);
        loss = alt ? loss + alt.cost - here.cost : Infinity;
        if (loss === Infinity) break;
      }
      if (!weakest || loss < weakest.loss) weakest = { key, loss };
    }
    if (!weakest || weakest.loss >= min) break;
    kept = kept.filter((k) => k !== weakest.key);
  }
  return kept;
}

/** The price groups to visit, or undefined to buy everything at its cheapest. */
export function chooseStops(lines: LineLike[], state: State, date: string): string[] | undefined {
  const keys = priceKeys(state.stores);
  const costs = lines.map((l) => costsByKey(l, state, date));
  const cheapestAnywhere = costs.map((c) => bestIn(c, keys)?.cost ?? 0);

  let chosen = keys;
  const max = state.maxStops;
  if (max && max < keys.length) {
    let best: { keys: string[]; covered: number; extra: number } | undefined;
    for (const set of subsets(keys, max)) {
      let covered = 0;
      let extra = 0; // money lost against buying each line at its cheapest
      costs.forEach((c, i) => {
        const here = bestIn(c, set);
        if (!here) return;
        covered++;
        extra += here.cost - cheapestAnywhere[i]!;
      });
      if (!best || covered > best.covered || (covered === best.covered && extra < best.extra)) {
        best = { keys: set, covered, extra };
      }
    }
    chosen = best!.keys;
  }

  const min = state.minStopSavings;
  if (min && min > 0) chosen = dropSmallStops(chosen, costs, min);
  return chosen.length < keys.length ? chosen : undefined;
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
