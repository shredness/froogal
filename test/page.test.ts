import { describe, expect, it } from 'vitest';
import { pagePrice } from '../src/shared/page.ts';

describe('price check from a copied page', () => {
  it('reads Amazon price and unit price, and snaps to the printed size', () => {
    const page = `Amazon.com : Quaker Old Fashioned Oats, 42 Ounce (Pack of 2) : Grocery
      Visit the Quaker Store 4.8 out of 5 stars
      -12% $12.99$12.99 ($0.15$0.15 / Ounce)
      List Price: $14.79 Get Fast, Free Shipping`;
    expect(pagePrice(page)).toEqual({ price: 12.99, size: 84, unit: 'oz', unitPrice: 0.15 });
  });

  it('works out the size from the unit price when none is printed, and per 100 g', () => {
    expect(pagePrice('Coffee beans $18.40 ($0.46 / ounce)')).toEqual({ price: 18.4, size: 40, unit: 'oz', unitPrice: 0.46 });
    expect(pagePrice('Chocolate $4.00 ($1.60 / 100 g)')).toEqual({ price: 4, size: 250, unit: 'g', unitPrice: 0.016 });
    expect(pagePrice('Store site: Peanut Butter 16 oz $3.99 $0.25/oz')).toEqual({ price: 3.99, size: 16, unit: 'oz', unitPrice: 0.25 });
  });

  it('falls back to the first price', () => {
    expect(pagePrice('Bananas $0.29 each')?.price).toBe(0.29);
    expect(pagePrice('no prices here')).toBeUndefined();
  });

  // Made up, in the shapes store pages take when copied. No real page is in here.
  it('starts at the line that names the item, past a cart total and other products', () => {
    const page = `Skip to content\nCart $42.10\nFree delivery on orders over $35.00\nCanned Tuna, 5 oz\n$1.79\n$0.36/oz
      Organic Peanut Butter, 16 oz\n$3.99\n$0.25/oz\nAdd to cart\nYou may also like\nGrape Jelly, 20 oz\n$2.50\n$0.13/oz`;
    expect(pagePrice(page, 'Organic Peanut Butter')).toEqual({ price: 3.99, size: 16, unit: 'oz', unitPrice: 0.25, title: 'Organic Peanut Butter, 16 oz' });
  });

  it('reads a price split into pieces, and takes the size from the name when there is no unit price', () => {
    const page = 'Kirkland Signature Extra Virgin Olive Oil, 2 L\nItem 1234567\nOnline Price\n$\n18\n.\n99\nLess\n-$4.00\nYour Price\n$14.99\nQuantity';
    expect(pagePrice(page, 'Kirkland Signature Olive Oil')).toMatchObject({ price: 14.99, was: 18.99, size: 2, unit: 'l' });
    expect(pagePrice('Whole Milk\nSign in to see the price', 'Whole Milk')).toBeUndefined();
  });

  it('does not borrow the unit price of a product further down', () => {
    const page = `Paper Towels, 12 Rolls\n$21.99\n${'About this item. '.repeat(40)}\nSponges\n$4.00\n$0.50/ct`;
    expect(pagePrice(page, 'Paper Towels')).toMatchObject({ price: 21.99, size: 12, unit: 'ct' });
  });

  it('tells a markdown from the price now', () => {
    expect(pagePrice('Cereal, 18 oz\n$2.99 was $4.49\n$0.17/oz', 'Cereal')).toMatchObject({ price: 2.99, was: 4.49, size: 18, unit: 'oz' });
    expect(pagePrice('Cereal, 18 oz\nSave $1.00\n$3.49', 'Cereal')).toMatchObject({ price: 3.49, size: 18 });
    expect(pagePrice('Cereal, 18 oz\n2 for $5', 'Cereal')).toMatchObject({ price: 2.5, size: 18 });
  });

  it('reads unit prices in cents, per 1 lb, and per ounce for a drink', () => {
    expect(pagePrice('Ketchup, 38 oz\nNow $3.98\n10.5 ¢/oz', 'Ketchup')).toMatchObject({ price: 3.98, size: 38, unit: 'oz' });
    expect(pagePrice('Bananas\n$0.59 / lb', 'Bananas')).toMatchObject({ price: 0.59, size: 1, unit: 'lb' });
    expect(pagePrice('Orange Juice, 52 Fl Oz\n$4.16 ($0.08 / Ounce)', 'Orange Juice')).toMatchObject({ price: 4.16, size: 52, unit: 'fl oz' });
    expect(pagePrice('Napkins, 200 Count\n$3.99 / ea', 'Napkins')).toMatchObject({ price: 3.99, size: 200, unit: 'ct' });
  });

  it('allows for a cheap unit price being rounded, and says when the size does not fit', () => {
    expect(pagePrice('Napkins, 400 Count\n$5.99\n$0.01/ct', 'Napkins')).toMatchObject({ size: 400, unit: 'ct' });
    expect(pagePrice('Rice, 5 lb\n$20.00\n$0.10/oz', 'Rice')).toMatchObject({ size: 200, unit: 'oz', unsureSize: true });
  });

  it('gives no title when no line names the item', () => {
    expect(pagePrice('Dish Soap, 20 oz\n$3.00', 'Olive Oil')?.title).toBeUndefined();
  });
});
