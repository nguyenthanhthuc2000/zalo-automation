// zalo_groups + group_auto_messages (mỗi nhóm tối đa 1 cấu hình tin).

const GAM_COLS = `gam.id AS gam_id, gam.content, gam.interval_minutes, gam.start_at, gam.next_run_at,
  gam.is_enabled, gam.recall_previous, gam.paused_reason, gam.consecutive_failures, gam.last_sent_at, gam.version,
  (SELECT COUNT(*) FROM message_attachments ma WHERE ma.auto_message_id = gam.id) AS attachment_count,
  (SELECT ma.id FROM message_attachments ma WHERE ma.auto_message_id = gam.id ORDER BY ma.position, ma.id LIMIT 1) AS first_attachment_id`;

export async function listGroups(db, { q = '', approved = null } = {}) {
  const where = [];
  const params = [];
  if (q) { where.push('g.name LIKE ?'); params.push(`%${q}%`); }
  if (approved === true) where.push('g.is_approved = 1');
  if (approved === false) where.push('g.is_approved = 0');
  const [rows] = await db.query(
    `SELECT g.id, g.zalo_group_id, g.name, g.total_members, g.is_approved, g.is_present, g.last_synced_at, ${GAM_COLS}
       FROM zalo_groups g LEFT JOIN group_auto_messages gam ON gam.group_id = g.id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY g.is_present DESC, g.is_approved DESC, g.name ASC`,
    params,
  );
  return rows;
}

export async function findGroup(db, id, { forUpdate = false } = {}) {
  const [rows] = await db.execute(
    `SELECT g.*, ${GAM_COLS} FROM zalo_groups g LEFT JOIN group_auto_messages gam ON gam.group_id = g.id
      WHERE g.id = ? ${forUpdate ? 'FOR UPDATE' : ''}`,
    [id],
  );
  return rows[0] ?? null;
}

export async function setApproved(db, id, approved, userId) {
  await db.execute(
    `UPDATE zalo_groups SET is_approved = ?, approved_by = ?, approved_at = ?, updated_at = UTC_TIMESTAMP(3) WHERE id = ?`,
    [approved ? 1 : 0, approved ? userId : null, approved ? new Date() : null, id],
  );
}

/**
 * Đồng bộ danh sách nhóm từ Zalo.
 * @param {{ zaloGroupId: string, name: string, totalMembers: number|null }[]} groups
 * @returns {Promise<{ added: number, updated: number, missing: number }>}
 */
export async function syncGroups(db, groups) {
  let added = 0;
  let updated = 0;
  for (const g of groups) {
    const [res] = await db.execute(
      `INSERT INTO zalo_groups (zalo_group_id, name, total_members, is_present, last_synced_at)
       VALUES (?, ?, ?, 1, UTC_TIMESTAMP(3))
       ON DUPLICATE KEY UPDATE name = VALUES(name), total_members = VALUES(total_members), is_present = 1,
         last_synced_at = VALUES(last_synced_at), updated_at = UTC_TIMESTAMP(3)`,
      [g.zaloGroupId, String(g.name ?? '').slice(0, 255) || '(không tên)', g.totalMembers ?? null],
    );
    if (res.affectedRows === 1) added += 1; else updated += 1;
  }

  // Nhóm không còn trong danh sách → đánh dấu & tạm dừng tin
  const ids = groups.map((g) => g.zaloGroupId);
  const notIn = ids.length ? `AND zalo_group_id NOT IN (${ids.map(() => '?').join(',')})` : '';
  const [missingRows] = await db.query(`SELECT id FROM zalo_groups WHERE is_present = 1 ${notIn}`, ids);
  if (missingRows.length) {
    const mIds = missingRows.map((r) => r.id);
    const ph = mIds.map(() => '?').join(',');
    await db.query(`UPDATE zalo_groups SET is_present = 0, updated_at = UTC_TIMESTAMP(3) WHERE id IN (${ph})`, mIds);
    await db.query(
      `UPDATE group_auto_messages SET is_enabled = 0, next_run_at = NULL, paused_reason = 'group_left',
              version = version + 1, updated_at = UTC_TIMESTAMP(3)
        WHERE group_id IN (${ph}) AND is_enabled = 1`,
      mIds,
    );
  }
  return { added, updated, missing: missingRows.length };
}

