// Pool mysql2 dùng chung. Mọi thời gian là UTC.

import mysql from 'mysql2/promise';

let pool;

/**
 * @param {object} cfg  kết quả loadConfig()
 * @param {object} [extra]  tùy chọn mysql2 bổ sung (vd: multipleStatements cho migrate)
 */
export function createPool(cfg, extra = {}) {
  const p = mysql.createPool({
    host: cfg.DB_HOST,
    port: cfg.DB_PORT,
    user: cfg.DB_USER,
    password: cfg.DB_PASSWORD,
    database: cfg.DB_NAME,
    connectionLimit: cfg.DB_CONNECTION_LIMIT,
    timezone: 'Z',
    charset: 'utf8mb4_0900_ai_ci',
    supportBigNumbers: true,
    bigNumberStrings: false,
    waitForConnections: true,
    enableKeepAlive: true,
    allowPublicKeyRetrieval: Boolean(cfg.DB_ALLOW_PUBLIC_KEY_RETRIEVAL),
    ...extra,
  });
  p.pool.on('connection', (conn) => {
    conn.query("SET time_zone = '+00:00'");
  });
  return p;
}

export function initPool(cfg) {
  if (!pool) pool = createPool(cfg);
  return pool;
}

export function getPool() {
  if (!pool) throw new Error('DB pool chưa được khởi tạo');
  return pool;
}

export function setPoolForTest(p) {
  pool = p;
}

export async function closePool() {
  if (pool) {
    const p = pool;
    pool = undefined;
    await p.end();
  }
}

/**
 * Chạy fn trong transaction. fn nhận connection; tự commit/rollback.
 * @template T
 * @param {(conn: import('mysql2/promise').PoolConnection) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withTransaction(fn, db = getPool()) {
  const conn = await db.getConnection();
  try {
    await conn.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try { await conn.rollback(); } catch { /* bỏ qua */ }
    throw err;
  } finally {
    conn.release();
  }
}
