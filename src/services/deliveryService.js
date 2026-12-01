// Lõi gửi tin của WORKER: claim → send → finalize. Xem docs/ARCHITECTURE.md §4.2 và docs/DATABASE.md §4.
// Không gửi trùng: next_run_at được đẩy lên và job được ghi TRƯỚC khi gọi mạng; unique (group, kind, scheduled_for).

import { withTransaction } from '../db/pool.js';
import { computeNextRun, isWithinWindow } from '../scheduling/nextRun.js';
import { setAutoMessageState } from '../repositories/groupsRepo.js';
import { countSentBetween, lastAttemptAt } from '../repositories/jobsRepo.js';
import { getAccountPublic, setAccountStatus } from '../repositories/zaloAccountRepo.js';
import { getSetting } from '../repositories/settingsRepo.js';
import { insertAudit } from '../repositories/auditRepo.js';
import { AuthExpiredError, DeliveryRejectedError, DeliveryUncertainError, NotConnectedError } from '../adapters/errors.js';
import { vnDayRange } from '../utils/time.js';
import { safeErrorMessage } from '../utils/redact.js';
import { snapshotForAutoMessage, loadForSending } from './attachmentService.js';

const MANUAL_JOB_MAX_AGE_MINUTES = 10;

/** Khi worker khởi động: job đang 'sending' → 'uncertain' (không retry). */
export async function recoverInterruptedJobs(db) {
  const [res] = await db.execute(
    `UPDATE message_jobs SET status = 'uncertain', error_code = 'WORKER_RESTART',
            error_message = 'Worker dừng khi đang gửi — cần kiểm tra trên Zalo', finished_at = UTC_TIMESTAMP(3)
      WHERE status = 'sending'`,
  );
  return res.affectedRows;
}

/**
 * Kiểm tra điều kiện được gửi. Trả lý do chặn (tiếng Việt) hoặc null.
 * @param {{ sessionReady: boolean }} runtime
 */
export async function checkBlocked(db, settings, runtime, now = new Date()) {
  if (settings.emergency_stop === true) return 'Đang dừng khẩn cấp';
  const account = await getAccountPublic(db);
  if (account.status === 'expired') return 'Phiên Zalo hết hạn — cần quét QR lại';
  if (account.status !== 'connected') return 'Chưa kết nối Zalo';
  if (!runtime.sessionReady) return 'Worker chưa khôi phục được phiên Zalo';
  const { start, end } = vnDayRange(now);
  const sent = await countSentBetween(db, start, end);
  if (sent >= settings.daily_cap) return `Đã đạt trần ${settings.daily_cap} tin hôm nay`;
  return null;
}

/** Số ms còn phải chờ để giữ khoảng cách tối thiểu giữa 2 lần gửi. */
export async function gapRemainingMs(db, settings, now = new Date()) {
  const last = await lastAttemptAt(db);
  if (!last) return 0;
  return Math.max(0, new Date(last).getTime() + settings.min_gap_seconds * 1000 - now.getTime());
}

/**
 * Lấy 1 job gửi thử (manual) đang chờ.
 * @returns {Promise<null | { type: 'job', job: object } | { type: 'rejected' }>}
 */
export async function claimManualJob(db, { adapterKind, now = new Date() }) {
  return withTransaction(async (conn) => {
    await conn.execute(
      `UPDATE message_jobs SET status = 'cancelled', error_code = 'EXPIRED',
              error_message = 'Gửi thử quá hạn chờ', finished_at = ?
        WHERE kind = 'manual' AND status = 'pending' AND created_at < ? - INTERVAL ? MINUTE`,
      [now, now, MANUAL_JOB_MAX_AGE_MINUTES],
    );
    const [rows] = await conn.query(
      `SELECT j.id, j.auto_message_id, j.group_id, j.kind, j.scheduled_for, j.content_snapshot, j.attachments_snapshot,
              g.zalo_group_id, g.is_approved, g.is_present, COALESCE(gam.recall_previous, 0) AS recall_previous
         FROM message_jobs j JOIN zalo_groups g ON g.id = j.group_id
         LEFT JOIN group_auto_messages gam ON gam.id = j.auto_message_id
        WHERE j.kind = 'manual' AND j.status = 'pending'
        ORDER BY j.id ASC LIMIT 1
        FOR UPDATE OF j SKIP LOCKED`,
    );
    if (!rows.length) return null;
    const job = rows[0];
    if (!job.is_approved || !job.is_present) {
      await conn.execute(
        `UPDATE message_jobs SET status = 'failed', error_code = 'GROUP_NOT_ALLOWED',
                error_message = 'Nhóm chưa duyệt hoặc không còn hiện diện', finished_at = ? WHERE id = ?`,
        [now, job.id],
      );
      return { type: 'rejected' };
    }
    await conn.execute(
      "UPDATE message_jobs SET status = 'sending', started_at = ?, adapter = ? WHERE id = ?",
      [now, adapterKind, job.id],
    );
    return { type: 'job', job: { ...job, adapter: adapterKind } };
  });
}

