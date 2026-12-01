// Ảnh đính kèm: lưu file với tên ngẫu nhiên, gắn vào cấu hình tin, chụp snapshot cho job, dọn file mồ côi.

import { mkdir, writeFile, readFile, unlink, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { inspectImage } from '../utils/image.js';
import { invalid, notFound } from '../utils/AppError.js';

export const MAX_ATTACHMENTS = 5;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
const STORED_NAME = /^[0-9a-f-]{36}\.(jpg|png|webp)$/;

export function attachmentsDir(cfg) {
  return path.resolve(cfg.ATTACHMENTS_DIR);
}

function publicInfo(row) {
  return {
    id: Number(row.id),
    originalName: row.original_name,
    mime: row.mime,
    size: Number(row.size_bytes),
    width: Number(row.width),
    height: Number(row.height),
    url: `/api/attachments/${row.id}/file`,
  };
}

/**
 * Lưu 1 file vừa tải lên (chưa gắn vào cấu hình nào).
 * @param {{ buffer: Buffer, originalname: string }} file
 */
export async function storeUpload(db, cfg, file, userId) {
  const info = inspectImage(file.buffer);
  if (!info) throw invalid(`"${file.originalname}" không phải ảnh JPG/PNG/WebP hợp lệ`);
  if (file.buffer.length > MAX_FILE_BYTES) throw invalid(`"${file.originalname}" lớn hơn 10 MB`);
  const dir = attachmentsDir(cfg);
  await mkdir(dir, { recursive: true });
  const storedName = `${randomUUID()}.${info.ext}`;
  await writeFile(path.join(dir, storedName), file.buffer, { mode: 0o640, flag: 'wx' });
  const sha256 = createHash('sha256').update(file.buffer).digest('hex');
  const originalName = String(file.originalname ?? 'anh').replace(/[\u0000-\u001f\\/]/g, '_').slice(0, 255) || 'anh';
  const [res] = await db.execute(
    `INSERT INTO message_attachments (stored_name, original_name, mime, size_bytes, width, height, sha256, uploaded_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [storedName, originalName, info.mime, file.buffer.length, info.width, info.height, sha256, userId],
  );
  return publicInfo({
    id: res.insertId, original_name: originalName, mime: info.mime, size_bytes: file.buffer.length, width: info.width, height: info.height,
  });
}

export async function listForAutoMessage(db, autoMessageId) {
  const [rows] = await db.execute(
    'SELECT * FROM message_attachments WHERE auto_message_id = ? ORDER BY position ASC, id ASC',
    [autoMessageId],
  );
  return rows.map(publicInfo);
}

/** Dữ liệu ảnh để ghi vào job (đúng thứ tự). */
export async function snapshotForAutoMessage(db, autoMessageId) {
  const [rows] = await db.execute(
    `SELECT stored_name, original_name, mime, size_bytes, width, height
       FROM message_attachments WHERE auto_message_id = ? ORDER BY position ASC, id ASC`,
    [autoMessageId],
  );
  return rows.map((r) => ({
    storedName: r.stored_name, originalName: r.original_name, mime: r.mime,
    size: Number(r.size_bytes), width: Number(r.width), height: Number(r.height),
  }));
}

/**
 * Gắn danh sách ảnh (theo thứ tự) vào cấu hình tin. Ảnh cũ không còn trong danh sách sẽ bị gỡ (dọn sau).
 * Chỉ nhận ảnh đang thuộc cấu hình này, hoặc ảnh vừa tải lên bởi chính người dùng.
 */
export async function bindAttachments(conn, autoMessageId, ids, userId) {
  const unique = [...new Set(ids.map(Number))];
  if (unique.length > MAX_ATTACHMENTS) throw invalid(`Tối đa ${MAX_ATTACHMENTS} ảnh mỗi tin`);
  if (unique.length) {
    const [rows] = await conn.query(
      `SELECT id, auto_message_id, uploaded_by FROM message_attachments WHERE id IN (${unique.map(() => '?').join(',')}) FOR UPDATE`,
      unique,
    );
    const byId = new Map(rows.map((r) => [Number(r.id), r]));
    for (const id of unique) {
      const r = byId.get(id);
      const allowed = r && (Number(r.auto_message_id) === Number(autoMessageId)
        || (r.auto_message_id == null && Number(r.uploaded_by) === Number(userId)));
      if (!allowed) throw invalid('Ảnh đính kèm không hợp lệ hoặc đã hết hạn. Tải lại ảnh.');
    }
  }
  await conn.execute(
    `UPDATE message_attachments SET auto_message_id = NULL
      WHERE auto_message_id = ? ${unique.length ? `AND id NOT IN (${unique.map(() => '?').join(',')})` : ''}`,
    [autoMessageId, ...unique],
  );
  for (const [position, id] of unique.entries()) {
    await conn.execute('UPDATE message_attachments SET auto_message_id = ?, position = ? WHERE id = ?', [autoMessageId, position, id]);
  }
  return unique.length;
}

/** File để trả về trình duyệt (đã đăng nhập). */
export async function getAttachmentFile(db, cfg, id) {
  const [rows] = await db.execute('SELECT stored_name, mime FROM message_attachments WHERE id = ?', [id]);
  if (!rows.length || !STORED_NAME.test(rows[0].stored_name)) throw notFound('Ảnh');
  return { filePath: path.join(attachmentsDir(cfg), rows[0].stored_name), mime: rows[0].mime };
}

/** Ảnh thứ `index` của một lần gửi (theo snapshot) — dùng cho trang Lịch sử. */
export async function getJobAttachmentFile(db, cfg, jobId, index) {
  const [rows] = await db.execute('SELECT attachments_snapshot AS s FROM message_jobs WHERE id = ?', [jobId]);
  const a = rows[0]?.s?.[index];
  if (!a || !STORED_NAME.test(a.storedName)) throw notFound('Ảnh');
  return { filePath: path.join(attachmentsDir(cfg), a.storedName), mime: a.mime };
}

/** Đọc file ảnh của job để gửi. Thiếu file → ném lỗi (tin chắc chắn chưa được gửi). */
export async function loadForSending(cfg, snapshot) {
  const dir = attachmentsDir(cfg);
  const out = [];
  for (const a of snapshot ?? []) {
    if (!STORED_NAME.test(a.storedName)) throw new Error('Tên file ảnh không hợp lệ');
    const data = await readFile(path.join(dir, a.storedName));
    out.push({ data, filename: a.storedName, size: data.length, width: a.width, height: a.height });
  }
  return out;
}

/**
 * Dọn: ảnh tải lên nhưng không gắn quá 1 ngày; file trên đĩa không còn dòng DB nào
 * và không nằm trong lịch sử gửi (lịch sử tự xóa theo history_retention_days).
 */
export async function cleanupOrphans(db, cfg) {
  const [del] = await db.execute(
    'DELETE FROM message_attachments WHERE auto_message_id IS NULL AND created_at < UTC_TIMESTAMP(3) - INTERVAL 1 DAY',
  );
  const dir = attachmentsDir(cfg);
  let files = [];
  try { files = (await readdir(dir)).filter((f) => STORED_NAME.test(f)); } catch { return { rows: del.affectedRows, files: 0 }; }
  const [rows] = await db.query('SELECT stored_name FROM message_attachments');
  const [active] = await db.query(
    'SELECT attachments_snapshot AS s FROM message_jobs WHERE attachments_snapshot IS NOT NULL',
  );
  const keep = new Set(rows.map((r) => r.stored_name));
  for (const j of active) for (const a of j.s ?? []) keep.add(a.storedName);
  let removed = 0;
  for (const f of files) {
    if (keep.has(f)) continue;
    try {
      const st = await stat(path.join(dir, f));
      if (Date.now() - st.mtimeMs < 3600_000) continue; // vừa tải lên, có thể chưa kịp ghi DB
      await unlink(path.join(dir, f));
      removed += 1;
    } catch { /* bỏ qua */ }
  }
  return { rows: del.affectedRows, files: removed };
}
