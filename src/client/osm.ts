// Looked up from the phone, so the server never needs to reach the internet.
export interface Found {
  name: string;
  chain: string;
  address: string;
  miles: number;
}

type Tags = Record<string, string | undefined>;
interface Element {
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Tags;
}

function miles(a: [number, number], b: [number, number]) {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLon = (b[1] - a[1]) * rad * Math.cos(a[0] * rad);
  return Math.hypot(dLat, dLon) * 3959;
}

// The free public server is often at capacity for a few seconds.
async function overpass(query: string): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      body: new URLSearchParams({ data: query }),
    });
    if (res.ok || attempt === 2 || ![429, 502, 503, 504].includes(res.status)) return res;
    await new Promise((r) => setTimeout(r, 3000 * 2 ** attempt));
  }
}

export async function storesNear(zip: string): Promise<Found[]> {
  const where = await fetch(
    `https://nominatim.openstreetmap.org/search?postalcode=${encodeURIComponent(zip)}&countrycodes=us&format=jsonv2&limit=1`,
  );
  if (!where.ok) throw new Error('The zip lookup is busy. Try again.');
  const [place] = (await where.json()) as { lat: string; lon: string }[];
  if (!place) throw new Error('No place found for that zip code.');
  const here: [number, number] = [Number(place.lat), Number(place.lon)];

  const query = `[out:json][timeout:25];nwr["shop"~"^(supermarket|wholesale|greengrocer)$"](around:8000,${here[0]},${here[1]});out center 150;`;
  const res = await overpass(query);
  if (!res.ok) throw new Error('The store lookup is busy. Try again.');
  const { elements } = (await res.json()) as { elements: Element[] };

  const found: Found[] = [];
  for (const e of elements) {
    const t = e.tags ?? {};
    const lat = e.lat ?? e.center?.lat;
    const lon = e.lon ?? e.center?.lon;
    if (!t.name || lat === undefined || lon === undefined) continue;
    const street = [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ');
    found.push({
      name: t.name,
      chain: t.brand ?? t.name,
      address: [street, t['addr:city']].filter(Boolean).join(', '),
      miles: miles(here, [lat, lon]),
    });
  }
  return found.sort((a, b) => a.miles - b.miles).slice(0, 30);
}

/** Stores of one chain start out sharing a price list. */
export function chainKey(chain: string): string {
  if (/costco/i.test(chain)) return 'costco';
  if (/stop\s*(&|and|n'?)\s*shop/i.test(chain)) return 'stop-shop';
  return chain.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'store';
}
