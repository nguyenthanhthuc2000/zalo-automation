// Mã hóa / giải mã credential Zalo để lưu vào zalo_account.

import { encryptJson, decryptJson, buildAad } from '../utils/crypto.js';

export const ACCOUNT_AAD_CONTEXT = 'zalo_account:1';

export function sealCredentials(credentials, cfg) {
  const keyVersion = cfg.CREDENTIALS_KEY_VERSION;
  const { ciphertext, iv, tag } = encryptJson(credentials, cfg.encryptionKey, buildAad(ACCOUNT_AAD_CONTEXT, keyVersion));
  return { ciphertext, iv, tag, keyVersion };
}

/** @param {{ credentials_ciphertext: Buffer, credentials_iv: Buffer, credentials_tag: Buffer, key_version: number }} row */
export function openCredentials(row, cfg) {
  if (!row?.credentials_ciphertext) return null;
  return decryptJson(
    { ciphertext: row.credentials_ciphertext, iv: row.credentials_iv, tag: row.credentials_tag },
    cfg.encryptionKey,
    buildAad(ACCOUNT_AAD_CONTEXT, row.key_version),
  );
}
