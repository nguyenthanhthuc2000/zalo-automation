#!/usr/bin/env node
// npm run zalo:reset -- --yes
// Xóa dữ liệu Zalo (phiên đăng nhập, nhóm, cấu hình tin, lịch sử gửi) — GIỮ tài khoản admin, cài đặt, nhật ký.
// Dùng khi chuyển từ chế độ mock sang Zalo thật, hoặc đổi sang tài khoản Zalo khác.

import { parseArgs } from 'node:util';
import { loadDbConfig } from '../src/config/index.js';
import { createPool, withTransaction } from '../src/db/pool.js';
import { insertAudit } from '../src/repositories/auditRepo.js';

const { values } = parseArgs({ options: { yes: { type: 'boolean', default: false } } });
if (!values.yes) {
  console.log(`Lệnh này XÓA: phiên Zalo, danh sách nhóm, cấu hình tin tự động, lịch sử gửi.
Giữ lại: tài khoản admin, cài đặt, nhật ký thao tác. "Gửi thật" sẽ bị tắt.
Chạy lại với --yes để xác nhận:  npm run zalo:reset -- --yes`);
  process.exit(1);
}

const pool = createPool(loadDbConfig(), { connectionLimit: 1 });
try {
  const counts = await withTransaction(async (conn) => {
    const [[{ jobs }]] = await conn.query('SELECT COUNT(*) AS jobs FROM message_jobs');
    const [[{ groups }]] = await conn.query('SELECT COUNT(*) AS `groups` FROM zalo_groups');
    await conn.query('DELETE FROM message_jobs');
    await conn.query('DELETE FROM group_auto_messages');
    await conn.query('DELETE FROM zalo_groups');
    await conn.query("DELETE FROM worker_commands WHERE status IN ('pending','processing')");
    await conn.query(
      `UPDATE zalo_account SET status = 'disconnected', zalo_uid = NULL, display_name = NULL,
              credentials_ciphertext = NULL, credentials_iv = NULL, credentials_tag = NULL, key_version = NULL,
              connected_at = NULL, last_checked_at = NULL, last_error = NULL, updated_at = UTC_TIMESTAMP(3)
        WHERE id = 1`,
    );
    await conn.query("UPDATE settings SET value = CAST('false' AS JSON) WHERE `key` = 'real_delivery_enabled'");
    // Báo worker bỏ phiên đang giữ trong bộ nhớ
    await conn.query("INSERT INTO worker_commands (type) VALUES ('disconnect')");
    await insertAudit(conn, { action: 'zalo.reset_data', details: { jobs: Number(jobs), groups: Number(groups), via: 'cli' } });
    return { jobs: Number(jobs), groups: Number(groups) };
  }, pool);
  console.log(`✔ Đã xóa ${counts.groups} nhóm, ${counts.jobs} lần gửi và phiên Zalo. "Gửi thật" đã tắt.`);
  console.log('  Tiếp theo: vào trang "Kết nối Zalo" để quét QR.');
} catch (e) {
  console.error('✖ Lỗi:', e.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
