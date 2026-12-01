// Tiện ích cho integration test: DB test riêng (zalo_auto_sender_test), luôn dùng Mock adapter.

import os from 'node:os';
import path from 'node:path';
import { loadConfig, setConfigForTest } from '../../src/config/index.js';
import { createPool, setPoolForTest } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrator.js';

export const TEST_ATTACHMENTS_DIR = path.join(os.tmpdir(), `zas-test-att-${process.pid}`);

export function testConfig() {
  const cfg = loadConfig({ ...process.env, ATTACHMENTS_DIR: TEST_ATTACHMENTS_DIR });
  if (!/_test$/.test(cfg.DB_NAME)) throw new Error(`Từ chối chạy integration test trên DB "${cfg.DB_NAME}" (tên phải kết thúc bằng _test)`);
  setConfigForTest(cfg);
  return cfg;
}

/** Xóa sạch & migrate lại DB test. Trả về pool (đã đặt làm pool dùng chung). */
export async function resetDatabase(cfg) {
  const admin = createPool(cfg, { multipleStatements: true, connectionLimit: 1 });
  try {
    const [tables] = await admin.query(
      'SELECT table_name AS t FROM information_schema.tables WHERE table_schema = ?',
      [cfg.DB_NAME],
    );
    await admin.query('SET FOREIGN_KEY_CHECKS = 0');
    for (const { t } of tables) await admin.query(`DROP TABLE IF EXISTS \`${t}\``);
    await admin.query('SET FOREIGN_KEY_CHECKS = 1');
    await runMigrations(admin);
  } finally {
    await admin.end();
  }
  const pool = createPool(cfg);
  setPoolForTest(pool);
  return pool;
}

export async function seedConnectedAccount(db) {
  await db.execute("UPDATE zalo_account SET status = 'connected', display_name = 'Test' WHERE id = 1");
}

export async function seedGroup(db, { zaloGroupId = String(Date.now()) + Math.floor(Math.random() * 1000), name = 'Nhóm test', approved = true, present = true } = {}) {
  const [res] = await db.execute(
    'INSERT INTO zalo_groups (zalo_group_id, name, is_approved, is_present) VALUES (?, ?, ?, ?)',
    [zaloGroupId, name, approved ? 1 : 0, present ? 1 : 0],
  );
  return { id: res.insertId, zaloGroupId };
}

export async function seedAutoMessage(db, groupId, { content = 'Xin chào', interval = 30, startAt = new Date(Date.now() - 60_000), nextRunAt = startAt, enabled = true, recall = false } = {}) {
  const [res] = await db.execute(
    `INSERT INTO group_auto_messages (group_id, content, interval_minutes, start_at, next_run_at, is_enabled, recall_previous)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [groupId, content, interval, startAt, nextRunAt, enabled ? 1 : 0, recall ? 1 : 0],
  );
  return res.insertId;
}

export async function setSettings(db, values) {
  for (const [k, v] of Object.entries(values)) {
    await db.execute('UPDATE settings SET value = CAST(? AS JSON) WHERE `key` = ?', [JSON.stringify(v), k]);
  }
}

export async function jobs(db) {
  const [rows] = await db.query('SELECT * FROM message_jobs ORDER BY id');
  return rows;
}
