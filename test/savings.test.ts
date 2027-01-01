import { describe, expect, it } from 'vitest';
import type { ReceiptLine } from '../src/shared/receipts.ts';
import { byMonth, savings, type PricedItem } from '../src/shared/savings.ts';
import { emptyState, type Item, type Offer, type State, type StoreCode } from '../src/shared/types.ts';

// Made up. Each item is sold in 10 oz packs unless it says otherwise.
const offer = (price: number, seen: string, extra: Partial<Offer> = {}): Offer => ({ price, size: 10, unit: 'oz', source: 'shelf', seen, ...extra });
const item = (id: string, offers: Record<string, Offer> = {}, extra: Partial<Item> = {}): Item =>
  ({ id, brand: '', product: id, variant: '', aliases: '', perishable: false, genericOk: true, offers, ...extra });
const line = (code: string, amount: number, extra: Partial<ReceiptLine> = {}): ReceiptLine => ({ code, text: code, qty: 1, amount, savings: 0, ...extra });
const code = (priceKey: string, c: string, itemId?: string, extra: Partial<StoreCode> = {}): StoreCode =>
  ({ priceKey, code: c, text: c, last: { date: '2026-12-01', price: 1 }, receipts: 1, ...(itemId ? { itemId, size: 10, unit: 'oz' as const } : {}), ...extra });
const buy = (priceKey: string, date: string, ...lines: ReceiptLine[]) => ({ priceKey, date, lines });
function family(items: Item[], codes: StoreCode[], keys = ['costco', 'stop']): State {
  return { ...emptyState(), items, codes, stores: keys.map((k) => ({ id: k, name: k, chain: k, address: '', priceKey: k })) };
}
const D = '2026-12-05';

