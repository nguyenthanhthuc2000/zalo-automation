// Tạo Express app (tách khỏi server.js để test).

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import session from 'express-session';
import MySQLStoreFactory from 'express-mysql-session';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { doubleCsrf } from 'csrf-csrf';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { pageRoutes } from './routes/pages.js';
import { apiRoutes } from './routes/api.js';
import { AppError } from '../utils/AppError.js';
import { createLogger } from '../utils/logger.js';
import { formatVN, vnClock } from '../utils/time.js';
import * as labels from './labels.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const log = createLogger('web');

/**
 * @param {{ cfg: object, db: import('mysql2/promise').Pool }} deps
 * @returns {{ app: import('express').Express, sessionMiddleware: Function, sessionStore: object }}
 */
export function createApp({ cfg, db }) {
  const app = express();
  app.disable('x-powered-by');
  if (cfg.TRUST_PROXY) app.set('trust proxy', 1);
  app.set('view engine', 'ejs');
  app.set('views', path.join(ROOT, 'src/views'));

  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        fontSrc: ["'self'"],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        ...(cfg.secureCookies ? { upgradeInsecureRequests: [] } : {}),
      },
    },
    strictTransportSecurity: cfg.secureCookies,
  }));

  // Tài nguyên tĩnh (không cần đăng nhập)
  const staticOpts = { maxAge: cfg.isProduction ? '7d' : 0, index: false };
  app.use('/assets/bootstrap', express.static(path.join(ROOT, 'node_modules/bootstrap/dist'), staticOpts));
  app.use('/assets/icons', express.static(path.join(ROOT, 'node_modules/bootstrap-icons/font'), staticOpts));
  app.use('/assets/fonts', express.static(path.join(ROOT, 'node_modules/@fontsource/be-vietnam-pro/files'), { ...staticOpts, maxAge: '30d' }));
  app.use('/static', express.static(path.join(ROOT, 'public'), staticOpts));
  app.get('/healthz', (_req, res) => res.json({ ok: true }));
  app.get('/favicon.ico', (_req, res) => res.status(204).end());

  app.use(express.json({ limit: '16kb' }));
  app.use(express.urlencoded({ extended: false, limit: '16kb' }));
  app.use(cookieParser());

  const MySQLStore = MySQLStoreFactory(session);
  const sessionStore = new MySQLStore({
    createDatabaseTable: false,
    clearExpired: true,
    checkExpirationInterval: 15 * 60_000,
    expiration: cfg.SESSION_IDLE_MINUTES * 60_000,
    endConnectionOnClose: false,
    schema: { tableName: 'sessions', columnNames: { session_id: 'session_id', expires: 'expires', data: 'data' } },
  }, db);

  const sessionMiddleware = session({
    name: 'zas.sid',
    secret: cfg.SESSION_SECRET,
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    proxy: cfg.TRUST_PROXY,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: cfg.secureCookies,
      maxAge: cfg.SESSION_IDLE_MINUTES * 60_000,
    },
  });
  app.use(sessionMiddleware);

  const { generateCsrfToken, doubleCsrfProtection } = doubleCsrf({
    getSecret: () => cfg.CSRF_SECRET,
    getSessionIdentifier: (req) => req.session?.id ?? '',
    cookieName: cfg.secureCookies ? '__Host-zas.csrf' : 'zas.csrf',
    cookieOptions: { sameSite: 'lax', secure: cfg.secureCookies, path: '/', httpOnly: true },
    getCsrfTokenFromRequest: (req) => req.headers['x-csrf-token'] ?? req.body?._csrf,
    errorConfig: { statusCode: 403, message: 'Phiên làm việc hết hạn hoặc yêu cầu không hợp lệ (CSRF). Tải lại trang.', code: 'CSRF' },
  });
  app.use(doubleCsrfProtection);

  // Biến dùng chung cho view
  app.use((req, res, next) => {
    // Phiên ẩn danh cần được lưu để token CSRF của form đăng nhập ổn định
    if (!req.session.csrfInit) req.session.csrfInit = true;
    res.locals.csrfToken = generateCsrfToken(req, res);
    res.locals.user = req.session.user ?? null;
    res.locals.path = req.path;
    res.locals.formatVN = formatVN;
    res.locals.vnClock = vnClock;
    res.locals.mode = cfg.ZALO_ADAPTER;
    res.locals.labels = labels;
    res.locals.scripts = [];
    next();
  });

  const loginLimiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 5,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => `${ipKeyGenerator(req.ip ?? '')}:${String(req.body?.username ?? '').toLowerCase().slice(0, 50)}`,
    handler: (req, res) => {
      res.status(429).render('login', { error: 'Đăng nhập sai quá nhiều lần. Thử lại sau 15 phút.', username: '' });
    },
  });
  const apiLimiter = rateLimit({
    windowMs: 60_000, limit: 300, standardHeaders: 'draft-8', legacyHeaders: false,
    keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
  });

  app.use('/api', apiLimiter, apiRoutes());
  app.use(pageRoutes({ loginLimiter }));

  app.use((req, res) => {
    if (req.path.startsWith('/api/')) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Không tìm thấy' } });
    return res.status(404).render('error', { title: 'Không tìm thấy', message: 'Trang bạn tìm không tồn tại.' });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    const isApi = req.path.startsWith('/api/') || req.xhr || req.accepts(['html', 'json']) === 'json';
    let status = err.status ?? err.statusCode ?? 500;
    let body = { code: err.code ?? 'INTERNAL', message: 'Đã có lỗi xảy ra. Thử lại sau.' };
    if (err instanceof AppError) {
      body = { code: err.code, message: err.message, ...(err.fields ? { fields: err.fields } : {}) };
    } else if (err.code === 'CSRF' || status === 403) {
      status = 403;
      body = { code: 'CSRF', message: err.message };
    } else if (err.name === 'MulterError') {
      status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 422;
      body = {
        code: err.code,
        message: err.code === 'LIMIT_FILE_SIZE' ? 'Mỗi ảnh tối đa 10 MB'
          : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE' ? 'Tối đa 5 ảnh mỗi lần tải' : 'Tệp tải lên không hợp lệ',
      };
    } else if (err.type === 'entity.too.large') {
      status = 413;
      body = { code: 'TOO_LARGE', message: 'Dữ liệu gửi lên quá lớn' };
    } else if (status >= 500) {
      log.error('Lỗi xử lý request', { path: req.path, method: req.method, err });
    }
    if (isApi) return res.status(status).json({ error: body });
    return res.status(status).render('error', { title: 'Lỗi', message: body.message });
  });

  return { app, sessionMiddleware, sessionStore };
}
