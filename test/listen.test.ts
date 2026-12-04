import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, get, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { listen } from '../src/server/listen.ts';

// Windows has no socket files; this runs in CI and on Linux.
describe.skipIf(process.platform === 'win32')('socket file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'froogal-sock-'));
  const socketPath = join(dir, 'run', 'app.sock');
  const servers: Server[] = [];
  const start = () => {
    const server = createServer((_, res) => res.end('ok'));
    servers.push(server);
    return new Promise<void>((resolve) => listen(server, { socketPath, port: 0 }, resolve));
  };
  const ask = () =>
    new Promise<string>((resolve, reject) => {
      get({ socketPath, path: '/' }, (res) => {
        let body = '';
        res.on('data', (d) => (body += d)).on('end', () => resolve(body));
      }).on('error', reject);
    });

  afterAll(() => {
    for (const s of servers) s.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('serves through the file and lets another user connect', async () => {
    await start();
    expect(await ask()).toBe('ok');
    expect(statSync(socketPath).mode & 0o777).toBe(0o666);
  });

  it('replaces a socket left behind', async () => {
    await start();
    expect(await ask()).toBe('ok');
  });

  it('will not delete an ordinary file', () => {
    const file = join(dir, 'keep.txt');
    writeFileSync(file, 'x');
    const server = createServer();
    server.on('error', () => {});
    listen(server, { socketPath: file, port: 0 }, () => {});
    expect(statSync(file).isFile()).toBe(true);
  });
});
