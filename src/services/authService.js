import { getPool } from '../db/pool.js';
import { findUserByUsername, recordLoginFailure, recordLoginSuccess } from '../repositories/usersRepo.js';
import { insertAudit } from '../repositories/auditRepo.js';
import { verifyPassword, getDummyHash } from '../utils/password.js';
import { AppError } from '../utils/AppError.js';

export const MAX_FAILURES = 10;
export const LOCK_MINUTES = 30;

const GENERIC = 'Sai tên đăng nhập hoặc mật khẩu';

/**
 * @returns {Promise<{ id: number, username: string, displayName: string|null }>}
 */
export async function authenticate({ username, password, ip }) {
  const db = getPool();
  const user = await findUserByUsername(db, username);
  if (!user) {
    await verifyPassword(password, await getDummyHash()); // cân bằng thời gian phản hồi
    await insertAudit(db, { action: 'auth.failed', details: { username, reason: 'unknown_user' }, ip });
    throw new AppError(401, 'INVALID_CREDENTIALS', GENERIC);
  }
  if (!user.is_active) {
    throw new AppError(401, 'INVALID_CREDENTIALS', GENERIC);
  }
  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    await insertAudit(db, { userId: user.id, action: 'auth.locked', ip });
    throw new AppError(423, 'LOCKED', `Tài khoản tạm khóa do đăng nhập sai nhiều lần. Thử lại sau ${LOCK_MINUTES} phút.`);
  }
  const ok = await verifyPassword(password, user.password_hash);
  if (!ok) {
    await recordLoginFailure(db, user.id, { maxFailures: MAX_FAILURES, lockMinutes: LOCK_MINUTES });
    await insertAudit(db, { userId: user.id, action: 'auth.failed', details: { reason: 'bad_password' }, ip });
    throw new AppError(401, 'INVALID_CREDENTIALS', GENERIC);
  }
  await recordLoginSuccess(db, user.id);
  await insertAudit(db, { userId: user.id, action: 'auth.login', ip });
  return { id: Number(user.id), username: user.username, displayName: user.display_name };
}
