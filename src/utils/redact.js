// Che thông tin nhạy cảm trước khi log / lưu DB / trả về client.
// Xem docs/SECURITY.md §5.

const SENSITIVE_KEY = /^(cookies?|imei|user[-_]?agent|password|pass(wd)?|token|secret|credentials?|authorization|set-cookie|zpw_sek|zpsid|session(_?id)?|key)$/i;
const REDACTED = '[REDACTED]';
const MAX_DEPTH = 8;

/**
 * Trả về bản sao đã che các khóa nhạy cảm (không thay đổi object gốc).
 * @param {unknown} value
 * @returns {unknown}
 */
export function redact(value, depth = 0, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '[Truncated]';
  if (seen.has(value)) return '[Circular]';
  seen.add(value);

  if (value instanceof Error) {
    return { name: value.name, message: redactString(value.message), code: value.code };
  }
  if (Buffer.isBuffer(value)) return `[Buffer ${value.length}]`;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1, seen));

  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SENSITIVE_KEY.test(k) ? REDACTED : redact(v, depth + 1, seen);
  }
  return out;
}

/**
 * Che các giá trị dạng cookie/token có thể nằm lẫn trong chuỗi thông báo lỗi.
 * @param {string} text
 */
export function redactString(text) {
  if (typeof text !== 'string') return text;
  return text
    .replace(/("?(?:cookie|cookies|imei|userAgent|zpw_sek|zpsid|token|password|secret)"?\s*[:=]\s*)("[^"]*"|[^\s,;}]+)/gi, `$1"${REDACTED}"`)
    .replace(/(ghp_|github_pat_)[A-Za-z0-9_]{10,}/g, REDACTED);
}

/** Cắt chuỗi đã che, dùng cho cột error_message / last_error (≤ 500 ký tự). */
export function safeErrorMessage(err, max = 500) {
  const msg = redactString(err instanceof Error ? err.message : String(err ?? ''));
  return msg.length > max ? `${msg.slice(0, max - 1)}…` : msg;
}