/**
 * Lấy 1 cấu hình đến hạn, tạo job 'sending' và đẩy next_run_at — trong 1 transaction ngắn.
 * @returns {Promise<null | { type: 'job', job: object } | { type: 'skipped', reason: string, autoMessageId: number }>}
 */
export async function claimScheduledJob(db, settings, { adapterKind, now = new Date() }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.query(
      `SELECT gam.id, gam.group_id, gam.content, gam.interval_minutes, gam.start_at, gam.next_run_at, gam.recall_previous,
              g.zalo_group_id
         FROM group_auto_messages gam
         JOIN zalo_groups g ON g.id = gam.group_id
        WHERE gam.is_enabled = 1 AND g.is_approved = 1 AND g.is_present = 1
          AND gam.next_run_at IS NOT NULL AND gam.next_run_at <= ?
        ORDER BY gam.next_run_at ASC
        LIMIT 1
        FOR UPDATE OF gam SKIP LOCKED`,
      [now],
    );
    if (!rows.length) return null;
    const row = rows[0];
    const slot = new Date(row.next_run_at);
    const next = computeNextRun({
      startAt: new Date(row.start_at), intervalMinutes: row.interval_minutes, after: slot, now, window: settings.send_window,
    });

    const advance = async () => {
      if (next) {
        await conn.execute('UPDATE group_auto_messages SET next_run_at = ? WHERE id = ?', [next, row.id]);
      } else {
        await setAutoMessageState(conn, row.id, { enabled: false, nextRunAt: null, pausedReason: 'manual' });
      }
    };

    const lateMs = now.getTime() - slot.getTime();
    let skipReason = null;
    if (lateMs > settings.late_grace_minutes * 60_000) skipReason = 'late';
    else if (!isWithinWindow(slot, settings.send_window)) skipReason = 'outside_window';
    if (skipReason) {
      await advance();
      return { type: 'skipped', reason: skipReason, autoMessageId: row.id, slot, next };
    }

    const attachments = await snapshotForAutoMessage(conn, row.id);
    let jobId;
    try {
      const [res] = await conn.execute(
        `INSERT INTO message_jobs (auto_message_id, group_id, kind, scheduled_for, content_snapshot, attachments_snapshot, status, adapter, started_at)
         VALUES (?, ?, 'scheduled', ?, ?, CAST(? AS JSON), 'sending', ?, ?)`,
        [row.id, row.group_id, slot, row.content, attachments.length ? JSON.stringify(attachments) : null, adapterKind, now],
      );
      jobId = res.insertId;
    } catch (e) {
      if (e?.code !== 'ER_DUP_ENTRY') throw e;
      await advance();
      return { type: 'skipped', reason: 'duplicate', autoMessageId: row.id, slot, next };
    }
    await advance();
    return {
      type: 'job',
      job: {
        id: jobId, auto_message_id: row.id, group_id: row.group_id, kind: 'scheduled', scheduled_for: slot,
        content_snapshot: row.content, attachments_snapshot: attachments.length ? attachments : null,
        zalo_group_id: row.zalo_group_id, adapter: adapterKind, recall_previous: row.recall_previous,
      },
    };
  });
}

/**
 * Gửi job đã claim và ghi kết quả. Không bao giờ retry.
 * @param {object} deps
 * @param {import('mysql2/promise').Pool} deps.db
 * @param {import('../adapters/index.js').MessagingAdapter} deps.sender
 * @param {{ sessionReady: boolean }} deps.runtime
 * @param {object} deps.settings
 * @param {object} [deps.log]
 * @param {object} [deps.cfg]  cần khi job có ảnh (ATTACHMENTS_DIR)
 * @returns {Promise<'sent'|'failed'|'uncertain'|'cancelled'>}
 */
