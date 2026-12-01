// Đăng nhập QR — chạy trong WEB process. Lấy credential xong thì mã hóa lưu DB,
// bỏ instance, ra lệnh cho worker nạp lại phiên (docs/ARCHITECTURE.md §4.1).

import { config } from '../config/index.js';
import { getPool, withTransaction } from '../db/pool.js';
import { createConnectionAdapter } from '../adapters/index.js';
import { saveCredentials, setAccountStatus, clearCredentials, getAccountPublic } from '../repositories/zaloAccountRepo.js';
import { insertCommand } from '../repositories/workerRepo.js';
import { insertAudit } from '../repositories/auditRepo.js';
import { sealCredentials } from './credentials.js';
import { conflict } from '../utils/AppError.js';
import { safeErrorMessage } from '../utils/redact.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('zalo-connect');
const QR_SESSION_TIMEOUT_MS = 3 * 60_000;

/** @type {{ controller: AbortController, userId: number, startedAt: number } | null} */
let current = null;

export function isQrInProgress() {
  return current !== null;
}

/**
 * @param {{ userId: number, ip: string, emit: (event: string, payload?: object) => void, adapterFactory?: Function }} p
 */
export async function startQrLogin({ userId, ip, emit, adapterFactory = createConnectionAdapter }) {
  if (current) throw conflict('Đang có một phiên quét QR khác. Hủy phiên đó hoặc chờ hết hạn.');
  const cfg = config();
  const db = getPool();
  const controller = new AbortController();
  current = { controller, userId, startedAt: Date.now() };
  const timer = setTimeout(() => controller.abort(), QR_SESSION_TIMEOUT_MS);

  const prev = await getAccountPublic(db);
  await setAccountStatus(db, 'connecting');
  await insertAudit(db, { userId, ip, action: 'zalo.qr_start' });

  const adapter = adapterFactory(cfg, log);
  // Chạy nền — kết quả trả về qua Socket.IO
  (async () => {
    try {
      const result = await adapter.startQrLogin({
        signal: controller.signal,
        onQr: (image) => emit('qr:generated', { image }),
        onScanned: ({ displayName }) => emit('qr:scanned', { displayName }),
        onExpired: () => emit('qr:expired', {}),
      });
      const sealed = sealCredentials(result.credentials, cfg);
      await withTransaction(async (conn) => {
        await saveCredentials(conn, { ...sealed, uid: result.uid, displayName: result.displayName });
        await insertCommand(conn, 'reload_session', userId);
        await insertAudit(conn, { userId, ip, action: 'zalo.connected', details: { uid: result.uid, displayName: result.displayName } });
      });
      emit('qr:success', { displayName: result.displayName });
      log.info('Kết nối Zalo thành công', { uid: result.uid });
    } catch (e) {
      const aborted = controller.signal.aborted || e?.name === 'AbortError' || /abort/i.test(e?.name ?? '');
      const message = aborted ? 'Đã hủy hoặc hết thời gian quét QR' : `Không đăng nhập được: ${safeErrorMessage(e, 200)}`;
      // Trả lại trạng thái trước đó (nếu đang connected thì giữ nguyên phiên cũ)
      const restore = prev.status === 'connected' ? 'connected' : (prev.status === 'expired' ? 'expired' : 'disconnected');
      await setAccountStatus(db, restore, { lastError: aborted ? null : message }).catch(() => {});
      await insertAudit(db, { userId, ip, action: 'zalo.qr_failed', details: { message } }).catch(() => {});
      emit(aborted ? 'qr:cancelled' : 'qr:error', { message });
      if (!aborted) log.warn('QR login lỗi', { message });
    } finally {
      clearTimeout(timer);
      current = null;
    }
  })();
}

export function cancelQrLogin() {
  if (!current) return false;
  current.controller.abort();
  return true;
}

export async function disconnectZalo({ userId, ip }) {
  cancelQrLogin();
  await withTransaction(async (conn) => {
    await clearCredentials(conn);
    await insertCommand(conn, 'disconnect', userId);
    await insertAudit(conn, { userId, ip, action: 'zalo.disconnect' });
  });
}
