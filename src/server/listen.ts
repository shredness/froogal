import { chmodSync, lstatSync, mkdirSync, unlinkSync } from 'node:fs';
import type { Server } from 'node:http';
import { dirname } from 'node:path';

/**
 * Listen on a socket file when one is given (the container then needs no
 * network), otherwise on a TCP port.
 */
export function listen(server: Server, { socketPath, port }: { socketPath?: string; port: number }, ready: () => void) {
  if (!socketPath) return server.listen(port, ready);

  mkdirSync(dirname(socketPath), { recursive: true });
  // A socket left behind by a crash would block the new one. Only remove sockets.
  try {
    if (lstatSync(socketPath).isSocket()) unlinkSync(socketPath);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  return server.listen(socketPath, () => {
    // The reverse proxy runs as a different user. Who can reach the file is
    // decided by which containers have its folder mounted.
    chmodSync(socketPath, 0o666);
    ready();
  });
}