export async function executeJob({ db, sender, runtime, settings, log, cfg }, job) {
  // Kiểm tra dừng khẩn cấp NGAY trước khi gửi (đọc thẳng DB)
  if ((await getSetting(db, 'emergency_stop')) === true) {
    await finishJob(db, job.id, { status: 'cancelled', code: 'EMERGENCY_STOP', message: 'Dừng khẩn cấp trước khi gửi' });
    return 'cancelled';
  }

  // Đọc ảnh trước khi gọi mạng: thiếu file → chắc chắn chưa gửi
  let attachments = [];
  const snapshot = typeof job.attachments_snapshot === 'string' ? JSON.parse(job.attachments_snapshot) : job.attachments_snapshot;
  if (Array.isArray(snapshot) && snapshot.length) {
    try {
      attachments = await loadForSending(cfg, snapshot);
    } catch (e) {
      await finishJob(db, job.id, { status: 'failed', code: 'ATTACHMENT_MISSING', message: `Không đọc được ảnh đính kèm: ${safeErrorMessage(e, 200)}` });
      return 'failed';
    }
  }

  try {
    const result = await sender.sendGroupText(job.zalo_group_id, job.content_snapshot, attachments);
    const { messageId } = result;
    let refs = result.refs ?? [{ msgId: messageId }];
    // Cần cliMsgId để thu hồi sau này → tra ngay khi tin còn mới (best-effort)
    if (job.recall_previous && typeof sender.resolveRefs === 'function') {
      refs = await sender.resolveRefs(job.zalo_group_id, refs).catch(() => refs);
    }
    await finishJob(db, job.id, { status: 'sent', messageId, refs });
    if (job.kind === 'scheduled') {
      await db.execute(
        `UPDATE group_auto_messages SET consecutive_failures = 0, last_sent_at = UTC_TIMESTAMP(3) WHERE id = ?`,
        [job.auto_message_id],
      );
    }
    log?.info('Đã gửi', { jobId: job.id, groupId: job.group_id, adapter: job.adapter });
    if (job.recall_previous) await recallPrevious({ db, sender, log }, job);
    return 'sent';
  } catch (err) {
    const message = safeErrorMessage(err, 500);
    if (err instanceof AuthExpiredError) {
      runtime.sessionReady = false;
      await finishJob(db, job.id, { status: 'failed', code: 'AUTH_EXPIRED', message });
      await setAccountStatus(db, 'expired', { lastError: message });
      await insertAudit(db, { action: 'zalo.expired', details: { jobId: job.id, message } });
      log?.warn('Phiên Zalo hết hạn — dừng gửi', { jobId: job.id });
      return 'failed';
    }
    if (err instanceof NotConnectedError) {
      runtime.sessionReady = false;
      await finishJob(db, job.id, { status: 'failed', code: 'NOT_CONNECTED', message });
      return 'failed';
    }
    if (err instanceof DeliveryRejectedError) {
      await finishJob(db, job.id, { status: 'failed', code: String(err.code ?? 'REJECTED').slice(0, 64), message });
      if (job.kind === 'scheduled') await registerFailure(db, job, settings, log);
      log?.warn('Zalo từ chối gửi', { jobId: job.id, message });
      return 'failed';
    }
    // DeliveryUncertainError hoặc lỗi không xác định → không chắc chắn, KHÔNG retry
    const code = err instanceof DeliveryUncertainError ? String(err.code ?? 'UNCERTAIN') : 'UNKNOWN';
    await finishJob(db, job.id, { status: 'uncertain', code: code.slice(0, 64), message });
    log?.warn('Gửi không chắc chắn — cần kiểm tra thủ công', { jobId: job.id, message });
    return 'uncertain';
  }
}

async function finishJob(db, id, { status, messageId = null, refs = null, code = null, message = null }) {
  await db.execute(
    `UPDATE message_jobs SET status = ?, zalo_msg_id = ?, zalo_msg_refs = CAST(? AS JSON), error_code = ?, error_message = ?,
            finished_at = UTC_TIMESTAMP(3)
      WHERE id = ?`,
    [status, messageId, refs ? JSON.stringify(refs) : null, code, message, id],
  );
}

/**
 * Thu hồi tin gần nhất app đã gửi vào cùng nhóm (cùng adapter), sau khi tin mới gửi thành công.
 * Lỗi thu hồi KHÔNG ảnh hưởng trạng thái của tin mới.
 */
