import { describe, expect, it } from 'vitest';
import { chainKey, toStores, type Place } from '../src/client/osm.ts';

const place = (name: string, type: string, lat: string, more: Partial<Place> = {}): Place => ({
  name, type, lat, lon: '-74', category: 'shop', ...more,
});

describe('store lookup', () => {
  it('keeps grocery shops, nearest first, each once', () => {
    const near = place('Near Market', 'supermarket', '40.01', { address: { house_number: '1', road: 'Main St', town: 'Anytown' } });
    const found = toStores(
      [place('Far Club', 'wholesale', '40.05'), near, near, place('Fish Co', 'seafood', '40'), place('', 'greengrocer', '40')],
      [40, -74],
      5,
    );
    expect(found.map((f) => f.name)).toEqual(['Near Market', 'Far Club']);
    expect(found[0]!.address).toBe('1 Main St, Anytown');
  });
  it('drops stores outside the chosen distance', () => {
    // 0.05 degrees of latitude is about 3.5 miles.
    const places = [place('Close', 'supermarket', '40.01'), place('Farther', 'supermarket', '40.05')];
    expect(toStores(places, [40, -74], 2).map((f) => f.name)).toEqual(['Close']);
  });
  it('gives branches of one chain the same price list', () => {
    expect(chainKey('Stop & Shop')).toBe(chainKey("Stop n' Shop"));
    expect(chainKey('Costco Wholesale')).toBe('costco');
  });
});
