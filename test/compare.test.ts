import { describe, expect, it } from 'vitest';
import { compare } from '../src/shared/compare.ts';
import type { Item, StoreCode } from '../src/shared/types.ts';

// Made up.
const code = (priceKey: string, c: string, text: string, price: number, extra: Partial<StoreCode> = {}): StoreCode =>
  ({ priceKey, code: c, text, last: { date: '2026-11-01', price }, receipts: 1, ...extra });
const items = [
  { id: 'eggs', brand: '', product: 'Eggs', variant: '', aliases: '', perishable: true, genericOk: true, offers: {
    amazon: { price: 4.5, size: 18, unit: 'ct', source: 'receipt', seen: '2026-11-01' },
    costco: { price: 5.5, size: 24, unit: 'ct', source: 'receipt', seen: '2026-11-02' },
  } },
  { id: 'oats', brand: '', product: 'Old Fashioned Oats', variant: '', aliases: '', perishable: false, genericOk: true, offers: {
    stop: { price: 4, size: 42, unit: 'oz', source: 'manual', seen: '2026-11-03' },
  } },
] as unknown as Item[];
const codes = [
  code('amazon', 'B0EGGS', 'Store Brand Eggs, 18 ct', 4.5, { itemId: 'eggs' }),
  code('costco', '1234', 'KS EGGS 24 CT', 6, { itemId: 'eggs' }),
  code('amazon', 'B0MILK', 'Fresh Brand, Whole Milk, 128 oz', 4.99),
  code('costco', '5678', 'KS WHOLE MILK 1 GAL', 3.89),
  code('amazon', 'B0OATS', 'Quaker Old Fashioned Oats, 84 oz', 12.99),
  code('amazon', 'B0CAKE', 'Birthday Cake, 30 oz', 20),
];

describe('compare what was bought', () => {
  const rows = compare(codes, items, '2026-12-07');
  const row = (key: string) => rows.find((r) => r.key === key)!;

  it('groups paired products by item and prices every store per unit', () => {
    expect(row('item:eggs').prices.map((p) => [p.priceKey, +p.unitPrice!.toFixed(3)])).toEqual([['costco', 0.229], ['amazon', 0.25]]);
    expect(row('item:eggs').codes).toHaveLength(2);
  });

  it('suggests likely matches at other stores by name and unit, liquids in oz or fl oz alike', () => {
    expect(row('amazon:B0MILK').likely.map((p) => [p.priceKey, p.code])).toEqual([['costco', '5678']]);
    expect(Math.round(row('amazon:B0MILK').saving * 100)).toBe(22);
    // A price-book item at a store never bought from.
    expect(row('amazon:B0OATS').likely.map((p) => [p.priceKey, p.itemId])).toEqual([['stop', 'oats']]);
    expect(row('amazon:B0CAKE').likely).toEqual([]);
  });

  it('puts the biggest savings first', () => {
    expect(rows.slice(0, 2).map((r) => r.key)).toEqual(['amazon:B0OATS', 'amazon:B0MILK']);
  });
});
