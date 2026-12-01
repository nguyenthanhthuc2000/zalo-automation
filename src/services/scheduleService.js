// Cấu hình tin tự động cho từng nhóm + tính lại lịch khi cài đặt thay đổi.

import { getPool, withTransaction } from '../db/pool.js';
import {
  findGroup, findAutoMessageByGroup, insertAutoMessage, updateAutoMessage, setAutoMessageState,
  deleteAutoMessage, listEnabledAutoMessages, setNextRunAt,
} from '../repositories/groupsRepo.js';
import { insertManualJob, lastManualJobAt } from '../repositories/jobsRepo.js';
import { getAllSettings } from '../repositories/settingsRepo.js';
import { insertAudit } from '../repositories/auditRepo.js';
import { computeNextRun, previewRuns } from '../scheduling/nextRun.js';
import { bindAttachments, listForAutoMessage, snapshotForAutoMessage } from './attachmentService.js';
import { parseAutoMessage, parsePreview } from '../validators.js';
import { AppError, conflict, invalid, notFound, tooMany } from '../utils/AppError.js';

const TEST_SEND_COOLDOWN_MS = 60_000;
// Giờ bắt đầu chọn theo phút: nếu vừa trôi qua < 60 giây thì vẫn tính là mốc đầu tiên
const START_GRACE_MS = 60_000;

function assertSendable(group) {
  if (!group) throw notFound('Nhóm');
  if (!group.is_present) throw invalid('Tài khoản không còn trong nhóm này');
  if (!group.is_approved) throw invalid('Nhóm chưa được duyệt');
}

export async function getAutoMessage(groupId) {
  const db = getPool();
  const group = await findGroup(db, groupId);
  if (!group) throw notFound('Nhóm');
  const settings = await getAllSettings(db);
  const gam = await findAutoMessageByGroup(db, groupId);
  const preview = gam
    ? previewRuns({ startAt: gam.start_at, intervalMinutes: gam.interval_minutes, now: new Date(), window: settings.send_window })
    : [];
  const attachments = gam ? await listForAutoMessage(db, gam.id) : [];
  return { group, autoMessage: gam, preview, settings, attachments };
}

export async function preview(groupId, body) {
  const db = getPool();
  const settings = await getAllSettings(db);
  const { intervalMinutes, startAt } = parsePreview(body, { minIntervalMinutes: settings.min_interval_minutes });
  const runs = previewRuns({ startAt, intervalMinutes, now: new Date(Date.now() - START_GRACE_MS), window: settings.send_window });
  return { runs, noSlot: runs.length === 0 };
}

/**
 * Tạo / cập nhật cấu hình tin của nhóm.
 * @returns {Promise<object>} bản ghi sau khi lưu
 */
export async function saveAutoMessage(groupId, body, { userId, ip }) {
  const db = getPool();
  const settings = await getAllSettings(db);
  const input = parseAutoMessage(body, { minIntervalMinutes: settings.min_interval_minutes });
  const now = new Date();

  return withTransaction(async (conn) => {
    const group = await findGroup(conn, groupId, { forUpdate: true });
    assertSendable(group);
    const existing = await findAutoMessageByGroup(conn, groupId, { forUpdate: true });
    if (existing && input.version != null && input.version !== existing.version) {
      throw conflict('Cấu hình vừa được người khác sửa. Tải lại để xem bản mới nhất.');
    }

    const scheduleChanged = !existing
      || existing.interval_minutes !== input.intervalMinutes
      || new Date(existing.start_at).getTime() !== input.startAt.getTime()
      || (!existing.is_enabled && input.enabled);

    let nextRunAt = null;
    if (input.enabled) {
      nextRunAt = scheduleChanged || !existing.next_run_at
        ? computeNextRun({
          startAt: input.startAt, intervalMinutes: input.intervalMinutes, now: new Date(now.getTime() - START_GRACE_MS), window: settings.send_window,
        })
        : existing.next_run_at;
      if (!nextRunAt) throw invalid('Không có mốc gửi nào nằm trong khung giờ gửi trong 7 ngày tới. Đổi giờ bắt đầu hoặc chu kỳ.', { startAt: 'Ngoài khung giờ gửi' });
    }

    const values = {
      groupId,
      content: input.content,
      intervalMinutes: input.intervalMinutes,
      startAt: input.startAt,
      nextRunAt,
      enabled: input.enabled,
      recallPrevious: input.recallPrevious,
      pausedReason: input.enabled ? null : 'manual',
      consecutiveFailures: input.enabled && !existing?.is_enabled ? 0 : (existing?.consecutive_failures ?? 0),
      userId,
    };
    let id;
    if (existing) {
      await updateAutoMessage(conn, existing.id, values);
      id = existing.id;
    } else {
      id = await insertAutoMessage(conn, values);
    }
    const attachmentCount = await bindAttachments(conn, id, input.attachmentIds, userId);
    await insertAudit(conn, {
      userId, ip, action: existing ? 'auto_message.update' : 'auto_message.create', entityType: 'group', entityId: groupId,
      details: { intervalMinutes: input.intervalMinutes, startAt: input.startAt, enabled: input.enabled, length: [...input.content].length, attachments: attachmentCount, recallPrevious: input.recallPrevious },
    });
    return findAutoMessageByGroup(conn, groupId).then((r) => r ?? { id });
  });
}

