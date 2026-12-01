import { redact } from '../utils/redact.js';

export async function insertAudit(db, { userId = null, action, entityType = null, entityId = null, details = null, ip = null }) {
  await db.execute(
    `INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details, ip)
     VALUES (?, ?, ?, ?, CAST(? AS JSON), ?)`,
    [userId, action, entityType, entityId == null ? null : String(entityId), details == null ? null : JSON.stringify(redact(details)), ip],
  );
}

export async function listAudit(db, { action, from, to, page = 1, pageSize = 50 }) {
  const where = [];
  const params = [];
  if (action) { where.push('a.action LIKE ?'); params.push(`${action}%`); }
  if (from) { where.push('a.created_at >= ?'); params.push(from); }
  if (to) { where.push('a.created_at < ?'); params.push(to); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const offset = (page - 1) * pageSize;
  const [rows] = await db.query(
    `SELECT a.id, a.action, a.entity_type, a.entity_id, a.details, a.ip, a.created_at, u.username
       FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
       ${whereSql} ORDER BY a.id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, offset],
  );
  const [[{ total }]] = await db.query(`SELECT COUNT(*) AS total FROM audit_logs a ${whereSql}`, params);
  return { items: rows, total: Number(total), page, pageSize };
}
