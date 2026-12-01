// Entry worker — process độc lập với web. Chạy đúng 1 instance.

import { config } from './config/index.js';
import { initPool, closePool } from './db/pool.js';
import { createLogger, setLogLevel } from './utils/logger.js';
import { WorkerRuntime } from './workers/WorkerRuntime.js';

const log = createLogger('worker');

let cfg;
try {
  cfg = config();
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
setLogLevel(cfg.LOG_LEVEL);

const db = initPool(cfg);
const runtime = new WorkerRuntime({ cfg, db, log });

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(`Nhận ${signal}`);
  try {
    await runtime.stop();
  } finally {
    await closePool().catch(() => {});
    process.exit(0);
  }
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (e) => log.error('unhandledRejection', e));

try {
  await runtime.start();
} catch (e) {
  log.error('Worker không khởi động được', e);
  await closePool().catch(() => {});
  process.exit(1);
}
