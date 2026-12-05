// Price lookup runs in the browser of whoever presses the button, because the
// server has no network. Found prices go back to the server as ordinary
// changes, so they sync to every phone like a price typed by hand.
import { openPrices } from '../shared/prices/openprices.ts';
import { sourcesFromState } from '../shared/prices/fromState.ts';
import { run } from '../shared/prices/run.ts';
import type { Action } from '../shared/ops.ts';
import { button, closeDialog, h, openDialog, today } from './dom.ts';
import { dispatch, view } from './store.ts';

/** Open Prices asks for at most about one request a second. */
const GAP_MS = 1100;

let running = false;
export const lookupRunning = () => running;

export async function lookUpPrices(redraw: () => void) {
  if (running) return;
  const state = view();
  const sources = sourcesFromState(state);
  const withBarcode = state.items.filter((i) => i.barcode).length;
  if (!Object.keys(sources.stores).length) return alert('Add your stores first, on the Stores tab.');
  if (!withBarcode) return alert('No item has a barcode yet. Add one in an item, under Barcode.');
  if (!navigator.onLine) return alert('Looking up prices needs a connection.');

  const total = withBarcode * Object.keys(sources.stores).length;
  let done = 0;
  let stop = false;
  const status = h('p', { class: 'hint' }, `Looking up 1 of ${total}…`);
  running = true;
  redraw();
  openDialog('Looking up prices', status, button('Stop', () => { stop = true; }));

  let first = true;
  try {
    const { book, report } = await run({ stores: state.stores, items: state.items }, sources, [openPrices], {
      // No cookies and no referrer: Open Prices learns only that someone asked about a barcode.
      fetch: (url, init) => fetch(url, { ...init, credentials: 'omit', referrerPolicy: 'no-referrer' }),
      log: () => {},
      secrets: {},
      pause: async () => {
        if (stop) throw new Error('stopped');
        done++;
        status.textContent = `Looking up ${done} of ${total}…`;
        if (first) { first = false; return; }
        await new Promise((r) => setTimeout(r, GAP_MS));
      },
    }, today());

    const actions: Action[] = book.items.flatMap((item) =>
      Object.entries(item.offers).map(([priceKey, offer]) => ({ type: 'setOffer', itemId: item.id, priceKey, offer }) as Action));
    if (actions.length) dispatch(...actions);

    const stopped = report.errors.some((e) => e.endsWith(': stopped'));
    const errors = report.errors.filter((e) => !e.endsWith(': stopped'));
    const section = (title: string, lines: string[]) =>
      lines.length > 0 && h('details', { open: title === 'Updated' },
        h('summary', {}, `${title} (${lines.length})`),
        h('ul', {}, ...lines.map((l) => h('li', {}, l))));
    openDialog(stopped ? 'Lookup stopped' : 'Lookup done',
      h('p', {}, actions.length
        ? `Saved ${actions.length} price${actions.length === 1 ? '' : 's'}. Finalize or re-split the list to use them.`
        : 'No newer prices found.'),
      section('Updated', report.updated),
      section('Kept your price', report.kept),
      section('Not found', report.notFound),
      section('No barcode, so not looked up', report.noBarcode),
      section('Problems', errors),
      h('p', { class: 'hint' }, 'Prices from Open Prices (prices.openfoodfacts.org), shared under the Open Database License.'),
      button('Close', closeDialog, 'pri'),
    );
  } catch (e) {
    openDialog('Lookup failed', h('p', {}, (e as Error).message || 'Something went wrong.'), button('Close', closeDialog));
  } finally {
    running = false;
    redraw();
  }
}
