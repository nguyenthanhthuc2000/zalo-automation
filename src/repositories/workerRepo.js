// worker_state (1 dòng) + worker_commands (kênh lệnh web → worker).

export async function getWorkerState(db) {
  const [rows] = await db.execute(
    `SELECT status, adapter, pid, hostname, started_at, heartbeat_at, last_tick_at, message,
            TIMESTAMPDIFF(SECOND, heartbeat_at, UTC_TIMESTAMP(3)) AS heartbeat_age
       FROM worker_state WHERE id = 1`,
  );
  return rows[0] ?? null;
}

export async function setWorkerState(db, fields) {
  const allowed = ['status', 'adapter', 'pid', 'hostname', 'started_at', 'heartbeat_at', 'last_tick_at', 'message'];
  const keys = Object.keys(fields).filter((k) => allowed.includes(k));
  if (!keys.length) return;
  await db.execute(
    `UPDATE worker_state SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = 1`,
    keys.map((k) => fields[k]),
  );
}

export async function heartbeat(db, { message = null, adapter = null } = {}) {
  await db.execute(
    'UPDATE worker_state SET heartbeat_at = UTC_TIMESTAMP(3), message = ?, adapter = COALESCE(?, adapter) WHERE id = 1',
    [message, adapter],
  );
}

export async function insertCommand(db, type, userId = null) {
  const [res] = await db.execute('INSERT INTO worker_commands (type, requested_by) VALUES (?, ?)', [type, userId]);
  return res.insertId;
}

export async function hasPendingCommand(db, type) {
  const [rows] = await db.execute(
    "SELECT id FROM worker_commands WHERE type = ? AND status IN ('pending','processing') LIMIT 1",
    [type],
  );
  return rows.length > 0;
}

/** Lấy 1 lệnh pending (khóa dòng). Gọi trong transaction. */
export async function claimCommand(db) {
  const [rows] = await db.query(
    `SELECT id, type FROM worker_commands WHERE status = 'pending' ORDER BY id ASC LIMIT 1 FOR UPDATE SKIP LOCKED`,
  );
  if (!rows.length) return null;
  await db.execute("UPDATE worker_commands SET status = 'processing' WHERE id = ?", [rows[0].id]);
  return rows[0];
}

export async function finishCommand(db, id, status, result) {
  await db.execute(
    'UPDATE worker_commands SET status = ?, result = CAST(? AS JSON), processed_at = UTC_TIMESTAMP(3) WHERE id = ?',
    [status, JSON.stringify(result ?? null), id],
  );
}

/** Lệnh đang 'processing' khi worker chết → đánh dấu failed. */
export async function failStaleCommands(db) {
  await db.execute(
    `UPDATE worker_commands SET status = 'failed', result = CAST(? AS JSON), processed_at = UTC_TIMESTAMP(3)
      WHERE status = 'processing'`,
    [JSON.stringify({ error: 'Worker khởi động lại khi đang xử lý' })],
  );
}

export async function commandsFinishedSince(db, since) {
  const [rows] = await db.execute(
    `SELECT id, type, status, result FROM worker_commands WHERE processed_at > ? ORDER BY id ASC`,
    [since],
  );
  return rows;
}
