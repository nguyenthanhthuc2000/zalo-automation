// Chạy migrations/NNN_*.sql theo thứ tự, ghi lại trong schema_migrations.

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations');

/**
 * @param {import('mysql2/promise').Pool} pool  pool có multipleStatements: true
 * @param {(msg: string) => void} [log]
 * @returns {Promise<string[]>} danh sách migration vừa chạy
 */
export async function runMigrations(pool, log = () => {}) {
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name VARCHAR(255) PRIMARY KEY,
    applied_at DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3))
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  const [rows] = await pool.query('SELECT name FROM schema_migrations');
  const applied = new Set(rows.map((r) => r.name));
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => /^\d{3}_[\w-]+\.sql$/.test(f)).sort();

  const ran = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
    log(`→ ${file}`);
    // DDL trong MySQL tự commit; mỗi file được viết để chạy trọn vẹn một lần.
    await pool.query(sql);
    await pool.execute('INSERT INTO schema_migrations (name) VALUES (?)', [file]);
    ran.push(file);
  }
  return ran;
}
