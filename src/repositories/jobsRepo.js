// message_jobs — hàng đợi gửi thử + lịch sử gửi.

const LIST_COLS = `j.id, j.kind, j.status, j.adapter, j.scheduled_for, j.started_at, j.finished_at, j.content_snapshot,
  j.error_code, j.error_message, j.zalo_msg_id, j.review_outcome, j.reviewed_at, j.group_id, g.name AS group_name,
  COALESCE(JSON_LENGTH(j.attachments_snapshot), 0) AS attachment_count, j.attachments_snapshot,
  j.recall_status, j.recalled_at, j.recall_error`;

export async function listJobs(db, { groupId, status, from, to, page = 1, pageSize = 50 }) {
  const where = [];
  const params = [];
  if (groupId) { where.push('j.group_id = ?'); params.push(groupId); }
  if (status) { where.push('j.status = ?'); params.push(status); }
  if (from) { where.push('j.created_at >= ?'); params.push(from); }
  if (to) { where.push('j.created_at < ?'); params.push(to); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows] = await db.query(
    `SELECT ${LIST_COLS} FROM message_jobs j JOIN zalo_groups g ON g.id = j.group_id
     ${whereSql} ORDER BY j.id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize],
  );
  const [[{ total }]] = await db.query(`SELECT COUNT(*) AS total FROM message_jobs j ${whereSql}`, params);
  return { items: rows, total: Number(total), page, pageSize };
}

export async function findJob(db, id, { forUpdate = false } = {}) {
  const [rows] = await db.execute(`SELECT * FROM message_jobs WHERE id = ? ${forUpdate ? 'FOR UPDATE' : ''}`, [id]);
  return rows[0] ?? null;
}

export async function insertManualJob(db, { autoMessageId, groupId, content, attachments = [], userId }) {
  const [res] = await db.execute(
    `INSERT INTO message_jobs (auto_message_id, group_id, kind, scheduled_for, content_snapshot, attachments_snapshot, status, requested_by)
     VALUES (?, ?, 'manual', UTC_TIMESTAMP(3), ?, CAST(? AS JSON), 'pending', ?)`,
    [autoMessageId, groupId, content, attachments.length ? JSON.stringify(attachments) : null, userId],
  );
  return res.insertId;
}

export async function lastManualJobAt(db, groupId) {
  const [rows] = await db.execute(
    `SELECT MAX(created_at) AS t FROM message_jobs WHERE group_id = ? AND kind = 'manual'`,
    [groupId],
  );
  return rows[0]?.t ?? null;
}

/** Số lần gửi đã tính vào trần ngày (đã/đang/không chắc chắn gửi). */
export async function countSentBetween(db, start, end) {
  const [[row]] = await db.execute(
    `SELECT COUNT(*) AS n FROM message_jobs
      WHERE status IN ('sending','sent','uncertain') AND started_at >= ? AND started_at < ?`,
    [start, end],
  );
  return Number(row.n);
}

export async function lastAttemptAt(db) {
  const [[row]] = await db.query('SELECT MAX(started_at) AS t FROM message_jobs');
  return row.t ?? null;
}

export async function reviewJob(db, id, { outcome, userId }) {
  const [res] = await db.execute(
    `UPDATE message_jobs SET review_outcome = ?, reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(3)
      WHERE id = ? AND status = 'uncertain'`,
    [outcome, userId, id],
  );
  return res.affectedRows === 1;
}

export async function recentJobs(db, limit = 10) {
  const [rows] = await db.query(
    `SELECT ${LIST_COLS} FROM message_jobs j JOIN zalo_groups g ON g.id = j.group_id ORDER BY j.id DESC LIMIT ?`,
    [limit],
  );
  return rows;
}

export async function jobsUpdatedSince(db, since, limit = 50) {
  const [rows] = await db.query(
    `SELECT j.id, j.group_id, j.status, j.finished_at, j.kind, g.name AS group_name
       FROM message_jobs j JOIN zalo_groups g ON g.id = j.group_id
      WHERE j.created_at > ? OR j.finished_at > ?
      ORDER BY j.id ASC LIMIT ?`,
    [since, since, limit],
  );
  return rows;
}

export async function countUncertainUnreviewed(db) {
  const [[row]] = await db.query(
    "SELECT COUNT(*) AS n FROM message_jobs WHERE status = 'uncertain' AND review_outcome IS NULL",
  );
  return Number(row.n);
}
