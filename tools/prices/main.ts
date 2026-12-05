// Fills a Froogal price book from online sources.
//
// Froogal itself has no network, so this runs on any computer that does:
//   1. Export the price book from the Prices tab.
//   2. npm run fetch-prices -- --book exported.json --sources my-sources.json --out found.json
//   3. Import found.json on the Prices tab.
// It reads only the files you name and writes only --out.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { openPrices } from '../../src/shared/prices/openprices.ts';
import { parseSources, run, type Book } from '../../src/shared/prices/run.ts';
import { readSecret, Redactor } from './secrets.ts';
import type { Adapter, Context } from '../../src/shared/prices/types.ts';

/** Every adapter the fetcher knows. Store sign-in adapters are added here. */
export const ADAPTERS: Adapter[] = [openPrices];

const GAP_MS = 1100;

// Module-wide, so even an error that ends the run is scrubbed.
const redactor = new Redactor();

function localToday() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

async function main() {
  const { values } = parseArgs({
    options: {
      book: { type: 'string' },
      sources: { type: 'string' },
      out: { type: 'string' },
      date: { type: 'string' },
    },
  });
  if (!values.book || !values.sources || !values.out) {
    console.error('Usage: npm run fetch-prices -- --book exported.json --sources sources.json --out found.json');
    process.exit(2);
  }

  const log = (m: string) => console.log(redactor.scrub(m));

  const book = JSON.parse(readFileSync(values.book, 'utf8')) as Book;
  if (!Array.isArray(book.items)) throw new Error('The --book file is not a Froogal price book.');
  const sources = parseSources(JSON.parse(readFileSync(values.sources, 'utf8')));
  const today = values.date ?? localToday();

  const keys = new Set((book.stores ?? []).map((s) => s.priceKey));
  for (const key of Object.keys(sources.stores)) {
    if (keys.size && !keys.has(key)) log(`Note: "${key}" is not a price list in your book. Its prices would not show.`);
  }

  // Load sign-in details only for adapters the sources file asks for.
  const wanted = new Set(Object.values(sources.stores).flatMap((s) => s.adapters ?? ['openprices']));
  const secrets: Record<string, string> = {};
  const ready: Adapter[] = [];
  for (const adapter of ADAPTERS.filter((a) => wanted.has(a.name))) {
    const missing = adapter.secrets.filter((name) => {
      const s = readSecret(name);
      if (!s) return true;
      redactor.add(s.value);
      secrets[name] = s.value;
      if (s.warning) log(`Warning: ${s.warning}`);
      return false;
    });
    if (missing.length) log(`Skipping ${adapter.name}: set ${missing.map((n) => `${n} or ${n}_FILE`).join(', ')}.`);
    else ready.push(adapter);
  }
  for (const name of wanted) if (!ADAPTERS.some((a) => a.name === name)) log(`Skipping ${name}: no such source.`);

  let first = true;
  const ctx: Context = {
    fetch,
    log,
    secrets,
    headers: { 'user-agent': 'froogal-fetch/0.1 (family grocery list)' },
    pause: () => {
      if (first) { first = false; return Promise.resolve(); }
      return new Promise((r) => setTimeout(r, GAP_MS));
    },
  };

  const { book: found, report } = await run(book, sources, ready, ctx, today);
  writeFileSync(values.out, `${JSON.stringify(found, null, 2)}\n`);

  const section = (title: string, lines: string[]) => lines.length && log(`\n${title} (${lines.length})\n${lines.map((l) => `  ${l}`).join('\n')}`);
  section('Updated', report.updated);
  section('Kept your price', report.kept);
  section('Not found', report.notFound);
  section('No barcode, so not looked up', report.noBarcode);
  section('Errors', report.errors);
  log(`\nWrote ${found.items.length} items to ${values.out}. Import it on the Prices tab.`);
  if (report.updated.length) log('Prices from Open Prices are under the Open Database License (prices.openfoodfacts.org).');
}

main().catch((e: unknown) => {
  console.error(redactor.scrub(`fetch-prices: ${(e as Error).message}`));
  process.exit(1);
});
