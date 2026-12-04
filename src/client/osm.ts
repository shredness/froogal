// Looked up from the phone, so the server never needs to reach the internet.
// Uses OpenStreetMap's geocoder only: its usage policy asks for at most one
// request a second, from a person's own action.
const SEARCH = 'https://nominatim.openstreetmap.org/search?format=jsonv2&';
const KINDS = ['supermarket', 'wholesale', 'greengrocer'];
const RADIUS_KM = 8;
const GAP_MS = 1100;

export interface Found {
  name: string;
  chain: string;
  address: string;
  miles: number;
}

export interface Place {
  lat: string;
  lon: string;
  category?: string;
  type?: string;
  name?: string;
  address?: Record<string, string | undefined>;
  extratags?: Record<string, string | undefined> | null;
}

function miles(a: [number, number], b: [number, number]) {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLon = (b[1] - a[1]) * rad * Math.cos(a[0] * rad);
  return Math.hypot(dLat, dLon) * 3959;
}

/** Grocery stores only, nearest first, each listed once. */
export function toStores(places: Place[], here: [number, number]): Found[] {
  const found = new Map<string, Found>();
  for (const p of places) {
    if (!p.name || p.category !== 'shop' || !KINDS.includes(p.type ?? '')) continue;
    const a = p.address ?? {};
    const street = [a.house_number, a.road].filter(Boolean).join(' ');
    const store = {
      name: p.name,
      chain: p.extratags?.brand ?? p.name,
      address: [street, a.city ?? a.town ?? a.village ?? a.hamlet ?? a.suburb].filter(Boolean).join(', '),
      miles: miles(here, [Number(p.lat), Number(p.lon)]),
    };
    found.set(`${store.name}|${store.address}`, store);
  }
  return [...found.values()].sort((x, y) => x.miles - y.miles).slice(0, 30);
}

async function search(params: Record<string, string>): Promise<Place[]> {
  const res = await fetch(SEARCH + new URLSearchParams(params));
  if (!res.ok) throw new Error('The store lookup is busy. Try again in a minute.');
  return (await res.json()) as Place[];
}

const pause = () => new Promise((r) => setTimeout(r, GAP_MS));

export async function storesNear(zip: string): Promise<Found[]> {
  const [place] = await search({ postalcode: zip, countrycodes: 'us', limit: '1' });
  if (!place) throw new Error('No place found for that zip code.');
  const here: [number, number] = [Number(place.lat), Number(place.lon)];

  const dLat = RADIUS_KM / 111;
  const dLon = dLat / Math.cos((here[0] * Math.PI) / 180);
  const viewbox = [here[1] - dLon, here[0] + dLat, here[1] + dLon, here[0] - dLat].map((n) => n.toFixed(4)).join(',');

  const places: Place[] = [];
  for (const kind of KINDS) {
    await pause();
    places.push(...(await search({ q: `[${kind}]`, viewbox, bounded: '1', limit: '40', addressdetails: '1', extratags: '1' })));
  }
  return toStores(places, here);
}

/** Stores of one chain start out sharing a price list. */
export function chainKey(chain: string): string {
  if (/costco/i.test(chain)) return 'costco';
  if (/stop\s*(&|and|n'?)\s*shop/i.test(chain)) return 'stop-shop';
  return chain.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'store';
}
