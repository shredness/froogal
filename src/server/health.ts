// Container health check, for either a socket file or a port.
import { get } from 'node:http';

const { SOCKET_PATH, PORT = '8080' } = process.env;
const where = SOCKET_PATH ? { socketPath: SOCKET_PATH } : { host: '127.0.0.1', port: Number(PORT) };

get({ ...where, path: '/healthz', timeout: 3000 }, (res) => process.exit(res.statusCode === 200 ? 0 : 1))
  .on('timeout', () => process.exit(1))
  .on('error', () => process.exit(1));
