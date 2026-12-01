// Bảng zalo_account (đúng 1 dòng, id = 1).

const PUBLIC_COLS = 'status, zalo_uid, display_name, connected_at, last_checked_at, last_error, updated_at';

/** Thông tin an toàn để hiển thị — KHÔNG gồm credential. */
export async function getAccountPublic(db) {
  const [rows] = await db.execute(`SELECT ${PUBLIC_COLS} FROM zalo_account WHERE id = 1`);
  return rows[0] ?? { status: 'disconnected' };
}

/** Chỉ worker / service kết nối được gọi. */
export async function getAccountWithCredentials(db) {
  const [rows] = await db.execute(
    `SELECT ${PUBLIC_COLS}, credentials_ciphertext, credentials_iv, credentials_tag, key_version
       FROM zalo_account WHERE id = 1`,
  );
  return rows[0] ?? null;
}

export async function saveCredentials(db, { ciphertext, iv, tag, keyVersion, uid, displayName }) {
  await db.execute(
    `UPDATE zalo_account
        SET status = 'connected', credentials_ciphertext = ?, credentials_iv = ?, credentials_tag = ?,
            key_version = ?, zalo_uid = ?, display_name = ?, connected_at = UTC_TIMESTAMP(3),
            last_checked_at = UTC_TIMESTAMP(3), last_error = NULL, updated_at = UTC_TIMESTAMP(3)
      WHERE id = 1`,
    [ciphertext, iv, tag, keyVersion, uid, displayName],
  );
}

export async function setAccountStatus(db, status, { lastError = null, checked = false } = {}) {
  await db.execute(
    `UPDATE zalo_account
        SET status = ?, last_error = ?, updated_at = UTC_TIMESTAMP(3)
            ${checked ? ', last_checked_at = UTC_TIMESTAMP(3)' : ''}
      WHERE id = 1`,
    [status, lastError],
  );
}

export async function touchChecked(db) {
  await db.execute('UPDATE zalo_account SET last_checked_at = UTC_TIMESTAMP(3) WHERE id = 1');
}

export async function clearCredentials(db) {
  await db.execute(
    `UPDATE zalo_account
        SET status = 'disconnected', credentials_ciphertext = NULL, credentials_iv = NULL, credentials_tag = NULL,
            key_version = NULL, last_error = NULL, updated_at = UTC_TIMESTAMP(3)
      WHERE id = 1`,
  );
}
