export async function findUserByUsername(db, username) {
  const [rows] = await db.execute('SELECT * FROM users WHERE username = ?', [username]);
  return rows[0] ?? null;
}

export async function findUserById(db, id) {
  const [rows] = await db.execute(
    'SELECT id, username, display_name, is_active FROM users WHERE id = ?',
    [id],
  );
  return rows[0] ?? null;
}

export async function createUser(db, { username, passwordHash, displayName = null }) {
  const [res] = await db.execute(
    'INSERT INTO users (username, password_hash, display_name) VALUES (?, ?, ?)',
    [username, passwordHash, displayName],
  );
  return res.insertId;
}

export async function updatePassword(db, id, passwordHash) {
  await db.execute(
    `UPDATE users SET password_hash = ?, failed_login_count = 0, locked_until = NULL, updated_at = UTC_TIMESTAMP(3)
     WHERE id = ?`,
    [passwordHash, id],
  );
}

export async function recordLoginSuccess(db, id) {
  await db.execute(
    `UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = UTC_TIMESTAMP(3),
            updated_at = UTC_TIMESTAMP(3) WHERE id = ?`,
    [id],
  );
}

/** Tăng số lần sai; đạt ngưỡng thì khóa tạm và đếm lại từ 0. */
export async function recordLoginFailure(db, id, { maxFailures, lockMinutes }) {
  await db.execute(
    'UPDATE users SET failed_login_count = failed_login_count + 1, updated_at = UTC_TIMESTAMP(3) WHERE id = ?',
    [id],
  );
  await db.execute(
    `UPDATE users SET locked_until = UTC_TIMESTAMP(3) + INTERVAL ? MINUTE, failed_login_count = 0
      WHERE id = ? AND failed_login_count >= ?`,
    [lockMinutes, id, maxFailures],
  );
}
