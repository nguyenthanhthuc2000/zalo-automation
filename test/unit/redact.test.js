import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact, redactString, safeErrorMessage } from '../../src/utils/redact.js';

test('che khóa nhạy cảm ở mọi độ sâu, không phân biệt hoa thường', () => {
  const input = {
    ok: 1,
    Cookie: 'a=b',
    nested: { imei: 'x', userAgent: 'ua', list: [{ password: 'p', name: 'n' }] },
    credentials: { anything: true },
  };
  const out = redact(input);
  assert.equal(out.ok, 1);
  assert.equal(out.Cookie, '[REDACTED]');
  assert.equal(out.nested.imei, '[REDACTED]');
  assert.equal(out.nested.userAgent, '[REDACTED]');
  assert.equal(out.nested.list[0].password, '[REDACTED]');
  assert.equal(out.nested.list[0].name, 'n');
  assert.equal(out.credentials, '[REDACTED]');
});

test('không thay đổi object gốc', () => {
  const input = { cookie: 'c', a: { imei: 'i' } };
  redact(input);
  assert.equal(input.cookie, 'c');
  assert.equal(input.a.imei, 'i');
});

test('xử lý vòng tham chiếu, Buffer, Error', () => {
  const a = { name: 'a' };
  a.self = a;
  assert.equal(redact(a).self, '[Circular]');
  assert.equal(redact({ b: Buffer.alloc(3) }).b, '[Buffer 3]');
  const err = Object.assign(new Error('cookie=abc123 lỗi'), { code: 'E1' });
  assert.deepEqual(redact(err), { name: 'Error', message: 'cookie="[REDACTED]" lỗi', code: 'E1' });
});

test('redactString che giá trị cookie/token trong chuỗi', () => {
  const s = redactString('{"cookie":"zpw_sek=xyz","imei":"abc","ok":1} token=ghp_abcdefghijklmnop1234');
  assert.ok(!s.includes('zpw_sek=xyz'));
  assert.ok(!s.includes('"abc"'));
  assert.ok(!s.includes('ghp_abcdefghijklmnop1234'));
  assert.ok(s.includes('"ok":1'));
});

test('safeErrorMessage cắt độ dài', () => {
  const msg = safeErrorMessage(new Error('x'.repeat(1000)), 50);
  assert.equal(msg.length, 50);
  assert.ok(msg.endsWith('…'));
});
