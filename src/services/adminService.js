// Nhóm, cài đặt, dừng khẩn cấp, lịch sử, audit, trạng thái tổng hợp.

import { config } from '../config/index.js';
import { getPool, withTransaction } from '../db/pool.js';
import { listGroups, findGroup, setApproved, pauseAutoMessageOfGroup, listUpcoming, countGroups } from '../repositories/groupsRepo.js';
import { getAllSettings, setSetting } from '../repositories/settingsRepo.js';
import { insertAudit, listAudit } from '../repositories/auditRepo.js';
import { listJobs, reviewJob, recentJobs, countSentBetween, countUncertainUnreviewed } from '../repositories/jobsRepo.js';
import { getWorkerState, insertCommand, hasPendingCommand } from '../repositories/workerRepo.js';
import { getAccountPublic } from '../repositories/zaloAccountRepo.js';
import { recomputeAllSchedules } from './scheduleService.js';
import { parseSettings } from '../validators.js';
import { vnDayRange } from '../utils/time.js';
import { AppError, conflict, invalid, notFound } from '../utils/AppError.js';

export const WORKER_STALE_SECONDS = 30;

// ---------- Nhóm ----------

export const getGroups = (filter) => listGroups(getPool(), filter);

export async function approveGroup(groupId, approved, { userId, ip }) {
  return withTransaction(async (conn) => {
    const g = await findGroup(conn, groupId, { forUpdate: true });
    if (!g) throw notFound('Nhóm');
    if (approved && !g.is_present) throw invalid('Tài khoản không còn trong nhóm này');
    await setApproved(conn, groupId, approved, userId);
    if (!approved) await pauseAutoMessageOfGroup(conn, groupId, 'group_unapproved');
    await insertAudit(conn, {
      userId, ip, action: approved ? 'group.approve' : 'group.unapprove', entityType: 'group', entityId: groupId,
      details: { name: g.name },
    });
  });
}

export async function requestCommand(type, { userId, ip }) {
  const db = getPool();
  const account = await getAccountPublic(db);
  if (type === 'sync_groups' && account.status !== 'connected') throw invalid('Chưa kết nối Zalo');
  if (await hasPendingCommand(db, type)) throw conflict('Lệnh này đang chờ worker xử lý');
  const id = await insertCommand(db, type, userId);
  await insertAudit(db, { userId, ip, action: `command.${type}`, entityType: 'command', entityId: id });
  return id;
}

// ---------- Cài đặt ----------

export const getSettings = () => getAllSettings(getPool());

export async function updateSettings(body, { userId, ip }) {
  const input = parseSettings(body);
  return withTransaction(async (conn) => {
    const before = await getAllSettings(conn);
    for (const [k, v] of Object.entries(input)) await setSetting(conn, k, v, userId);
    const after = { ...before, ...input };
    const windowChanged = JSON.stringify(before.send_window) !== JSON.stringify(after.send_window);
    let recompute = null;
    if (windowChanged) recompute = await recomputeAllSchedules(conn, after);
    await insertAudit(conn, { userId, ip, action: 'settings.update', details: { before, after } });
    return { settings: after, recompute };
  });
}

export async function setRealDelivery(enabled, confirm, { userId, ip }) {
  if (enabled) {
    if (config().ZALO_ADAPTER !== 'zca') {
      throw invalid('Server đang chạy ZALO_ADAPTER=mock. Đổi thành zca trong .env và khởi động lại trước.');
    }
    if (confirm !== 'GUI THAT') throw invalid('Gõ chính xác "GUI THAT" để xác nhận', { confirm: 'Sai chuỗi xác nhận' });
  }
  return withTransaction(async (conn) => {
    await setSetting(conn, 'real_delivery_enabled', Boolean(enabled), userId);
    await insertAudit(conn, { userId, ip, action: enabled ? 'real_delivery.on' : 'real_delivery.off' });
  });
}

export async function setEmergencyStop(enabled, confirm, { userId, ip }) {
  if (enabled && confirm !== 'DUNG') throw invalid('Gõ chính xác "DUNG" để xác nhận', { confirm: 'Sai chuỗi xác nhận' });
  return withTransaction(async (conn) => {
    await setSetting(conn, 'emergency_stop', Boolean(enabled), userId);
    let recompute = null;
    if (!enabled) recompute = await recomputeAllSchedules(conn, await getAllSettings(conn));
    await insertAudit(conn, { userId, ip, action: enabled ? 'emergency.on' : 'emergency.off', details: recompute });
  });
}

// ---------- Lịch sử & audit ----------

export const getJobs = (filter) => listJobs(getPool(), filter);
export const getAudit = (filter) => listAudit(getPool(), filter);

export async function reviewUncertainJob(jobId, outcome, { userId, ip }) {
  if (!['confirmed_sent', 'confirmed_not_sent'].includes(outcome)) throw invalid('Kết quả xác nhận không hợp lệ');
  const db = getPool();
  const ok = await reviewJob(db, jobId, { outcome, userId });
  if (!ok) throw new AppError(409, 'NOT_UNCERTAIN', 'Chỉ xác nhận được job ở trạng thái "không chắc chắn"');
  await insertAudit(db, { userId, ip, action: 'job.review', entityType: 'job', entityId: jobId, details: { outcome } });
}

// ---------- Trạng thái tổng hợp ----------

export async function getStatus() {
  const db = getPool();
  const [account, worker, settings] = await Promise.all([getAccountPublic(db), getWorkerState(db), getAllSettings(db)]);
  const { start, end } = vnDayRange();
  const sentToday = await countSentBetween(db, start, end);
  const age = worker?.heartbeat_age == null ? null : Number(worker.heartbeat_age);
  const online = age != null && age <= WORKER_STALE_SECONDS && worker.status !== 'stopped';
  return {
    zalo: { status: account.status, displayName: account.display_name ?? null, lastError: account.last_error ?? null },
    worker: {
      online,
      status: online ? worker.status : 'offline',
      heartbeatAgeSec: age,
      adapter: worker?.adapter ?? null,
      message: worker?.message ?? null,
    },
    mode: config().ZALO_ADAPTER,
    realDelivery: settings.real_delivery_enabled === true,
    emergencyStop: settings.emergency_stop === true,
    sentToday,
    dailyCap: settings.daily_cap,
  };
}

export async function getDashboard() {
  const db = getPool();
  const [status, upcoming, recent, groups, uncertain] = await Promise.all([
    getStatus(), listUpcoming(db, 5), recentJobs(db, 10), countGroups(db), countUncertainUnreviewed(db),
  ]);
  return { status, upcoming, recent, groups, uncertain };
}