export async function pauseAutoMessage(groupId, { userId, ip }) {
  return withTransaction(async (conn) => {
    const gam = await findAutoMessageByGroup(conn, groupId, { forUpdate: true });
    if (!gam) throw notFound('Cấu hình tin');
    await setAutoMessageState(conn, gam.id, { enabled: false, nextRunAt: null, pausedReason: 'manual', userId });
    await insertAudit(conn, { userId, ip, action: 'auto_message.pause', entityType: 'group', entityId: groupId });
  });
}

export async function resumeAutoMessage(groupId, { userId, ip }) {
  const db = getPool();
  const settings = await getAllSettings(db);
  return withTransaction(async (conn) => {
    const group = await findGroup(conn, groupId, { forUpdate: true });
    assertSendable(group);
    const gam = await findAutoMessageByGroup(conn, groupId, { forUpdate: true });
    if (!gam) throw notFound('Cấu hình tin');
    const nextRunAt = computeNextRun({
      startAt: gam.start_at, intervalMinutes: gam.interval_minutes, now: new Date(), window: settings.send_window,
    });
    if (!nextRunAt) throw invalid('Không có mốc gửi nào trong khung giờ gửi. Sửa cấu hình trước khi tiếp tục.');
    await setAutoMessageState(conn, gam.id, { enabled: true, nextRunAt, pausedReason: null, resetFailures: true, userId });
    await insertAudit(conn, { userId, ip, action: 'auto_message.resume', entityType: 'group', entityId: groupId });
  });
}

export async function removeAutoMessage(groupId, { userId, ip }) {
  return withTransaction(async (conn) => {
    const gam = await findAutoMessageByGroup(conn, groupId, { forUpdate: true });
    if (!gam) throw notFound('Cấu hình tin');
    await deleteAutoMessage(conn, gam.id);
    await insertAudit(conn, { userId, ip, action: 'auto_message.delete', entityType: 'group', entityId: groupId });
  });
}

/** Gửi thử: tạo job 'manual' pending để worker xử lý. */
export async function requestTestSend(groupId, { userId, ip }) {
  return withTransaction(async (conn) => {
    const group = await findGroup(conn, groupId, { forUpdate: true });
    assertSendable(group);
    const gam = await findAutoMessageByGroup(conn, groupId);
    if (!gam) throw invalid('Nhóm chưa có cấu hình tin để gửi thử');
    const last = await lastManualJobAt(conn, groupId);
    if (last && Date.now() - new Date(last).getTime() < TEST_SEND_COOLDOWN_MS) {
      throw tooMany('Mỗi nhóm chỉ gửi thử tối đa 1 lần mỗi 60 giây');
    }
    const attachments = await snapshotForAutoMessage(conn, gam.id);
    const jobId = await insertManualJob(conn, { autoMessageId: gam.id, groupId, content: gam.content, attachments, userId });
    await insertAudit(conn, { userId, ip, action: 'auto_message.test_send', entityType: 'job', entityId: jobId });
    return jobId;
  });
}

/**
 * Tính lại next_run_at cho mọi cấu hình đang bật (khi đổi khung giờ / tắt dừng khẩn cấp).
 * Cấu hình không còn mốc hợp lệ → tạm dừng.
 */
export async function recomputeAllSchedules(conn, settings, now = new Date()) {
  const rows = await listEnabledAutoMessages(conn, { forUpdate: true });
  let paused = 0;
  for (const r of rows) {
    const next = computeNextRun({ startAt: r.start_at, intervalMinutes: r.interval_minutes, now, window: settings.send_window });
    if (next) {
      await setNextRunAt(conn, r.id, next);
    } else {
      await setAutoMessageState(conn, r.id, { enabled: false, nextRunAt: null, pausedReason: 'manual' });
      paused += 1;
    }
  }
  return { updated: rows.length - paused, paused };
}

export { AppError };
