// Mã hóa có xác thực AES-256-GCM cho credential Zalo.
// Xem docs/SECURITY.md §2.

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
export const KEY_BYTES = 32;
export const IV_BYTES = 12;
export const TAG_BYTES = 16;
const ENVELOPE_VERSION = 1;

/** Lỗi giải mã chung — cố ý không nói rõ nguyên nhân (sai khóa / dữ liệu bị sửa / sai AAD). */
export class DecryptError extends Error {
  constructor() {
    super('Không giải mã được dữ liệu (sai khóa, sai ngữ cảnh hoặc dữ liệu đã bị thay đổi)');
    this.name = 'DecryptError';
  }
}

/**
 * Đọc khóa base64 từ biến môi trường. Ném lỗi nếu thiếu hoặc không đúng 32 byte.
 * @param {string|undefined} base64Key
 * @returns {Buffer}
 */
export function parseKey(base64Key) {
  if (typeof base64Key !== 'string' || base64Key.trim() === '') {
    throw new Error('Thiếu CREDENTIALS_ENCRYPTION_KEY (32 byte, base64)');
  }
  const trimmed = base64Key.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
    throw new Error('CREDENTIALS_ENCRYPTION_KEY không phải chuỗi base64 hợp lệ');
  }
  const key = Buffer.from(trimmed, 'base64');
  if (key.length !== KEY_BYTES) {
    throw new Error(`CREDENTIALS_ENCRYPTION_KEY phải dài đúng ${KEY_BYTES} byte (hiện ${key.length})`);
  }
  return key;
}

/**
 * AAD gắn ciphertext với ngữ cảnh sử dụng, ví dụ `zalo_account:1:v1`.
 * @param {string} context
 * @param {number} keyVersion
 */
export function buildAad(context, keyVersion) {
  return Buffer.from(`${context}:v${keyVersion}`, 'utf8');
}

/**
 * @param {Buffer|string} plaintext
 * @param {Buffer} key
 * @param {Buffer} aad
 * @returns {{ ciphertext: Buffer, iv: Buffer, tag: Buffer }}
 */
export function encrypt(plaintext, key, aad) {
  assertKey(key);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { ciphertext, iv, tag: cipher.getAuthTag() };
}

/**
 * @param {{ ciphertext: Buffer, iv: Buffer, tag: Buffer }} parts
 * @param {Buffer} key
 * @param {Buffer} aad
 * @returns {Buffer}
 */
export function decrypt({ ciphertext, iv, tag }, key, aad) {
  assertKey(key);
  if (!Buffer.isBuffer(iv) || iv.length !== IV_BYTES || !Buffer.isBuffer(tag) || tag.length !== TAG_BYTES) {
    throw new DecryptError();
  }
  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new DecryptError();
  }
}

export function encryptJson(value, key, aad) {
  return encrypt(Buffer.from(JSON.stringify(value), 'utf8'), key, aad);
}

export function decryptJson(parts, key, aad) {
  const buf = decrypt(parts, key, aad);
  try {
    return JSON.parse(buf.toString('utf8'));
  } finally {
    buf.fill(0);
  }
}

/**
 * Đóng gói thành chuỗi JSON để lưu file (dùng cho script probe).
 * Trong DB, ciphertext/iv/tag được lưu thành các cột riêng.
 */
export function sealJson(value, key, { context, keyVersion }) {
  const { ciphertext, iv, tag } = encryptJson(value, key, buildAad(context, keyVersion));
  return JSON.stringify({
    v: ENVELOPE_VERSION,
    ctx: context,
    kv: keyVersion,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ct: ciphertext.toString('base64'),
  });
}

export function openJson(envelopeText, key, { context }) {
  let env;
  try {
    env = JSON.parse(envelopeText);
  } catch {
    throw new DecryptError();
  }
  if (!env || env.v !== ENVELOPE_VERSION || env.ctx !== context || !Number.isInteger(env.kv)) {
    throw new DecryptError();
  }
  return decryptJson(
    {
      ciphertext: Buffer.from(String(env.ct), 'base64'),
      iv: Buffer.from(String(env.iv), 'base64'),
      tag: Buffer.from(String(env.tag), 'base64'),
    },
    key,
    buildAad(context, env.kv),
  );
}

function assertKey(key) {
  if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) {
    throw new Error(`Khóa mã hóa phải là Buffer ${KEY_BYTES} byte`);
  }
}
