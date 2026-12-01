// Thời gian: lưu UTC, hiển thị Asia/Ho_Chi_Minh (UTC+7, không có giờ mùa hè).

export const VN_TZ = 'Asia/Ho_Chi_Minh';
export const VN_OFFSET_MINUTES = 7 * 60;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const fmtDateTime = new Intl.DateTimeFormat('vi-VN', {
  timeZone: VN_TZ, hour12: false,
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

/** "01/12/2026 14:05:00" — giờ VN. */
export function formatVN(date) {
  if (!date) return '';
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  return fmtDateTime.format(d);
}

/** Phút trong ngày theo giờ VN (0..1439). */
export function vnMinuteOfDay(date) {
  const m = Math.floor(date.getTime() / MINUTE) + VN_OFFSET_MINUTES;
  return ((m % 1440) + 1440) % 1440;
}

/** "HH:mm" → số phút (0..1439). Ném lỗi nếu sai định dạng. */
export function parseHHmm(text) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(text ?? ''));
  if (!m) throw new Error(`Giờ không hợp lệ: ${text}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

/** Khoảng [start, end) theo UTC của "ngày hôm nay" theo giờ VN. */
export function vnDayRange(now = new Date()) {
  const shifted = now.getTime() + VN_OFFSET_MINUTES * MINUTE;
  const startShifted = Math.floor(shifted / DAY) * DAY;
  const start = new Date(startShifted - VN_OFFSET_MINUTES * MINUTE);
  return { start, end: new Date(start.getTime() + DAY) };
}

/** Giá trị cho <input type="datetime-local"> theo giờ VN: "2026-12-01T14:05". */
export function toVNLocalInput(date) {
  const d = new Date(date.getTime() + VN_OFFSET_MINUTES * MINUTE);
  return d.toISOString().slice(0, 16);
}

/** "2026-12-01T14:05" (giờ VN) → Date UTC. */
export function fromVNLocalInput(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(text ?? ''));
  if (!m) return null;
  const utc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0)) - VN_OFFSET_MINUTES * MINUTE;
  const d = new Date(utc);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Làm tròn lên phút kế tiếp. */
export function ceilToNextMinute(date = new Date()) {
  return new Date(Math.ceil((date.getTime() + 1) / MINUTE) * MINUTE);
}

/** { time: "14:05", day: "01/12" } theo giờ VN — dùng cho hiển thị gọn. */
export function vnClock(date) {
  const d = new Date(new Date(date).getTime() + VN_OFFSET_MINUTES * MINUTE);
  const p = (n) => String(n).padStart(2, '0');
  return { time: `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`, day: `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}` };
}
