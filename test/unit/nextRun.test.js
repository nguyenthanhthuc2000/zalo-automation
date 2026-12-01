import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeNextRun, isWithinWindow, previewRuns } from '../../src/scheduling/nextRun.js';

// Giờ VN = UTC+7. Helper: tạo Date từ giờ VN.
const vn = (s) => new Date(`${s}+07:00`);
const iso = (d) => d?.toISOString();
const OFF = { enabled: false, start: '07:00', end: '21:00' };
const DAY_WIN = { enabled: true, start: '07:00', end: '21:00' };
const NIGHT_WIN = { enabled: true, start: '22:00', end: '06:00' };

test('startAt trong tương lai → trả đúng startAt', () => {
  const r = computeNextRun({ startAt: vn('2026-12-01T10:00:00'), intervalMinutes: 60, now: vn('2026-12-01T09:00:00') });
  assert.equal(iso(r), iso(vn('2026-12-01T10:00:00')));
});

test('startAt = now → trả startAt (không bỏ lỡ lần đầu)', () => {
  const t = vn('2026-12-01T10:00:00');
  assert.equal(iso(computeNextRun({ startAt: t, intervalMinutes: 60, now: t })), iso(t));
});

test('neo đúng lưới startAt + k·interval qua nhiều ngày', () => {
  const r = computeNextRun({ startAt: vn('2026-12-01T10:07:00'), intervalMinutes: 45, now: vn('2026-12-03T00:00:00') });
  // 10:07 + 45k ≥ 03/12 00:00 → 03/12 00:22
  assert.equal(iso(r), iso(vn('2026-12-03T00:22:00')));
});

test('sau khi gửi: mốc kế = after + interval (không trôi khi gửi trễ vài giây)', () => {
  const after = vn('2026-12-01T10:00:00');
  const r = computeNextRun({ startAt: vn('2026-12-01T09:00:00'), intervalMinutes: 30, after, now: vn('2026-12-01T10:00:07') });
  assert.equal(iso(r), iso(vn('2026-12-01T10:30:00')));
});

test('gọi liên tiếp không trôi', () => {
  const startAt = vn('2026-12-01T08:00:00');
  let after = startAt;
  for (let i = 1; i <= 100; i += 1) {
    after = computeNextRun({ startAt, intervalMinutes: 37, after, now: new Date(after.getTime() + 3000) });
  }
  assert.equal(iso(after), iso(new Date(startAt.getTime() + 100 * 37 * 60_000)));
});

test('worker ngừng 5 giờ → trả mốc ≥ now, không gửi bù', () => {
  const after = vn('2026-12-01T10:00:00');
  const now = vn('2026-12-01T15:10:00');
  const r = computeNextRun({ startAt: vn('2026-12-01T09:00:00'), intervalMinutes: 30, after, now });
  assert.equal(iso(r), iso(vn('2026-12-01T15:30:00')));
});

test('khung giờ tắt (mặc định) → mốc 02:00 vẫn hợp lệ', () => {
  const r = computeNextRun({ startAt: vn('2026-12-02T02:00:00'), intervalMinutes: 60, now: vn('2026-12-01T23:00:00'), window: OFF });
  assert.equal(iso(r), iso(vn('2026-12-02T02:00:00')));
});

test('khung 07–21: mốc 21:30 → nhảy tới mốc đầu tiên ≥ 07:00 hôm sau theo lưới', () => {
  const r = computeNextRun({
    startAt: vn('2026-12-01T20:30:00'), intervalMinutes: 60,
    after: vn('2026-12-01T20:30:00'), now: vn('2026-12-01T20:30:05'), window: DAY_WIN,
  });
  assert.equal(iso(r), iso(vn('2026-12-02T07:30:00')));
});

test('biên khung [start, end): 07:00 hợp lệ, 21:00 không', () => {
  assert.equal(isWithinWindow(vn('2026-12-01T07:00:00'), DAY_WIN), true);
  assert.equal(isWithinWindow(vn('2026-12-01T06:59:59'), DAY_WIN), false);
  assert.equal(isWithinWindow(vn('2026-12-01T20:59:59'), DAY_WIN), true);
  assert.equal(isWithinWindow(vn('2026-12-01T21:00:00'), DAY_WIN), false);
});

test('khung qua đêm 22:00–06:00', () => {
  assert.equal(isWithinWindow(vn('2026-12-01T23:00:00'), NIGHT_WIN), true);
  assert.equal(isWithinWindow(vn('2026-12-01T03:00:00'), NIGHT_WIN), true);
  assert.equal(isWithinWindow(vn('2026-12-01T12:00:00'), NIGHT_WIN), false);
  assert.equal(isWithinWindow(vn('2026-12-01T06:00:00'), NIGHT_WIN), false);
  const r = computeNextRun({ startAt: vn('2026-12-01T12:00:00'), intervalMinutes: 60, now: vn('2026-12-01T12:00:00'), window: NIGHT_WIN });
  assert.equal(iso(r), iso(vn('2026-12-01T22:00:00')));
});

test('start == end → cả ngày', () => {
  assert.equal(isWithinWindow(vn('2026-12-01T03:00:00'), { enabled: true, start: '08:00', end: '08:00' }), true);
});

test('chu kỳ 1440 phút với mốc luôn ngoài khung → null', () => {
  const r = computeNextRun({ startAt: vn('2026-12-01T23:00:00'), intervalMinutes: 1440, now: vn('2026-12-01T22:00:00'), window: DAY_WIN });
  assert.equal(r, null);
});

test('quy đổi UTC↔VN: 00:30 UTC = 07:30 VN nằm trong khung 07–21', () => {
  assert.equal(isWithinWindow(new Date('2026-12-01T00:30:00Z'), DAY_WIN), true);
  assert.equal(isWithinWindow(new Date('2026-12-01T14:30:00Z'), DAY_WIN), false); // 21:30 VN
});

test('previewRuns trả 3 mốc liên tiếp', () => {
  const runs = previewRuns({ startAt: vn('2026-12-01T10:00:00'), intervalMinutes: 60, now: vn('2026-12-01T10:30:00') });
  assert.deepEqual(runs.map(iso), ['11:00', '12:00', '13:00'].map((h) => iso(vn(`2026-12-01T${h}:00`))));
});

test('input không hợp lệ → TypeError', () => {
  assert.throws(() => computeNextRun({ startAt: new Date('x'), intervalMinutes: 30, now: new Date() }), TypeError);
  assert.throws(() => computeNextRun({ startAt: new Date(), intervalMinutes: 0, now: new Date() }), TypeError);
  assert.throws(() => computeNextRun({ startAt: new Date(), intervalMinutes: 1.5, now: new Date() }), TypeError);
});
