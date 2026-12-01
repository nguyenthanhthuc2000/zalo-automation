#!/usr/bin/env node
// npm run migrate — chạy các migration chưa áp dụng.

import { loadDbConfig } from '../src/config/index.js';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrator.js';

const cfg = loadDbConfig();
const pool = createPool(cfg, { multipleStatements: true, connectionLimit: 1 });

try {
  const ran = await runMigrations(pool, (m) => console.log(m));
  console.log(ran.length ? `✔ Đã chạy ${ran.length} migration.` : '✔ Database đã ở phiên bản mới nhất.');
} catch (e) {
  console.error('✖ Migration lỗi:', e.code ?? '', e.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
