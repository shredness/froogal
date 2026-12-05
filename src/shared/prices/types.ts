import type { Item, Offer, Unit } from '../types.ts';

/** Where one price list (a Froogal price key) shops, as the sources file gives it. */
export interface StoreSource {
  /** Part of the store's name as the source spells it, such as "Costco". */
  name: string;
  near?: { lat: number; lon: number; km: number };
  /** Adapters to ask for this price list, in order. The first price found wins. */
  adapters?: string[];
}

export interface ItemSource {
  /** The barcode (UPC or EAN) printed on the pack. */
  barcode?: string;
}

export interface Sources {
  stores: Record<string, StoreSource>;
  items: Record<string, ItemSource>;
  /** Prices seen longer ago than this are ignored. */
  maxAgeDays: number;
  /** A shelf tag or receipt price you saved within this many days is kept. */
  keepOwnDays: number;
}

/** One price to look for. */
export interface Want {
  item: Item;
  priceKey: string;
  store: StoreSource;
  barcode?: string;
  current?: Offer;
  /** YYYY-MM-DD: prices seen before this are too old. */
  since: string;
}

/** One price an adapter found. */
export interface Found {
  price: number;
  size?: number;
  unit?: Unit;
  /** YYYY-MM-DD the price was seen. */
  seen: string;
  /** Where it came from, for the report. Never contains secrets. */
  note: string;
}

export interface Context {
  fetch: typeof fetch;
  /** Called between requests, to keep to each source's rate limit. */
  pause: () => Promise<void>;
  log: (message: string) => void;
  /** Extra request headers, such as a user agent. A browser sends its own. */
  headers?: Record<string, string>;
  /** Secrets the adapter asked for, by name. */
  secrets: Record<string, string>;
}

export interface Adapter {
  name: string;
  /** Names of the secrets it needs; it is skipped unless all are set. */
  secrets: string[];
  lookup(want: Want, ctx: Context): Promise<Found | null>;
}