// ---------- group_auto_messages ----------

export async function findAutoMessageByGroup(db, groupId, { forUpdate = false } = {}) {
  const [rows] = await db.execute(
    `SELECT * FROM group_auto_messages WHERE group_id = ? ${forUpdate ? 'FOR UPDATE' : ''}`,
    [groupId],
  );
  return rows[0] ?? null;
}

export async function insertAutoMessage(db, v) {
  const [res] = await db.execute(
    `INSERT INTO group_auto_messages
       (group_id, content, interval_minutes, start_at, next_run_at, is_enabled, recall_previous, paused_reason, created_by, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [v.groupId, v.content, v.intervalMinutes, v.startAt, v.nextRunAt, v.enabled ? 1 : 0, v.recallPrevious ? 1 : 0, v.pausedReason, v.userId, v.userId],
  );
  return res.insertId;
}

export async function updateAutoMessage(db, id, v) {
  await db.execute(
    `UPDATE group_auto_messages
        SET content = ?, interval_minutes = ?, start_at = ?, next_run_at = ?, is_enabled = ?, recall_previous = ?, paused_reason = ?,
            consecutive_failures = ?, updated_by = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3)
      WHERE id = ?`,
    [v.content, v.intervalMinutes, v.startAt, v.nextRunAt, v.enabled ? 1 : 0, v.recallPrevious ? 1 : 0, v.pausedReason,
      v.consecutiveFailures, v.userId, id],
  );
}

export async function setAutoMessageState(db, id, { enabled, nextRunAt, pausedReason, resetFailures = false, userId = null }) {
  await db.execute(
    `UPDATE group_auto_messages
        SET is_enabled = ?, next_run_at = ?, paused_reason = ?,
            consecutive_failures = IF(?, 0, consecutive_failures),
            updated_by = COALESCE(?, updated_by), version = version + 1, updated_at = UTC_TIMESTAMP(3)
      WHERE id = ?`,
    [enabled ? 1 : 0, nextRunAt, pausedReason, resetFailures ? 1 : 0, userId, id],
  );
}

export async function deleteAutoMessage(db, id) {
  await db.execute('DELETE FROM group_auto_messages WHERE id = ?', [id]);
}

export async function pauseAutoMessageOfGroup(db, groupId, reason) {
  await db.execute(
    `UPDATE group_auto_messages SET is_enabled = 0, next_run_at = NULL, paused_reason = ?,
            version = version + 1, updated_at = UTC_TIMESTAMP(3)
      WHERE group_id = ? AND is_enabled = 1`,
    [reason, groupId],
  );
}

export async function listEnabledAutoMessages(db, { forUpdate = false } = {}) {
  const [rows] = await db.query(
    `SELECT id, start_at, interval_minutes, next_run_at FROM group_auto_messages WHERE is_enabled = 1
     ${forUpdate ? 'FOR UPDATE' : ''}`,
  );
  return rows;
}

export async function setNextRunAt(db, id, nextRunAt) {
  await db.execute('UPDATE group_auto_messages SET next_run_at = ? WHERE id = ?', [nextRunAt, id]);
}

export async function listUpcoming(db, limit = 5) {
  const [rows] = await db.query(
    `SELECT gam.id, gam.next_run_at, gam.interval_minutes, gam.content, g.id AS group_id, g.name,
            (SELECT GROUP_CONCAT(ma.id ORDER BY ma.position, ma.id) FROM message_attachments ma WHERE ma.auto_message_id = gam.id) AS attachment_ids
       FROM group_auto_messages gam JOIN zalo_groups g ON g.id = gam.group_id
      WHERE gam.is_enabled = 1 AND gam.next_run_at IS NOT NULL AND g.is_approved = 1 AND g.is_present = 1
      ORDER BY gam.next_run_at ASC LIMIT ?`,
    [limit],
  );
  return rows;
}

export async function countGroups(db) {
  const [[row]] = await db.query(
    `SELECT COUNT(*) AS total, SUM(g.is_approved = 1 AND g.is_present = 1) AS approved,
            SUM(gam.is_enabled = 1) AS active
       FROM zalo_groups g LEFT JOIN group_auto_messages gam ON gam.group_id = g.id`,
  );
  return { total: Number(row.total), approved: Number(row.approved ?? 0), active: Number(row.active ?? 0) };
}
