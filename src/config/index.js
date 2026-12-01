// Đọc & validate biến môi trường. Thiếu secret → dừng ngay khi khởi động.

import { z } from 'zod';
import { parseKey } from '../utils/crypto.js';

const bool01 = z
  .union([z.literal('0'), z.literal('1'), z.literal('true'), z.literal('false')])
  .default('0')
  .transform((v) => v === '1' || v === 'true');

const secret = (name) =>
  z
    .string({ error: `Thiếu ${name}` })
    .min(32, `${name} quá ngắn (tạo bằng: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")`);

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  APP_BASE_URL: z.string().url().default('http://127.0.0.1:3000'),
  TRUST_PROXY: bool01,

  DB_HOST: z.string().default('127.0.0.1'),
  DB_PORT: z.coerce.number().int().default(3306),
  DB_NAME: z.string().default('zalo_auto_sender'),
  DB_USER: z.string().default('zalo_app'),
  DB_PASSWORD: z.string().default(''),
  DB_CONNECTION_LIMIT: z.coerce.number().int().min(1).max(50).default(10),
  // MySQL 8 (caching_sha2_password) qua TCP không TLS cần lấy public key của server.
  // An toàn khi DB ở 127.0.0.1 hoặc mạng nội bộ Docker. KHÔNG bật khi DB ở máy khác qua Internet.
  DB_ALLOW_PUBLIC_KEY_RETRIEVAL: bool01,

  SESSION_SECRET: secret('SESSION_SECRET'),
  CSRF_SECRET: secret('CSRF_SECRET'),
  CREDENTIALS_ENCRYPTION_KEY: z.string({ error: 'Thiếu CREDENTIALS_ENCRYPTION_KEY' }),
  CREDENTIALS_KEY_VERSION: z.coerce.number().int().min(1).default(1),
  SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).max(24 * 60).default(120),

  ZALO_ADAPTER: z.enum(['mock', 'zca']).default('mock'),
  MOCK_FAILURE_MODE: z.enum(['none', 'fail', 'timeout', 'auth_expired', 'random']).default('none'),

  WORKER_TICK_SECONDS: z.coerce.number().int().min(1).max(60).default(30),
  WORKER_HEARTBEAT_SECONDS: z.coerce.number().int().min(1).max(60).default(10),
  SEND_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(300).default(30),
  SHUTDOWN_GRACE_SECONDS: z.coerce.number().int().min(1).max(120).default(25),

  ATTACHMENTS_DIR: z.string().min(1).default('storage/attachments'),
  DISPLAY_TIMEZONE: z.string().default('Asia/Ho_Chi_Minh'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});

/**
 * @param {Record<string,string|undefined>} env
 */
export function loadConfig(env = process.env) {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Cấu hình .env không hợp lệ:\n${lines.join('\n')}`);
  }
  const c = parsed.data;
  if (60 % c.WORKER_TICK_SECONDS !== 0) {
    throw new Error('WORKER_TICK_SECONDS phải là ước của 60 (1,2,3,4,5,6,10,12,15,20,30,60)');
  }
  const encryptionKey = parseKey(c.CREDENTIALS_ENCRYPTION_KEY);
  return Object.freeze({
    ...c,
    CREDENTIALS_ENCRYPTION_KEY: undefined,
    encryptionKey,
    isProduction: c.NODE_ENV === 'production',
    secureCookies: c.APP_BASE_URL.startsWith('https://'),
  });
}

/** Chỉ đọc phần DB (dùng cho migrate / script không cần secret). */
export function loadDbConfig(env = process.env) {
  const parsed = schema
    .pick({ DB_HOST: true, DB_PORT: true, DB_NAME: true, DB_USER: true, DB_PASSWORD: true, DB_CONNECTION_LIMIT: true, DB_ALLOW_PUBLIC_KEY_RETRIEVAL: true })
    .safeParse(env);
  if (!parsed.success) throw new Error(`Cấu hình DB không hợp lệ: ${parsed.error.message}`);
  return parsed.data;
}

let cached;
/** Cấu hình dùng chung trong process (lazy). */
export function config() {
  if (!cached) cached = loadConfig();
  return cached;
}

/** Chỉ dùng trong test. */
export function setConfigForTest(cfg) {
  cached = cfg;
}
