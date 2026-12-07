import { describe, expect, it } from 'vitest';
import { dueStaples, listText, staples, type Purchase } from '../src/shared/staples.ts';
import type { Item, StoreCode } from '../src/shared/types.ts';

// Made up.
const line = (code: string, text: string, qty = 1) => ({ code, text, qty, amount: 3 * qty, savings: 0 });
const buy = (priceKey: string, date: string, ...lines: ReturnType<typeof line>[]): Purchase => ({ priceKey, date, lines });
const eggsA = line('B0EGGS', 'Store Brand Cage Free Brown Eggs, 18 ct');
const eggsC = line('1234', 'KS EGGS 24 CT');
const milk = line('B0MILK', 'Fresh Brand, Whole Milk, 128 oz', 2);
const once = line('B0CAKE', 'Birthday Cake, 30 oz');

const purchases = [
  buy('amazon', '2026-09-01', milk, once),
  buy('amazon', '2026-09-15', milk),
  buy('amazon', '2026-09-16', milk), // a split order, same visit
  buy('amazon', '2026-10-06', eggsA),
  buy('amazon', '2026-10-27', eggsA),
  buy('costco', '2026-11-17', eggsC),
  buy('amazon', '2026-10-13', milk),
  buy('amazon', '2026-11-10', milk),
  buy('amazon', '2024-01-01', line('B0OLD', 'Old Snack, 5 oz')),
  buy('amazon', '2024-02-01', line('B0OLD', 'Old Snack, 5 oz')),
  buy('amazon', '2024-03-01', line('B0OLD', 'Old Snack, 5 oz')),
  buy('amazon', '2025-01-10', line('B0TREE', 'Holiday Cookies, 20 oz')),
  buy('amazon', '2025-12-10', line('B0TREE', 'Holiday Cookies, 20 oz')),
  buy('amazon', '2026-11-30', line('B0TREE', 'Holiday Cookies, 20 oz')),
];
const items = [{ id: 'eggs', brand: '', product: 'Eggs', variant: '', aliases: '', perishable: true, genericOk: true, offers: {} }] as unknown as Item[];
const codes: StoreCode[] = [
  { priceKey: 'amazon', code: 'B0EGGS', text: eggsA.text, itemId: 'eggs', last: { date: '2026-10-27', price: 4 }, receipts: 2 },
  { priceKey: 'costco', code: '1234', text: eggsC.text, itemId: 'eggs', last: { date: '2026-11-17', price: 6 }, receipts: 1 },
];

describe('staples', () => {
  const all = staples(purchases, codes, items, '2026-12-07');

  it('finds what is bought on three or more days, with how often', () => {
    const byKey = Object.fromEntries(all.map((s) => [s.key, s]));
    // Paired with one item, so Amazon and Costco eggs count together.
    expect(byKey['item:eggs']).toMatchObject({ text: 'Eggs', times: 3, every: 21, last: '2026-11-17', due: '2026-12-08', stopped: false });
    // The split order on 09-15 and 09-16 is one visit, with 4 packs.
    expect(byKey['amazon:B0MILK']).toMatchObject({ text: 'Whole Milk', times: 4, every: 28, qty: 2, due: '2026-12-08' });
    expect(byKey['amazon:B0OLD']).toMatchObject({ stopped: true });
    expect(all.some((s) => s.key === 'amazon:B0CAKE')).toBe(false); // once
    expect(all.some((s) => s.key === 'amazon:B0TREE')).toBe(false); // once a year is not a staple
  });

  it('suggests only what is due, still bought, and not on the list', () => {
    expect(dueStaples(all, '2026-12-07', []).map((s) => s.key)).toEqual(['amazon:B0MILK', 'item:eggs']);
    expect(dueStaples(all, '2026-12-07', [{ text: 'whole milk' }, { text: 'eggs please', itemId: 'eggs' }])).toEqual([]);
    expect(dueStaples(all, '2026-11-20', [])).toEqual([]);
  });

  it('turns a receipt name into a list line', () => {
    expect(listText('Amazon Grocery, Yellow Onions, 3 lb')).toBe('Yellow Onions');
    expect(listText('365 by Whole Foods Market, Organic Baby Spinach, 5 oz')).toBe('Organic Baby Spinach');
    expect(listText('KS EGGS 24 CT')).toBe('Eggs');
  });
});
