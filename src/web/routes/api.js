// JSON API (docs/API.md). Mọi request ghi đã qua CSRF ở app.js.

import { Router } from 'express';
import multer from 'multer';
import { config } from '../../config/index.js';
import { getPool } from '../../db/pool.js';
import { storeUpload, getAttachmentFile, getJobAttachmentFile, MAX_ATTACHMENTS, MAX_FILE_BYTES } from '../../services/attachmentService.js';
import { insertAudit } from '../../repositories/auditRepo.js';
import { requireAuth, actor } from '../middleware.js';
import {
  getDashboard, getStatus, getGroups, approveGroup, requestCommand, updateSettings, setEmergencyStop,
  setRealDelivery, getJobs, reviewUncertainJob, getSettings,
} from '../../services/adminService.js';
import {
  getAutoMessage, saveAutoMessage, pauseAutoMessage, resumeAutoMessage, removeAutoMessage, preview, requestTestSend,
} from '../../services/scheduleService.js';
import { startQrLogin, cancelQrLogin, disconnectZalo } from '../../services/zaloConnectService.js';
import { parseIdParam } from '../../validators.js';
import { toVNLocalInput, ceilToNextMinute } from '../../utils/time.js';
import { getIo } from '../realtime.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES, files: MAX_ATTACHMENTS, fields: 5, parts: MAX_ATTACHMENTS + 5 },
  // Lọc sơ bộ; kiểm tra thật bằng magic bytes trong storeUpload
  fileFilter: (_req, file, cb) => cb(null, /^image\/(jpeg|png|webp)$/.test(file.mimetype)),
});

