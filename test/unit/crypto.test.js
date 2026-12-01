import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  parseKey, buildAad, encrypt, decrypt, encryptJson, decryptJson,
  sealJson, openJson, DecryptError, KEY_BYTES,
} from '../../src/utils/crypto.js';

const key = randomBytes(KEY_BYTES);
const aad = buildAad('zalo_account:1', 1);
const creds = { imei: 'imei-123', userAgent: 'UA', cookie: [{ name: 'zpw_sek', value: 'secret' }] };

test('parseKey: nhận khóa base64 32 byte', () => {
  assert.equal(parseKey(key.toString('base64')).length, 32);
});

test('parseKey: từ chối thiếu, sai độ dài, sai định dạng', () => {
  assert.throws(() => parseKey(undefined), /Thiếu/);
  assert.throws(() => parseKey(''), /Thiếu/);
  assert.throws(() => parseKey(randomBytes(16).toString('base64')), /32 byte/);
  assert.throws(() => parseKey('không-phải-base64!!'), /base64/);
});

test('encrypt/decrypt khứ hồi', () => {
  const parts = encrypt('xin chào', key, aad);
  assert.equal(decrypt(parts, key, aad).toString('utf8'), 'xin chào');
});

test('IV khác nhau mỗi lần mã hóa', () => {
  const a = encrypt('x', key, aad);
  const b = encrypt('x', key, aad);
  assert.notDeepEqual(a.iv, b.iv);
  assert.notDeepEqual(a.ciphertext.toString('hex') + a.tag.toString('hex'), b.ciphertext.toString('hex') + b.tag.toString('hex'));
});

test('sửa 1 byte ciphertext / tag / iv → DecryptError', () => {
  for (const field of ['ciphertext', 'tag', 'iv']) {
    const parts = encryptJson(creds, key, aad);
    parts[field] = Buffer.from(parts[field]);
    parts[field][0] ^= 0x01;
    assert.throws(() => decryptJson(parts, key, aad), DecryptError, field);
  }
});

test('sai AAD hoặc sai khóa → DecryptError', () => {
  const parts = encryptJson(creds, key, aad);
  assert.throws(() => decryptJson(parts, key, buildAad('zalo_account:1', 2)), DecryptError);
  assert.throws(() => decryptJson(parts, randomBytes(KEY_BYTES), aad), DecryptError);
});

test('IV/tag sai độ dài → DecryptError', () => {
  const parts = encryptJson(creds, key, aad);
  assert.throws(() => decrypt({ ...parts, iv: parts.iv.subarray(0, 8) }, key, aad), DecryptError);
  assert.throws(() => decrypt({ ...parts, tag: parts.tag.subarray(0, 8) }, key, aad), DecryptError);
});

test('sealJson/openJson khứ hồi và không chứa plaintext', () => {
  const sealed = sealJson(creds, key, { context: 'zalo_probe', keyVersion: 1 });
  assert.ok(!sealed.includes('zpw_sek'));
  assert.ok(!sealed.includes('imei-123'));
  assert.deepEqual(openJson(sealed, key, { context: 'zalo_probe' }), creds);
});

test('openJson: sai ngữ cảnh, JSON hỏng, envelope sửa kv → DecryptError', () => {
  const sealed = sealJson(creds, key, { context: 'zalo_probe', keyVersion: 1 });
  assert.throws(() => openJson(sealed, key, { context: 'zalo_account:1' }), DecryptError);
  assert.throws(() => openJson('{không phải json', key, { context: 'zalo_probe' }), DecryptError);
  const env = JSON.parse(sealed);
  env.kv = 2;
  assert.throws(() => openJson(JSON.stringify(env), key, { context: 'zalo_probe' }), DecryptError);
});

test('khóa không phải Buffer 32 byte → lỗi rõ ràng', () => {
  assert.throws(() => encrypt('x', randomBytes(16), aad), /32 byte/);
});
