import { applyOp, type Action, type Op } from '../shared/ops.ts';
import { emptyState, type State } from '../shared/types.ts';
import { uid } from './dom.ts';

export interface Member {
  id: number;
  name: string;
  owner: boolean;
  /** Missing only in data saved by an older version, when everyone was one. */
  runner?: boolean;
  devices?: number;
}

/** Runners look up prices, finalize and shop. Coordinators build the list. */
export const isRunner = (m: Member | undefined = data.me) => m?.runner !== false;

interface Saved {
  me?: Member;
  members: Member[];
  rev: number;
  base: State;
  pending: Op[];
}

const KEY = 'froogal';
const blank = (): Saved => ({ members: [], rev: 0, base: emptyState(), pending: [] });

function load(): Saved {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Saved | null;
    if (saved?.base) return saved;
  } catch {}
  return blank();
}

export let data = load();
export let online = true;
export let problem = '';

let onData = () => {};
let onStatus = () => {};
export function subscribe(dataChanged: () => void, statusChanged: () => void) {
  onData = dataChanged;
  onStatus = statusChanged;
}

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
  } catch {
    problem = 'This phone is out of storage.';
  }
}

/** The server's state with this phone's unsent changes on top. */
export function view(): State {
  const state = structuredClone(data.base);
  const ctx = { by: data.me?.name ?? 'me', at: new Date().toISOString() };
  for (const op of data.pending) applyOp(state, op, ctx);
  return state;
}

export function dispatch(...actions: Action[]) {
  data.pending.push(...actions.map((a) => ({ ...a, id: uid() }) as Op));
  persist();
  onData();
  void sync();
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(res.status, json.error ?? 'The server had a problem.');
  return json as T;
}

/** Queued ops to send in one go: at most 200, and well under the server's size limit, since receipts are big. */
function batch(ops: Op[]): Op[] {
  let bytes = 0;
  const out: Op[] = [];
  for (const op of ops.slice(0, 200)) {
    bytes += JSON.stringify(op).length;
    if (out.length && bytes > 300_000) break;
    out.push(op);
  }
  return out;
}

type Snapshot = { rev: number; state: State; me: Member; members: Member[]; done?: string[] };

let running: Promise<void> | undefined;
let again = false;

export function sync(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      await once();
    } while (again || (online && !problem && data.me && data.pending.length));
  })().finally(() => (running = undefined));
  return running;
}

async function once() {
  try {
    const snap = await api<Snapshot>('/api/sync', { ops: batch(data.pending) });
    const done = new Set(snap.done);
    const before = JSON.stringify([data.me, data.members, view()]);
    data = {
      me: snap.me,
      members: snap.members,
      rev: snap.rev,
      base: snap.state,
      pending: data.pending.filter((o) => !done.has(o.id)),
    };
    online = true;
    problem = '';
    persist();
    if (before !== JSON.stringify([data.me, data.members, view()])) onData();
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      // Signed out or removed: nothing of the family stays on the phone.
      const wasIn = !!data.me;
      forget();
      online = true;
      if (wasIn) onData();
    } else if (e instanceof ApiError) {
      online = true;
      problem = e.message;
    } else {
      online = false;
    }
  }
  onStatus();
}

export function forget() {
  data = blank();
  persist();
}
