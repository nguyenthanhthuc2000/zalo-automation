// Tính mốc gửi kế tiếp — HÀM THUẦN, không truy cập DB/đồng hồ hệ thống.
// Lịch neo theo startAt: startAt + k·interval (k ≥ 0). Không bao giờ trả mốc quá khứ → không gửi bù.
// Xem docs/ARCHITECTURE.md §4.3.

import { vnMinuteOfDay, parseHHmm } from '../utils/time.js';

const MINUTE = 60_000;
const SEARCH_DAYS = 7;

/**
 * @typedef {{ enabled: boolean, start: string, end: string }} SendWindow
 */

/**
 * Mốc có nằm trong khung giờ gửi không. Khung [start, end) theo giờ VN.
 * start > end → khung qua đêm. start == end → cả ngày.
 * @param {Date} date
 * @param {SendWindow|null|undefined} window
 */
export function isWithinWindow(date, window) {
  if (!window || !window.enabled) return true;
  const s = parseHHmm(window.start);
  const e = parseHHmm(window.end);
  if (s === e) return true;
  const m = vnMinuteOfDay(date);
  return s < e ? m >= s && m < e : m >= s || m < e;
}

/**
 * @param {object} p
 * @param {Date} p.startAt
 * @param {number} p.intervalMinutes
 * @param {Date} p.now
 * @param {Date|null} [p.after]   mốc vừa xử lý (kết quả phải > after)
 * @param {SendWindow|null} [p.window]
 * @returns {Date|null}  null nếu không có mốc nào trong khung giờ trong 7 ngày tới
 */
export function computeNextRun({ startAt, intervalMinutes, now, after = null, window = null }) {
  if (!(startAt instanceof Date) || Number.isNaN(startAt.getTime())) throw new TypeError('startAt không hợp lệ');
  if (!Number.isInteger(intervalMinutes) || intervalMinutes <= 0) throw new TypeError('intervalMinutes phải là số nguyên > 0');
  const step = intervalMinutes * MINUTE;
  const start = startAt.getTime();

  // Ngưỡng: ≥ now, và > after (nếu có)
  let threshold = now.getTime();
  if (after) threshold = Math.max(threshold, after.getTime() + 1);

  const k = threshold <= start ? 0 : Math.ceil((threshold - start) / step);
  let slot = start + k * step;

  if (window && window.enabled) {
    const maxIterations = Math.ceil((SEARCH_DAYS * 1440) / intervalMinutes) + 1;
    let i = 0;
    while (!isWithinWindow(new Date(slot), window)) {
      i += 1;
      if (i > maxIterations) return null;
      slot += step;
    }
  }
  return new Date(slot);
}

/**
 * N mốc kế tiếp (để xem trước trên UI).
 * @returns {Date[]}
 */
export function previewRuns({ startAt, intervalMinutes, now, window = null }, count = 3) {
  const out = [];
  let after = null;
  for (let i = 0; i < count; i += 1) {
    const next = computeNextRun({ startAt, intervalMinutes, now, after, window });
    if (!next) break;
    out.push(next);
    after = next;
  }
  return out;
}
