import { priceOn, type Priced } from './pricing.ts';
import type { Item, Offer } from './types.ts';

export interface Elsewhere extends Priced {
  priceKey: string;
  seen: string;
}

export interface Standing {
  here: Priced;
  /** The cheapest other store by unit price, when one can be compared. */
  best?: Elsewhere;
  /** How much less the cheaper of the two costs per unit (0 to 1). */
  gap: number;
  cheapestHere: boolean;
  /** Other stores have prices, but in another kind of unit or with no pack size. */
  apart: boolean;
}

/** How a price just read off a shelf compares by unit price with the item's other stores. */
export function standing(item: Pick<Item, 'offers'>, priceKey: string, offer: Offer, keys: string[], date: string): Standing | null {
  const here = priceOn(offer, date);
  if (!here) return null;
  const others = keys.filter((k) => k !== priceKey).flatMap((k) => {
    const o = item.offers[k];
    const p = o && priceOn(o, date);
    return p ? [{ ...p, priceKey: k, seen: o.seen }] : [];
  });
  const best = others.filter((o) => here.unitPrice !== undefined && o.unitPrice !== undefined && o.baseUnit === here.baseUnit)
    .sort((a, b) => a.unitPrice! - b.unitPrice!)[0];
  if (!best) return { here, gap: 0, cheapestHere: false, apart: others.length > 0 };
  const cheapestHere = here.unitPrice! <= best.unitPrice!;
  const [low, high] = cheapestHere ? [here.unitPrice!, best.unitPrice!] : [best.unitPrice!, here.unitPrice!];
  return { here, best, gap: 1 - low / high, cheapestHere, apart: false };
}