describe('savings', () => {
  const items = () => [item('rice', { stop: offer(8, '2026-12-01') }), item('beans', { costco: offer(6, '2026-12-01') })];
  const codes = [code('costco', 'RICE', 'rice'), code('stop', 'BEANS', 'beans')];

  it('sets a split trip against the best single store, not the dearest', () => {
    const [t] = savings(family(items(), codes), [buy('costco', D, line('RICE', 5)), buy('stop', '2026-12-06', line('BEANS', 4))], []);
    // All at costco: 5 + 6 = 11. All at stop: 8 + 4 = 12. Paid 9.
    expect(t).toMatchObject({ from: D, to: '2026-12-06', best: 'costco', saved: 2, spent: 9, items: 2 });
  });

  it('claims nothing for a trip to the best store, and a loss when another was cheaper', () => {
    const s = family(items(), codes);
    expect(savings(s, [buy('costco', D, line('RICE', 5))], [])[0]).toMatchObject({ best: 'costco', saved: 0 });
    expect(savings(s, [buy('costco', D, line('RICE', 9.5))], [])[0]).toMatchObject({ best: 'stop', saved: -1.5 });
  });

  it('compares the amount bought, after instant savings and by weight', () => {
    const s = family([item('rice', { stop: offer(2, D, { size: 1, unit: 'lb' }) })], [code('costco', 'RICE', 'rice', { size: 5, unit: 'lb' }), code('stop', 'LOOSE', 'rice')]);
    expect(savings(s, [buy('costco', D, line('RICE', 24, { qty: 2, savings: 2 }))], [])[0]!.lines[0]).toMatchObject({ paid: 22, there: 20 });
    expect(savings(s, [buy('costco', D, line('RICE', 3, { weight: { size: 1.5, unit: 'lb' } }))], [])[0]!.lines[0]).toMatchObject({ paid: 3 });
  });

  it('leaves out and counts what has no fresh price on both sides', () => {
    const s = family([
      item('rice', { stop: offer(8, '2026-08-01') }), // too old
      item('milk', { stop: offer(8, '2026-10-20') }, { perishable: true }), // too old for fresh food
      item('oil', { stop: offer(8, D, { unit: 'fl oz' }) }), // not the same kind of size
      item('salt', { stop: offer(8, D) }),
    ], [code('costco', 'RICE', 'rice'), code('costco', 'MILK', 'milk'), code('costco', 'OIL', 'oil'),
      code('costco', 'SALT', 'salt', { size: undefined, unit: undefined }), code('costco', 'BAG', undefined, { ignore: true }), code('costco', 'NEW')]);
    const [t] = savings(s, [buy('costco', D, ...['RICE', 'MILK', 'OIL', 'SALT', 'BAG', 'NEW'].map((c) => line(c, 1)))], []);
    expect(t).toMatchObject({ items: 5, lines: [], saved: 0, left: { price: 3, size: 1, unpaired: 1 } });
    expect(t!.best).toBeUndefined();
  });

  it('uses the price of that day, not today', () => {
    const there = (now: Offer, ...past: Offer[]) => {
      const s = family([item('rice', { stop: now })], [code('costco', 'RICE', 'rice')]);
      const history: PricedItem[] = past.map((o) => ({ itemId: 'rice', priceKey: 'stop', offer: o }));
      return savings(s, [buy('costco', D, line('RICE', 30))], history)[0]!.lines[0]?.there;
    };
    const now = offer(20, '2026-12-20');
    expect(there(now, offer(6, '2026-11-01'), offer(7, '2026-12-01'))).toBe(7);
    expect(there(now)).toBe(20); // nothing earlier: the first price seen after
    expect(there({ ...now, sale: 3 })).toBe(20); // but not a later sale
    expect(there({ ...now, seen: '2027-06-01' })).toBeUndefined();
    expect(there(now, offer(9, '2026-12-01', { sale: 7, saleEnd: '2026-12-04' }))).toBe(9); // sale over
    expect(there(now, offer(9, '2026-12-01', { sale: 7, saleEnd: D }))).toBe(7);
  });

  it('knows prices from other receipts, and forgets a deleted one', () => {
    const s = family([item('rice')], [code('costco', 'RICE', 'rice'), code('stop', 'RICE S', 'rice')]);
    const trips = savings(s, [buy('costco', D, line('RICE', 9)), buy('stop', '2026-11-20', line('RICE S', 8, { savings: 3 }))], []);
    expect(trips.map((t) => [t.from, t.best, t.saved])).toEqual([[D, 'stop', -1], ['2026-11-20', 'stop', 0]]); // 8 without that day's savings
    const gone = savings(family([item('rice')], [code('costco', 'RICE', 'rice')]), [buy('costco', D, line('RICE', 9))], [{ itemId: 'rice', priceKey: 'stop', offer: offer(5, D) }]);
    expect(gone[0]!.best).toBeUndefined();
  });

  it('lets another brand stand in only when both may, and never trusts costco.com', () => {
    const one = (other: Item) => savings(family([item('ks', {}, { product: 'Rolled Oats' }), other], [code('costco', 'OATS', 'ks')]), [buy('costco', D, line('OATS', 9))], [])[0]!;
    const quaker = (extra: Partial<Item> = {}) => item('quaker', { stop: offer(8, D) }, { brand: 'Quaker', product: 'rolled oats', ...extra });
    expect(one(quaker())).toMatchObject({ best: 'stop', saved: -1 });
    expect(one(quaker({ genericOk: false })).best).toBeUndefined();
    expect(one(quaker({ variant: 'instant' })).best).toBeUndefined();
    const web = family([item('rice', { costco: offer(20, D, { source: 'website' }) })], [code('stop', 'RICE', 'rice')]);
    expect(savings(web, [buy('stop', D, line('RICE', 9))], [])[0]!.best).toBeUndefined();
  });

  it('ignores a store that prices only a little of the trip', () => {
    const s = family([item('rice', { stop: offer(12, D) }), item('gum', { stop: offer(3, D), corner: offer(0.5, D) })],
      [code('costco', 'RICE', 'rice'), code('costco', 'GUM', 'gum')], ['costco', 'stop', 'corner']);
    // The corner shop has cheap gum and no rice: it could not have been the one stop.
    expect(savings(s, [buy('costco', D, line('RICE', 10), line('GUM', 1))], [])[0]).toMatchObject({ best: 'costco', saved: 0, items: 2, left: { price: 0 } });
  });

  it('splits trips after three days and adds months up', () => {
    const s = family(items(), codes);
    const trips = savings(s, [
      buy('costco', '2026-11-29', line('RICE', 9)), buy('costco', '2026-12-01', line('RICE', 9)),
      buy('costco', '2026-12-02', line('RICE', 9)), buy('costco', '2026-12-20', line('RICE', 8.5)),
    ], []);
    expect(trips.map((t) => [t.from, t.to, t.saved])).toEqual([['2026-12-20', '2026-12-20', -0.5], ['2026-12-02', '2026-12-02', -1], ['2026-11-29', '2026-12-01', -2]]);
    expect(byMonth(trips).map((m) => [m.month, m.saved])).toEqual([['2026-12', -1.5], ['2026-11', -2]]);
  });
});
