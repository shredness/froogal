import { join } from 'node:path';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { listen } from './listen.ts';

const root = join(import.meta.dirname, '..', '..');
const dataDir = process.env.DATA_DIR || join(root, 'data');
const port = Number(process.env.PORT || 8080);
const socketPath = process.env.SOCKET_PATH || undefined;
const publicUrl = process.env.PUBLIC_URL || `http://localhost:${port}`;

const db = openDb(dataDir);

if (process.argv[2] === 'recover') {
  // `docker exec froogal node src/server/main.ts recover` when the owner loses their phone.
  const owner = db.owner();
  const t = db.invite(true, owner?.id ?? null);
  console.log(`Owner sign-in link, valid 48 hours, one use:\n${publicUrl}/#invite=${t}`);
  db.close();
} else {
  if (!db.hasOwner()) {
    db.clearOwnerInvites();
    console.log(`No family yet. Open this once to become the owner (48 hours):\n${publicUrl}/#invite=${db.invite(true)}`);
  }
  const server = createApp({ db, webRoot: join(root, 'dist'), publicUrl });
  server.headersTimeout = 15_000;
  server.requestTimeout = 30_000;
  listen(server, { socketPath, port }, () => console.log(`Froogal listening on ${socketPath ?? port}`));
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => server.close(() => { db.close(); process.exit(0); }));
  }
}