export function apiRoutes() {
  const r = Router();
  r.use(requireAuth);

  // ---- Ảnh đính kèm ----
  r.post('/attachments', upload.array('files', MAX_ATTACHMENTS), async (req, res) => {
    const files = req.files ?? [];
    if (!files.length) {
      return res.status(422).json({ error: { code: 'VALIDATION', message: 'Chỉ nhận ảnh JPG, PNG hoặc WebP' } });
    }
    const { userId, ip } = actor(req);
    const items = [];
    for (const f of files) items.push(await storeUpload(getPool(), config(), f, userId));
    await insertAudit(getPool(), { userId, ip, action: 'attachment.upload', details: { count: items.length, ids: items.map((i) => i.id) } });
    res.status(201).json({ items });
  });
  const sendImage = (res, { filePath, mime }) => {
    res.set({ 'Content-Type': mime, 'Cache-Control': 'private, max-age=86400', 'Content-Disposition': 'inline' });
    res.sendFile(filePath, { headers: { 'Content-Type': mime } }, (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Ảnh không còn trên máy chủ' } });
    });
  };
  r.get('/attachments/:id/file', async (req, res) => {
    sendImage(res, await getAttachmentFile(getPool(), config(), parseIdParam(req.params.id)));
  });
  // Ảnh của một lần gửi (theo snapshot) — vẫn xem được dù cấu hình tin đã đổi ảnh
  r.get('/jobs/:id/attachments/:index', async (req, res) => {
    const index = Number.parseInt(req.params.index, 10);
    if (!Number.isInteger(index) || index < 0 || index > 4) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Ảnh không tồn tại' } });
    sendImage(res, await getJobAttachmentFile(getPool(), config(), parseIdParam(req.params.id), index));
  });

  r.get('/status', async (req, res) => res.json(await getStatus()));
  r.get('/dashboard', async (req, res) => res.json(await getDashboard()));

  // ---- Zalo ----
  r.post('/zalo/connect', async (req, res) => {
    const { userId, ip } = actor(req);
    const room = `admin:${userId}`;
    await startQrLogin({ userId, ip, emit: (event, payload) => getIo()?.to(room).emit(event, payload) });
    res.status(202).json({ ok: true });
  });
  r.post('/zalo/connect/cancel', (req, res) => res.json({ cancelled: cancelQrLogin() }));
  r.post('/zalo/disconnect', async (req, res) => {
    await disconnectZalo(actor(req));
    res.json({ ok: true });
  });

  // ---- Nhóm ----
  r.get('/groups', async (req, res) => {
    const q = String(req.query.q ?? '').slice(0, 100);
    const approved = req.query.approved === '1' ? true : req.query.approved === '0' ? false : null;
    res.json({ items: await getGroups({ q, approved }) });
  });
  r.post('/groups/sync', async (req, res) => {
    res.status(202).json({ commandId: await requestCommand('sync_groups', actor(req)) });
  });
  r.post('/groups/:id/approve', async (req, res) => {
    await approveGroup(parseIdParam(req.params.id), true, actor(req));
    res.json({ ok: true });
  });
  r.post('/groups/:id/unapprove', async (req, res) => {
    await approveGroup(parseIdParam(req.params.id), false, actor(req));
    res.json({ ok: true });
  });

  // ---- Tin tự động ----
  r.get('/groups/:id/auto-message', async (req, res) => {
    const { group, autoMessage, preview: runs, settings, attachments } = await getAutoMessage(parseIdParam(req.params.id));
    res.json({
      group: { id: group.id, name: group.name, isApproved: !!group.is_approved, isPresent: !!group.is_present },
      autoMessage: autoMessage && {
        content: autoMessage.content,
        intervalMinutes: autoMessage.interval_minutes,
        startAt: autoMessage.start_at,
        startAtLocal: toVNLocalInput(new Date(autoMessage.start_at)),
        nextRunAt: autoMessage.next_run_at,
        enabled: !!autoMessage.is_enabled,
        recallPrevious: !!autoMessage.recall_previous,
        pausedReason: autoMessage.paused_reason,
        consecutiveFailures: autoMessage.consecutive_failures,
        lastSentAt: autoMessage.last_sent_at,
        version: autoMessage.version,
      },
      defaults: { startAtLocal: toVNLocalInput(ceilToNextMinute()), intervalMinutes: Math.max(60, settings.min_interval_minutes) },
      minIntervalMinutes: settings.min_interval_minutes,
      attachments,
      preview: runs,
    });
  });
  r.put('/groups/:id/auto-message', async (req, res) => {
    const saved = await saveAutoMessage(parseIdParam(req.params.id), req.body, actor(req));
    res.json({ ok: true, nextRunAt: saved.next_run_at ?? null, version: saved.version });
  });
  r.delete('/groups/:id/auto-message', async (req, res) => {
    await removeAutoMessage(parseIdParam(req.params.id), actor(req));
    res.json({ ok: true });
  });
  r.post('/groups/:id/auto-message/pause', async (req, res) => {
    await pauseAutoMessage(parseIdParam(req.params.id), actor(req));
    res.json({ ok: true });
  });
  r.post('/groups/:id/auto-message/resume', async (req, res) => {
    await resumeAutoMessage(parseIdParam(req.params.id), actor(req));
    res.json({ ok: true });
  });
  r.post('/groups/:id/auto-message/preview', async (req, res) => {
    res.json(await preview(parseIdParam(req.params.id), req.body));
  });
  r.post('/groups/:id/test-send', async (req, res) => {
    res.status(202).json({ jobId: await requestTestSend(parseIdParam(req.params.id), actor(req)) });
  });

  // ---- Lịch sử ----
  r.get('/jobs', async (req, res) => {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    res.json(await getJobs({ page, pageSize: 50, status: req.query.status || undefined }));
  });
  r.post('/jobs/:id/review', async (req, res) => {
    await reviewUncertainJob(parseIdParam(req.params.id), req.body?.outcome, actor(req));
    res.json({ ok: true });
  });

  // ---- Hệ thống ----
  r.get('/settings', async (req, res) => res.json(await getSettings()));
  r.put('/settings', async (req, res) => res.json(await updateSettings(req.body, actor(req))));
  r.post('/settings/real-delivery', async (req, res) => {
    await setRealDelivery(req.body?.enabled === true, req.body?.confirm, actor(req));
    res.json({ ok: true });
  });
  r.post('/emergency-stop', async (req, res) => {
    await setEmergencyStop(req.body?.enabled === true, req.body?.confirm, actor(req));
    res.json({ ok: true });
  });

  return r;
}
