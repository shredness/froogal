export const UNITS = ['oz', 'lb', 'g', 'kg', 'fl oz', 'qt', 'gal', 'l', 'ct'] as const;
export type Unit = (typeof UNITS)[number];

export const SOURCES = ['shelf', 'receipt', 'website', 'circular', 'coupon', 'other'] as const;
export type Source = (typeof SOURCES)[number];

/** One price for one item in one price group. */
export interface Offer {
  price?: number;
  size?: number;
  unit?: Unit;
  sale?: number;
  /** YYYY-MM-DD, inclusive. */
  saleEnd?: string;
  /** Digital coupon: the sale only counts once clipped. */
  clipRequired?: boolean;
  clipped?: boolean;
  source: Source;
  /** YYYY-MM-DD the price was seen. */
  seen: string;
}

/** One brand of one product. Offers are keyed by price group, not by store. */
export interface Item {
  id: string;
  brand: string;
  product: string;
  variant: string;
  /** Comma-separated nicknames. */
  aliases: string;
  perishable: boolean;
  /** May be chosen when the list does not name a brand. */
  genericOk: boolean;
  offers: Record<string, Offer>;
}

export interface Store {
  id: string;
  name: string;
  chain: string;
  address: string;
  /** Stores with the same key share one price list. */
  priceKey: string;
}

export type PlanStatus =
  | 'ok' // compared by unit price
  | 'only' // priced in one place
  | 'check' // priced in several places but sizes cannot be compared
  | 'unpriced'
  | 'ambiguous'
  | 'unmatched';

/** Where a line goes, and why. Locked onto lines when a list is finalized. */
export interface Plan {
  status: PlanStatus;
  label: string;
  itemId?: string;
  priceKey?: string;
  price?: number;
  onSale?: boolean;
  saleEnd?: string;
  size?: number;
  unit?: Unit;
  unitPrice?: number;
  baseUnit?: string;
  otherKey?: string;
  otherUnitPrice?: number;
  /** Savings for the whole line against the next-cheapest price group. */
  save: number;
  perishable: boolean;
  /** Price group whose website price may be higher than the shelf. */
  checkShelf?: string;
}

export interface Line {
  id: string;
  text: string;
  qty: number;
  /** Set when a person picks the item by hand. */
  itemId?: string;
  addedBy: string;
  done?: { by: string; at: string };
  plan?: Plan;
}

export type ListStatus = 'open' | 'final' | 'shopping' | 'done';

export interface ShoppingList {
  id: string;
  status: ListStatus;
  lines: Line[];
  finalizedOn?: string;
}

export interface State {
  stores: Store[];
  items: Item[];
  list: ShoppingList;
  maxStops: number | null;
}

export const emptyState = (listId = 'list-1'): State => ({
  stores: [],
  items: [],
  list: { id: listId, status: 'open', lines: [] },
  maxStops: null,
});
