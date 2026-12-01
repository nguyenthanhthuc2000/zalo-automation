// Bảng settings: key → JSON.

export const DEFAULT_SETTINGS = Object.freeze({
  emergency_stop: false,
  real_delivery_enabled: false,
  send_window: { enabled: false, start: '07:00', end: '21:00' },
  min_interval_minutes: 30,
  min_gap_seconds: 20,
  daily_cap: 200,
  late_grace_minutes: 5,
  failure_pause_threshold: 3,
  history_retention_days: 180,
});

/** @returns {Promise<typeof DEFAULT_SETTINGS>} */
export async function getAllSettings(db) {
  const [rows] = await db.execute('SELECT `key`, value FROM settings');
  const out = { ...DEFAULT_SETTINGS };
  for (const r of rows) {
    if (Object.hasOwn(DEFAULT_SETTINGS, r.key)) out[r.key] = r.value;
  }
  return out;
}

export async function getSetting(db, key) {
  const [rows] = await db.execute('SELECT value FROM settings WHERE `key` = ?', [key]);
  return rows.length ? rows[0].value : DEFAULT_SETTINGS[key];
}

export async function setSetting(db, key, value, userId = null) {
  if (!Object.hasOwn(DEFAULT_SETTINGS, key)) throw new Error(`Setting không hợp lệ: ${key}`);
  await db.execute(
    `INSERT INTO settings (\`key\`, value, updated_by, updated_at) VALUES (?, CAST(? AS JSON), ?, UTC_TIMESTAMP(3))
     ON DUPLICATE KEY UPDATE value = VALUES(value), updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)`,
    [key, JSON.stringify(value), userId],
  );
}
