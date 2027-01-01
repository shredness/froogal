export const UNITS = ['oz', 'lb', 'g', 'kg', 'fl oz', 'qt', 'gal', 'l', 'ct'] as const;
export type Unit = (typeof UNITS)[number];

export const SOURCES = ['shelf', 'receipt', 'website', 'circular', 'coupon', 'lookup', 'other'] as const;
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

/** One barcode, and what is in the pack that carries it. */
export interface Pack {
  barcode: string;
  size?: number;
  unit?: Unit;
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
  /** The barcode (UPC or EAN) on the pack, for price lookups. */
  barcode?: string;
  /** Every pack of it scanned so far. Stores sell different sizes, each with its own barcode. */
  packs?: Pack[];
  offers: Record<string, Offer>;
}

/**
 * A product as one store's receipts name it: the store's item number (or the
 * printed text), linked once to an item and its pack size so every later
 * receipt prices that item by itself.
 */
export interface StoreCode {
  priceKey: string;
  code: string;
  /** The description as the receipt prints it. */
  text: string;
  itemId?: string;
  size?: number;
  unit?: Unit;
  /** Not something the family compares, such as bags or a gift card. */
  ignore?: boolean;
  /** The newest receipt that had it: price per pack before and after instant savings. */
  last: {
    date: string; price: number; sale?: number;
    /** Sold by weight: the prices are for one of this unit, not for a pack. */
    per?: Unit;
  };
  /** How many receipts it has been on. */
  receipts: number;
}

export interface Store {
  id: string;
  name: string;
  chain: string;
  address: string;
  /** Stores with the same key share one price list. */
  priceKey: string;
  /** Where the store is, when it was found by search. Narrows price lookups. */
  lat?: number;
  lon?: number;
  /** The store website's search page, with {item} where the words go. Unset uses the known one for the chain. */
  searchUrl?: string;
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
  /** Price lists in this comparison whose price is old enough to check again. */
  stale?: string[];
  /** A perishable pack was judged by what it costs whole, not by unit price. */
  wholePack?: boolean;
}

export interface Line {
  id: string;
  text: string;
  qty: number;
  /** Set when a person picks the item by hand. */
  itemId?: string;
  addedBy: string;
  done?: { by: string; at: string };
  /** Price lists whose store did not have it on this trip. Cleared when the list is reopened. */
  missing?: string[];
  plan?: Plan;
}

export type ListStatus = 'open' | 'final' | 'shopping' | 'done';

export interface ShoppingList {
  id: string;
  status: ListStatus;
  lines: Line[];
  finalizedOn?: string;
  /** When shopping was done. Cleared when the list is reopened. */
  finished?: string;
  /** A coordinator marked the list ready for the runner. Cleared when it is finalized. */
  ready?: { by: string; at: string };
}

export interface State {
  stores: Store[];
  items: Item[];
  list: ShoppingList;
  /** Put off until next week. These become the next list when it is started. */
  next?: Line[];
  maxStops: number | null;
  /** A stop that saves less than this (dollars) is folded into the others. */
  minStopSavings?: number | null;
  /**
   * A perishable pack more than this many times the smallest pack on offer is
   * judged by its whole price, since what is not used is wasted.
   */
  bulkRatio?: number | null;
  /** Receipt products, by store price list. Missing in data saved before receipts. */
  codes?: StoreCode[];
}

export const emptyState = (listId = 'list-1'): State => ({
  stores: [],
  items: [],
  list: { id: listId, status: 'open', lines: [] },
  maxStops: null,
  minStopSavings: null,
  bulkRatio: null,
});
