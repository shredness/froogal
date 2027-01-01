import type { Action } from './ops.ts';

// Two roles. A coordinator builds the list from their phone. A runner also
// looks up prices, keeps the price book and stores, finalizes the split and
// shops. The owner is always a runner.

/** What a coordinator may do: build the list and say it is ready. */
const COORDINATOR: ReadonlySet<Action['type']> = new Set(['addLine', 'editLine', 'pickItem', 'removeLine', 'moveLine', 'putItem', 'setReady']);

export const allowed = (who: { runner: boolean }, op: Pick<Action, 'type'>) => who.runner || COORDINATOR.has(op.type);
