// Entry web server.

import http from 'node:http';
import { config } from './config/index.js';
import { initPool, closePool } from './db/pool.js';
import { createApp } from './web/app.js';
import { attachRealtime, closeRealtime } from './web/realtime.js';
import { cancelQrLogin } from './services/zaloConnectService.js';
import { createLogger, setLogLevel } from './utils/logger.js';

const log = createLogger('server');

let cfg;
try {
  cfg = config();
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
setLogLevel(cfg.LOG_LEVEL);

const db = initPool(cfg);
const { app, sessionMiddleware, sessionStore } = createApp({ cfg, db });
const server = http.createServer(app);
attachRealtime(server, { cfg, sessionMiddleware });

server.listen(cfg.PORT, cfg.HOST, () => {
  log.info(`Web đang chạy tại http://${cfg.HOST}:${cfg.PORT} (chế độ ${cfg.ZALO_ADAPTER})`);
});

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  log.info(`Nhận ${signal}, đang tắt…`);
  cancelQrLogin();
  const force = setTimeout(() => process.exit(1), 8000);
  force.unref();
  await closeRealtime().catch(() => {});
  await new Promise((resolve) => server.close(() => resolve()));
  await new Promise((resolve) => sessionStore.close(() => resolve())).catch(() => {});
  await closePool().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (e) => log.error('unhandledRejection', e));
