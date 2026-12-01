import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword } from '../../src/utils/password.js';
import { vnDayRange, fromVNLocalInput, toVNLocalInput, formatVN, parseHHmm, vnMinuteOfDay } from '../../src/utils/time.js';

test('hash/verify mật khẩu', async () => {
  const h = await hashPassword('mat-khau-rat-dai-123');
  assert.match(h, /^scrypt\$32768\$8\$1\$/);
  assert.equal(await verifyPassword('mat-khau-rat-dai-123', h), true);
  assert.equal(await verifyPassword('sai-mat-khau-123456', h), false);
});

test('mật khẩu ngắn bị từ chối; hash hỏng → false', async () => {
  await assert.rejects(hashPassword('ngan'), /12 ký tự/);
  assert.equal(await verifyPassword('x', 'rác'), false);
  assert.equal(await verifyPassword('x', 'scrypt$1$1$1$$'), false);
});

test('vnDayRange: ngày VN quy ra UTC', () => {
  const { start, end } = vnDayRange(new Date('2026-12-01T18:00:00Z')); // 02/12 01:00 VN
  assert.equal(start.toISOString(), '2026-12-01T17:00:00.000Z');
  assert.equal(end.toISOString(), '2026-12-02T17:00:00.000Z');
});

test('datetime-local VN ↔ UTC', () => {
  const d = fromVNLocalInput('2026-12-01T14:05');
  assert.equal(d.toISOString(), '2026-12-01T07:05:00.000Z');
  assert.equal(toVNLocalInput(d), '2026-12-01T14:05');
  assert.equal(fromVNLocalInput('rác'), null);
});

test('formatVN, parseHHmm, vnMinuteOfDay', () => {
  assert.match(formatVN(new Date('2026-12-01T07:05:00Z')), /14:05:00/);
  assert.equal(formatVN(null), '');
  assert.equal(parseHHmm('07:30'), 450);
  assert.throws(() => parseHHmm('24:00'));
  assert.equal(vnMinuteOfDay(new Date('2026-12-01T17:00:00Z')), 0);
});
