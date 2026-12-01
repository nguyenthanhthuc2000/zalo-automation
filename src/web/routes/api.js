// JSON API (docs/API.md). Mọi request ghi đã qua CSRF ở app.js.

import { Router } from 'express';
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

export function apiRoutes() {
  const r = Router();
  r.use(requireAuth);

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
    const { group, autoMessage, preview: runs, settings } = await getAutoMessage(parseIdParam(req.params.id));
    res.json({
      group: { id: group.id, name: group.name, isApproved: !!group.is_approved, isPresent: !!group.is_present },
      autoMessage: autoMessage && {
        content: autoMessage.content,
        intervalMinutes: autoMessage.interval_minutes,
        startAt: autoMessage.start_at,
        startAtLocal: toVNLocalInput(new Date(autoMessage.start_at)),
        nextRunAt: autoMessage.next_run_at,
        enabled: !!autoMessage.is_enabled,
        pausedReason: autoMessage.paused_reason,
        consecutiveFailures: autoMessage.consecutive_failures,
        lastSentAt: autoMessage.last_sent_at,
        version: autoMessage.version,
      },
      defaults: { startAtLocal: toVNLocalInput(ceilToNextMinute()), intervalMinutes: Math.max(60, settings.min_interval_minutes) },
      minIntervalMinutes: settings.min_interval_minutes,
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
