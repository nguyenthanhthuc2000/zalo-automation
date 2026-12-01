// Validate input bằng zod, trả thông báo tiếng Việt.

import { z } from 'zod';
import { invalid } from './utils/AppError.js';
import { fromVNLocalInput } from './utils/time.js';

export const MAX_CONTENT_CHARS = 2000;
export const MAX_INTERVAL_MINUTES = 10080; // 7 ngày
export const HARD_MIN_INTERVAL = 1;

const charCount = (s) => [...s].length;

const startAtSchema = z
  .string({ error: 'Thiếu giờ bắt đầu' })
  .transform((s, ctx) => {
    const d = /Z$|[+-]\d{2}:\d{2}$/.test(s) ? new Date(s) : fromVNLocalInput(s);
    if (!d || Number.isNaN(d.getTime())) {
      ctx.addIssue({ code: 'custom', message: 'Giờ bắt đầu không hợp lệ' });
      return z.NEVER;
    }
    return d;
  });

/**
 * @param {unknown} body
 * @param {{ minIntervalMinutes: number }} opts
 */
const EMPTY_MSG = 'Nội dung không được để trống — nhập chữ hoặc đính kèm ít nhất 1 ảnh';

export function parseAutoMessage(body, opts) {
  const noText = typeof body?.content !== 'string' || body.content.trim() === '';
  const noImages = !Array.isArray(body?.attachmentIds) || body.attachmentIds.length === 0;
  let data;
  try {
    data = parseAutoMessageRaw(body, opts);
  } catch (e) {
    if (noText && noImages && e.fields && !e.fields.content) e.fields.content = EMPTY_MSG;
    throw e;
  }
  if (!data.content && data.attachmentIds.length === 0) throw invalid('Dữ liệu không hợp lệ', { content: EMPTY_MSG });
  return data;
}

function parseAutoMessageRaw(body, { minIntervalMinutes }) {
  const min = Math.max(HARD_MIN_INTERVAL, minIntervalMinutes);
  const schema = z.object({
    content: z
      .string({ error: 'Thiếu nội dung' })
      .transform((s) => s.replace(/\r\n/g, '\n').trim())
      .refine((s) => charCount(s) <= MAX_CONTENT_CHARS, `Nội dung tối đa ${MAX_CONTENT_CHARS} ký tự`),
    intervalMinutes: z.coerce
      .number({ error: 'Chu kỳ phải là số phút' })
      .int('Chu kỳ phải là số nguyên')
      .min(min, `Chu kỳ tối thiểu ${min} phút`)
      .max(MAX_INTERVAL_MINUTES, `Chu kỳ tối đa ${MAX_INTERVAL_MINUTES} phút (7 ngày)`),
    startAt: startAtSchema,
    enabled: z.preprocess((v) => v === true || v === 'true' || v === 'on' || v === '1', z.boolean()),
    version: z.coerce.number().int().min(1).optional(),
    attachmentIds: z.array(z.coerce.number().int().positive()).max(5, 'Tối đa 5 ảnh mỗi tin').default([]),
    recallPrevious: z.preprocess((v) => v === true || v === 'true' || v === 'on' || v === '1', z.boolean()).default(false),
  });
  return parseOrThrow(schema, body);
}

export function parsePreview(body, { minIntervalMinutes }) {
  const schema = z.object({
    intervalMinutes: z.coerce.number().int().min(Math.max(HARD_MIN_INTERVAL, minIntervalMinutes)).max(MAX_INTERVAL_MINUTES),
    startAt: startAtSchema,
  });
  return parseOrThrow(schema, body);
}

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Giờ phải có dạng HH:mm');
const boolish = z.preprocess((v) => v === true || v === 'true' || v === 'on' || v === '1', z.boolean());

export function parseSettings(body) {
  const schema = z.object({
    send_window: z.object({ enabled: boolish, start: hhmm, end: hhmm }),
    min_interval_minutes: z.coerce.number().int().min(HARD_MIN_INTERVAL, `Tối thiểu ${HARD_MIN_INTERVAL} phút`).max(MAX_INTERVAL_MINUTES),
    min_gap_seconds: z.coerce.number().int().min(5, 'Tối thiểu 5 giây').max(3600),
    daily_cap: z.coerce.number().int().min(1).max(5000),
    late_grace_minutes: z.coerce.number().int().min(1).max(60),
    failure_pause_threshold: z.coerce.number().int().min(1).max(20),
    history_retention_days: z.coerce.number().int().min(7).max(3650),
  });
  return parseOrThrow(schema, body);
}

export function parseLogin(body) {
  const schema = z.object({
    username: z.string().trim().min(1, 'Nhập tên đăng nhập').max(50),
    password: z.string().min(1, 'Nhập mật khẩu').max(200),
  });
  return parseOrThrow(schema, body);
}

export function parseIdParam(value) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw invalid('ID không hợp lệ');
  return n;
}

function parseOrThrow(schema, body) {
  const r = schema.safeParse(body ?? {});
  if (r.success) return r.data;
  const fields = {};
  for (const issue of r.error.issues) {
    const key = issue.path.join('.') || '_';
    if (!fields[key]) fields[key] = issue.message;
  }
  throw invalid('Dữ liệu không hợp lệ', fields);
}
