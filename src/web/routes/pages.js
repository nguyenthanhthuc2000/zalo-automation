// Route trang HTML (EJS).

import { Router } from 'express';
import { requireAuth, actor } from '../middleware.js';
import { authenticate } from '../../services/authService.js';
import { getDashboard, getStatus, getGroups, getJobs, getAudit, getSettings } from '../../services/adminService.js';
import { getPool } from '../../db/pool.js';
import { getAccountPublic } from '../../repositories/zaloAccountRepo.js';
import { insertAudit } from '../../repositories/auditRepo.js';
import { parseLogin } from '../../validators.js';
import { AppError } from '../../utils/AppError.js';
import { fromVNLocalInput, vnDayRange } from '../../utils/time.js';

const JOB_STATUSES = ['pending', 'sending', 'sent', 'failed', 'uncertain', 'cancelled'];

function parseDateFilter(text, endOfDay = false) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(text ?? ''))) return null;
  const d = fromVNLocalInput(`${text}T00:00`);
  if (!d) return null;
  return endOfDay ? new Date(d.getTime() + 24 * 3600_000) : d;
}

function pageNumber(v) {
  const n = Number.parseInt(v, 10);
  return Number.isInteger(n) && n > 0 && n < 100000 ? n : 1;
}

export function pageRoutes({ loginLimiter }) {
  const r = Router();

  r.get('/login', (req, res) => {
    if (req.session.user) return res.redirect('/');
    res.render('login', { error: null, username: '' });
  });

  r.post('/login', loginLimiter, async (req, res, next) => {
    let username = '';
    try {
      const input = parseLogin(req.body);
      username = input.username;
      const user = await authenticate({ ...input, ip: req.ip });
      await new Promise((resolve, reject) => req.session.regenerate((e) => (e ? reject(e) : resolve())));
      req.session.user = user;
      req.session.csrfInit = true;
      await new Promise((resolve, reject) => req.session.save((e) => (e ? reject(e) : resolve())));
      res.redirect(303, '/');
    } catch (e) {
      if (e instanceof AppError) {
        const msg = e.code === 'VALIDATION' ? 'Nhập đủ tên đăng nhập và mật khẩu' : e.message;
        return res.status(e.status === 423 ? 423 : 401).render('login', { error: msg, username });
      }
      next(e);
    }
  });

  r.post('/logout', requireAuth, async (req, res, next) => {
    try {
      await insertAudit(getPool(), { ...actor(req), action: 'auth.logout' });
      req.session.destroy(() => {
        res.clearCookie('zas.sid');
        res.redirect(303, '/login');
      });
    } catch (e) { next(e); }
  });

  r.use(requireAuth);

  r.get('/', async (req, res) => {
    res.render('dashboard', { title: 'Tổng quan', data: await getDashboard() });
  });

  r.get('/zalo', async (req, res) => {
    const [account, status] = await Promise.all([getAccountPublic(getPool()), getStatus()]);
    res.render('zalo', { title: 'Kết nối Zalo', account, status });
  });

  r.get('/groups', async (req, res) => {
    res.render('groups', { title: 'Nhóm & tin tự động', settings: await getSettings() });
  });

  r.get('/history', async (req, res) => {
    const filter = {
      groupId: Number.parseInt(req.query.group, 10) || undefined,
      status: JOB_STATUSES.includes(req.query.status) ? req.query.status : undefined,
      from: parseDateFilter(req.query.from) ?? undefined,
      to: parseDateFilter(req.query.to, true) ?? undefined,
      page: pageNumber(req.query.page),
      pageSize: 50,
    };
    const [result, groups] = await Promise.all([getJobs(filter), getGroups()]);
    res.render('history', {
      title: 'Lịch sử gửi', result, groups, statuses: JOB_STATUSES,
      query: { group: req.query.group ?? '', status: req.query.status ?? '', from: req.query.from ?? '', to: req.query.to ?? '' },
    });
  });

  r.get('/audit', async (req, res) => {
    const today = vnDayRange();
    const filter = {
      action: /^[a-z_.]{1,64}$/.test(req.query.action ?? '') ? req.query.action : undefined,
      from: parseDateFilter(req.query.from) ?? undefined,
      to: parseDateFilter(req.query.to, true) ?? undefined,
      page: pageNumber(req.query.page),
      pageSize: 50,
    };
    res.render('audit', {
      title: 'Nhật ký thao tác', result: await getAudit(filter), today,
      query: { action: req.query.action ?? '', from: req.query.from ?? '', to: req.query.to ?? '' },
    });
  });

  r.get('/settings', async (req, res) => {
    res.render('settings', { title: 'Cài đặt', settings: await getSettings(), status: await getStatus() });
  });

  return r;
}
