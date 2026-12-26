import { describe, expect, it } from 'vitest';
import { isOp } from '../src/shared/ops.ts';
import { learnTemplate, searchLink, templateFor, validTemplate } from '../src/shared/storesearch.ts';
import type { Item, Store } from '../src/shared/types.ts';

const store = (name: string, more: Partial<Store> = {}): Store => ({ id: name.replace(/\W/g, ''), name, chain: name, address: '', priceKey: 'k', ...more });
const item: Item = { id: 'i', brand: "Ben & Jerry's", product: 'Ice Cream 16 oz', variant: '', aliases: '', perishable: false, genericOk: true, offers: {} };

describe('store search links', () => {
  it('knows the usual stores and leaves the size out', () => {
    const link = (name: string) => searchLink([store(name)], 'k', item);
    expect(link('Costco Wholesale')).toBe("https://www.costco.com/s?keyword=Ben%20%26%20Jerry's%20Ice%20Cream");
    expect(link('Stop & Shop')).toBe("https://stopandshop.com/product-search/Ben%20%26%20Jerry's%20Ice%20Cream");
    expect(link('Amazon')).toContain('https://www.amazon.com/s?k=Ben');
    expect(link('Corner Market')).toBeUndefined();
  });

  it('prefers the address the family set, on any store sharing the price list', () => {
    const own = 'https://shop.example/find?q={item}';
    expect(templateFor([store('Costco'), store('Costco B', { searchUrl: own })], 'k')).toBe(own);
    expect(templateFor([store('Costco', { searchUrl: 'javascript:alert(1)//{item}' })], 'k')).toContain('costco.com');
  });

  it('learns the address from a search for the sample word', () => {
    expect(learnTemplate(' https://shop.example/search?q=Milk&src=box ')).toBe('https://shop.example/search?q={item}&src=box');
    expect(learnTemplate('https://milkmart.example/s/milk')).toBe('https://milkmart.example/s/{item}');
    expect(learnTemplate('https://milk.example/s?q=bread')).toBeUndefined();
    expect(learnTemplate('http://shop.example/s?q=milk')).toBeUndefined();
  });

  it('takes only https addresses whose site is fixed, here and on the server', () => {
    const bad = ['javascript:alert(1)//{item}', 'http://a.example/{item}', 'https://{item}.example/', 'https://a.example{item}/x', 'https://me:pw@a.example/{item}', 'https://a.example/'];
    for (const searchUrl of bad) {
      expect(validTemplate(searchUrl)).toBe(false);
      expect(isOp({ id: 'x', type: 'setStores', stores: [store('A', { searchUrl })] })).toBe(false);
    }
    expect(isOp({ id: 'x', type: 'setStores', stores: [store('A', { searchUrl: 'https://a.example/s/{item}' })] })).toBe(true);
  });
});
