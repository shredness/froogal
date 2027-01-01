import type { Action } from './ops.ts';
import { keyLabel } from './pricing.ts';
import type { Line, State } from './types.ts';

// A finished list is kept when the next one is started. Until then it is
// still the current list, and can be reopened.

export interface PastList {
  id: string;
  /** When shopping was done: a full timestamp. */
  finished: string;
  lines: Line[];
  /** What each store was called then, since stores can be renamed or removed later. */
  stores: Record<string, string>;
}

/** The finished list as it is kept, or null when there is nothing to keep. */
export function pastList({ list, stores }: State, now: string): PastList | null {
  if (list.status !== 'done' || !list.lines.length) return null;
  const keys = new Set(list.lines.flatMap((l) => l.plan?.priceKey ?? []));
  // Lists finished before the time was noted go by their last tick.
  const lastTick = list.lines.map((l) => l.done?.at ?? '').sort().at(-1);
  return {
    id: list.id,
    finished: list.finished || lastTick || now,
    lines: list.lines,
    stores: Object.fromEntries([...keys].map((k) => [k, keyLabel(stores, k)])),
  };
}

const plain = (text: string) => text.trim().toLowerCase();

/** Whether a past line is already waiting to be bought, this week or next. */
export function waiting(state: State, line: Line): boolean {
  const open = [...(state.list.status === 'done' ? [] : state.list.lines.filter((l) => !l.done)), ...(state.next ?? [])];
  return open.some((l) => plain(l.text) === plain(line.text) || (!!line.itemId && l.itemId === line.itemId));
}

/**
 * Put past lines on the list again: this one while it is open, otherwise next
 * week's. A brand picked by hand is picked again; anything else is matched
 * afresh, so today's best price decides.
 */
export function addAgain(state: State, lines: Line[], date: string, newId: () => string): Action[] {
  const listId = state.list.id;
  const next = state.list.status !== 'open';
  const added = new Set<string>();
  return lines.flatMap((line): Action[] => {
    if (waiting(state, line) || added.has(plain(line.text))) return [];
    added.add(plain(line.text));
    const lineId = newId();
    const picked = state.items.find((i) => i.id === line.itemId);
    return [
      { type: 'addLine', listId, lineId, text: line.text, qty: line.qty, date, ...(next ? { next } : {}) },
      ...(picked ? [{ type: 'pickItem' as const, listId, lineId, itemId: picked.id, date }] : []),
    ];
  });
}
