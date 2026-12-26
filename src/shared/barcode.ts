import type { Item, Pack } from './types.ts';

// Barcodes are written several ways: a 12-digit UPC is the same product as the
// 13-digit EAN with a 0 in front, and small packs carry a squeezed 8-digit UPC-E.

const bare = (code: string) => code.replace(/^0+/, '');
export const sameBarcode = (a: string, b: string): boolean => bare(a) === bare(b);

/** Whether the last digit is the check digit the others call for. */
export function validBarcode(code: string): boolean {
  if (!/^(\d{8}|\d{12,14})$/.test(code)) return false;
  let sum = 0;
  for (let i = code.length - 2, weight = 3; i >= 0; i--, weight = 4 - weight) sum += Number(code[i]) * weight;
  return (10 - (sum % 10)) % 10 === Number(code.at(-1));
}

/** An 8-digit UPC-E as the full 12-digit UPC it stands for. */
export function expandUpcE(code: string): string {
  const m = /^([01])(\d{6})(\d)$/.exec(code);
  if (!m) return code;
  const [a, b, c, d, e, f] = m[2]!;
  const body = f! <= '2' ? `${a}${b}${f}0000${c}${d}${e}` : f === '3' ? `${a}${b}${c}00000${d}${e}`
    : f === '4' ? `${a}${b}${c}${d}00000${e}` : `${a}${b}${c}${d}${e}0000${f}`;
  return `${m[1]}${body}${m[3]}`;
}

/**
 * A label the store printed on something it weighed: the digits hold that one
 * package's price, so they cannot stand for the product.
 */
export const weighedLabel = (code: string): boolean => /^(0?2\d{11}|2\d{12})$/.test(code);

/** The item a barcode belongs to, and the pack it is on when that is known. */
export function findBarcode(items: Item[], code: string): { item: Item; pack?: Pack } | undefined {
  for (const item of items) {
    const pack = item.packs?.find((p) => sameBarcode(p.barcode, code));
    if (pack) return { item, pack };
  }
  const item = items.find((i) => i.barcode && sameBarcode(i.barcode, code));
  return item && { item };
}