export async function recallPrevious({ db, sender, log }, job) {
  let prev;
  try {
    const [rows] = await db.execute(
      `SELECT id, zalo_msg_id, zalo_msg_refs, recall_status FROM message_jobs
        WHERE group_id = ? AND id <> ? AND status = 'sent' AND adapter = ?
        ORDER BY finished_at DESC, id DESC LIMIT 1`,
      [job.group_id, job.id, job.adapter],
    );
    prev = rows[0];
    // Tin liền trước đã thu hồi xong → không làm gì. Nếu lần trước thu hồi lỗi/một phần → thử lại.
    if (!prev || prev.recall_status === 'recalled') return null;
    const refs = Array.isArray(prev.zalo_msg_refs) && prev.zalo_msg_refs.length
      ? prev.zalo_msg_refs
      : (prev.zalo_msg_id ? [{ msgId: String(prev.zalo_msg_id) }] : []);
    let status = 'failed';
    let error = null;
    if (!refs.length || typeof sender.recallGroupMessages !== 'function') {
      error = 'Không có mã tin để thu hồi';
    } else {
      const r = await sender.recallGroupMessages(job.zalo_group_id, refs);
      status = r.recalled === r.total ? 'recalled' : (r.recalled > 0 ? 'partial' : 'failed');
      error = r.error;
    }
    await db.execute(
      'UPDATE message_jobs SET recall_status = ?, recalled_at = UTC_TIMESTAMP(3), recall_error = ? WHERE id = ?',
      [status, error ? String(error).slice(0, 500) : null, prev.id],
    );
    await insertAudit(db, { action: 'job.recall', entityType: 'job', entityId: prev.id, details: { status, byJob: job.id, error } });
    if (status !== 'recalled') log?.warn('Thu hồi tin trước chưa trọn vẹn', { jobId: prev.id, status, error });
    else log?.info('Đã thu hồi tin trước', { jobId: prev.id, byJob: job.id });
    return status;
  } catch (e) {
    const msg = safeErrorMessage(e, 300);
    if (prev) {
      await db.execute(
        "UPDATE message_jobs SET recall_status = 'failed', recalled_at = UTC_TIMESTAMP(3), recall_error = ? WHERE id = ?",
        [msg, prev.id],
      ).catch(() => {});
    }
    log?.warn('Thu hồi tin trước lỗi', { message: msg });
    return 'failed';
  }
}

async function registerFailure(db, job, settings, log) {
  await withTransaction(async (conn) => {
    const [[gam]] = await conn.execute(
      'SELECT id, consecutive_failures, is_enabled FROM group_auto_messages WHERE id = ? FOR UPDATE',
      [job.auto_message_id],
    );
    if (!gam) return;
    const failures = gam.consecutive_failures + 1;
    if (failures >= settings.failure_pause_threshold && gam.is_enabled) {
      await conn.execute(
        `UPDATE group_auto_messages SET consecutive_failures = ?, is_enabled = 0, next_run_at = NULL,
                paused_reason = 'too_many_failures', version = version + 1, updated_at = UTC_TIMESTAMP(3)
          WHERE id = ?`,
        [failures, gam.id],
      );
      await insertAudit(conn, {
        action: 'auto_message.auto_paused', entityType: 'group', entityId: job.group_id, details: { failures },
      });
      log?.warn('Tự tạm dừng nhóm do lỗi liên tiếp', { groupId: job.group_id, failures });
    } else {
      await conn.execute('UPDATE group_auto_messages SET consecutive_failures = ? WHERE id = ?', [failures, gam.id]);
    }
  });
}

/** Dọn dữ liệu cũ (chạy hằng ngày). */
export async function cleanupOldData(db, retentionDays) {
  const [jobs] = await db.execute(
    `DELETE FROM message_jobs WHERE created_at < UTC_TIMESTAMP(3) - INTERVAL ? DAY
       AND status IN ('sent','failed','cancelled','uncertain')`,
    [retentionDays],
  );
  const [audit] = await db.execute('DELETE FROM audit_logs WHERE created_at < UTC_TIMESTAMP(3) - INTERVAL ? DAY', [retentionDays]);
  const [cmds] = await db.execute(
    "DELETE FROM worker_commands WHERE status IN ('done','failed') AND created_at < UTC_TIMESTAMP(3) - INTERVAL 7 DAY",
  );
  return { jobs: jobs.affectedRows, audit: audit.affectedRows, commands: cmds.affectedRows };
}
