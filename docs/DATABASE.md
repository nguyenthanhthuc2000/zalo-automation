# DATABASE — zalo_auto_sender

- MySQL **8.0+** (cần `FOR UPDATE SKIP LOCKED`, `CHECK`, `JSON`), InnoDB, `utf8mb4` / `utf8mb4_0900_ai_ci`.
- Mọi cột thời gian là `DATETIME(3)` lưu **UTC**. Pool mysql2 đặt `timezone: 'Z'` và chạy `SET time_zone = '+00:00'` khi mở kết nối.
- Chỉ dùng `execute(sql, params)` (prepared statement) hoặc `query(sql, params)` với placeholder (cho câu có `LIMIT ?`). Không nối chuỗi giá trị vào SQL; phần SQL động chỉ ghép từ chuỗi cố định trong code.
- MySQL 8 dùng `caching_sha2_password`: kết nối TCP không TLS cần `DB_ALLOW_PUBLIC_KEY_RETRIEVAL=1` — chỉ bật khi DB ở cùng máy (127.0.0.1) hoặc trong mạng Docker.
- Migration: file `migrations/NNN_ten.sql`, chạy theo thứ tự bởi `scripts/migrate.js`, lưu lịch sử trong `schema_migrations`. Không sửa migration đã chạy; muốn đổi thì thêm file mới.

## 1. Sơ đồ quan hệ

```
users 1─* audit_logs
users 1─* group_auto_messages (created_by / updated_by)
zalo_account (1 dòng, id=1)
zalo_groups 1─1 group_auto_messages 1─* message_jobs
zalo_groups 1─* message_jobs
worker_state (1 dòng) · worker_commands · settings · sessions · schema_migrations
```

So với spec gốc: `zalo_accounts` + `zalo_sessions` gộp thành `zalo_account` (chỉ 1 tài khoản); `message_templates` + `schedules` + `schedule_groups` gộp thành `group_auto_messages`; `message_logs` gộp vào `message_jobs` (mỗi job là một dòng lịch sử); bỏ `message_attachments`; thêm `worker_state`, `worker_commands`, `sessions`.

## 2. DDL

```sql
CREATE TABLE schema_migrations (
  name        VARCHAR(255) PRIMARY KEY,
  applied_at  DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3))
);

CREATE TABLE users (
  id                  BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  username            VARCHAR(50)  NOT NULL,
  password_hash       VARCHAR(255) NOT NULL,          -- scrypt$N$r$p$salt$hash
  display_name        VARCHAR(100) NULL,
  is_active           TINYINT(1)   NOT NULL DEFAULT 1,
  failed_login_count  INT UNSIGNED NOT NULL DEFAULT 0,
  locked_until        DATETIME(3)  NULL,
  last_login_at       DATETIME(3)  NULL,
  created_at          DATETIME(3)  NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  updated_at          DATETIME(3)  NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  UNIQUE KEY uq_users_username (username)
);

CREATE TABLE zalo_account (
  id                     TINYINT UNSIGNED PRIMARY KEY DEFAULT 1,
  status                 ENUM('disconnected','connecting','connected','expired','error')
                         NOT NULL DEFAULT 'disconnected',
  zalo_uid               VARCHAR(32)  NULL,
  display_name           VARCHAR(255) NULL,
  credentials_ciphertext MEDIUMBLOB   NULL,           -- AES-256-GCM
  credentials_iv         VARBINARY(12) NULL,
  credentials_tag        VARBINARY(16) NULL,
  key_version            TINYINT UNSIGNED NULL,
  connected_at           DATETIME(3)  NULL,
  last_checked_at        DATETIME(3)  NULL,
  last_error             VARCHAR(500) NULL,           -- đã lọc, không chứa credential
  updated_at             DATETIME(3)  NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  CONSTRAINT chk_zalo_account_single CHECK (id = 1)
);

CREATE TABLE zalo_groups (
  id              BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  zalo_group_id   VARCHAR(32)  NOT NULL,
  name            VARCHAR(255) NOT NULL,
  total_members   INT UNSIGNED NULL,
  is_approved     TINYINT(1)   NOT NULL DEFAULT 0,
  approved_by     BIGINT UNSIGNED NULL,
  approved_at     DATETIME(3)  NULL,
  is_present      TINYINT(1)   NOT NULL DEFAULT 1,    -- 0 = tài khoản không còn trong nhóm
  last_synced_at  DATETIME(3)  NULL,
  created_at      DATETIME(3)  NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  updated_at      DATETIME(3)  NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  UNIQUE KEY uq_zalo_groups_zid (zalo_group_id),
  KEY idx_zalo_groups_approved (is_approved, is_present),
  CONSTRAINT fk_zalo_groups_approved_by FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE group_auto_messages (
  id                    BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  group_id              BIGINT UNSIGNED NOT NULL,
  content               TEXT NOT NULL,
  interval_minutes      INT UNSIGNED NOT NULL,
  start_at              DATETIME(3) NOT NULL,
  next_run_at           DATETIME(3) NULL,             -- NULL khi tạm dừng
  is_enabled            TINYINT(1)  NOT NULL DEFAULT 0,
  paused_reason         ENUM('manual','auth_expired','group_unapproved','group_left','too_many_failures') NULL,
  consecutive_failures  INT UNSIGNED NOT NULL DEFAULT 0,
  last_sent_at          DATETIME(3) NULL,
  version               INT UNSIGNED NOT NULL DEFAULT 1, -- optimistic lock khi sửa từ UI
  created_by            BIGINT UNSIGNED NULL,
  updated_by            BIGINT UNSIGNED NULL,
  created_at            DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  updated_at            DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  UNIQUE KEY uq_gam_group (group_id),
  KEY idx_gam_due (is_enabled, next_run_at),
  CONSTRAINT chk_gam_interval CHECK (interval_minutes >= 1),   -- 002: hạ từ 15 xuống 1
  CONSTRAINT fk_gam_group   FOREIGN KEY (group_id)   REFERENCES zalo_groups(id) ON DELETE CASCADE,
  CONSTRAINT fk_gam_created FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_gam_updated FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE message_jobs (
  id                  BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  auto_message_id     BIGINT UNSIGNED NULL,           -- NULL nếu cấu hình đã bị xóa
  group_id            BIGINT UNSIGNED NOT NULL,
  kind                ENUM('scheduled','manual') NOT NULL,
  scheduled_for       DATETIME(3) NOT NULL,
  content_snapshot    TEXT NOT NULL,
  status              ENUM('pending','sending','sent','failed','uncertain','cancelled') NOT NULL,
  adapter             ENUM('mock','zca') NOT NULL,
  zalo_msg_id         VARCHAR(32)  NULL,
  error_code          VARCHAR(64)  NULL,
  error_message       VARCHAR(500) NULL,
  requested_by        BIGINT UNSIGNED NULL,           -- gửi thử
  started_at          DATETIME(3) NULL,
  finished_at         DATETIME(3) NULL,
  reviewed_by         BIGINT UNSIGNED NULL,           -- admin xác nhận job uncertain
  reviewed_at         DATETIME(3) NULL,
  review_outcome      ENUM('confirmed_sent','confirmed_not_sent') NULL, -- kết quả admin kiểm tra job uncertain
  created_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  -- CHỐNG GỬI TRÙNG: mỗi mốc lịch của 1 nhóm chỉ có 1 job
  UNIQUE KEY uq_jobs_slot (group_id, kind, scheduled_for),
  KEY idx_jobs_status (status, scheduled_for),
  KEY idx_jobs_created (created_at),
  KEY idx_jobs_group_created (group_id, created_at),
  CONSTRAINT fk_jobs_gam   FOREIGN KEY (auto_message_id) REFERENCES group_auto_messages(id) ON DELETE SET NULL,
  CONSTRAINT fk_jobs_group FOREIGN KEY (group_id)        REFERENCES zalo_groups(id) ON DELETE RESTRICT,
  CONSTRAINT fk_jobs_req   FOREIGN KEY (requested_by)    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_jobs_rev   FOREIGN KEY (reviewed_by)     REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE audit_logs (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id      BIGINT UNSIGNED NULL,                  -- NULL = hệ thống/worker
  action       VARCHAR(64) NOT NULL,                  -- vd: auth.login, group.approve, gam.update, emergency.on
  entity_type  VARCHAR(32) NULL,
  entity_id    VARCHAR(64) NULL,
  details      JSON NULL,                             -- đã redact, không credential
  ip           VARCHAR(45) NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  KEY idx_audit_created (created_at),
  KEY idx_audit_entity (entity_type, entity_id),
  CONSTRAINT fk_audit_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE settings (
  `key`       VARCHAR(64) PRIMARY KEY,
  value       JSON NOT NULL,
  updated_by  BIGINT UNSIGNED NULL,
  updated_at  DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  CONSTRAINT fk_settings_user FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE worker_state (
  id             TINYINT UNSIGNED PRIMARY KEY DEFAULT 1,
  status         ENUM('starting','running','paused','stopping','stopped') NOT NULL DEFAULT 'stopped',
  adapter        ENUM('mock','zca') NULL,
  pid            INT UNSIGNED NULL,
  hostname       VARCHAR(255) NULL,
  started_at     DATETIME(3) NULL,
  heartbeat_at   DATETIME(3) NULL,
  last_tick_at   DATETIME(3) NULL,
  message        VARCHAR(255) NULL,                   -- vd: "Đang dừng khẩn cấp", "Chạm trần ngày"
  CONSTRAINT chk_worker_state_single CHECK (id = 1)
);

CREATE TABLE worker_commands (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  type          ENUM('sync_groups','reload_session','disconnect') NOT NULL,
  status        ENUM('pending','processing','done','failed') NOT NULL DEFAULT 'pending',
  result        JSON NULL,
  requested_by  BIGINT UNSIGNED NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  processed_at  DATETIME(3) NULL,
  KEY idx_cmd_status (status, created_at),
  CONSTRAINT fk_cmd_user FOREIGN KEY (requested_by) REFERENCES users(id) ON DELETE SET NULL
);

-- Bảng của express-mysql-session (tạo bằng migration, tắt createDatabaseTable)
CREATE TABLE sessions (
  session_id  VARCHAR(128) COLLATE utf8mb4_bin NOT NULL PRIMARY KEY,
  expires     INT UNSIGNED NOT NULL,
  data        MEDIUMTEXT COLLATE utf8mb4_bin,
  KEY idx_sessions_expires (expires)
);
```

## 3. Dữ liệu khởi tạo (seed trong migration)

```sql
INSERT INTO zalo_account (id) VALUES (1);
INSERT INTO worker_state (id) VALUES (1);
INSERT INTO settings (`key`, value) VALUES
 ('emergency_stop',          'false'),
 ('real_delivery_enabled',   'false'),
 ('send_window',             '{"enabled":false,"start":"07:00","end":"21:00"}'),  -- mặc định không giới hạn
 ('min_interval_minutes',    '30'),
 ('min_gap_seconds',         '20'),
 ('daily_cap',               '200'),
 ('late_grace_minutes',      '5'),
 ('failure_pause_threshold', '3'),
 ('history_retention_days',  '180');
```

## 4. Giao dịch quan trọng

**Claim job theo lịch** (READ COMMITTED, transaction ngắn, không gọi mạng bên trong):
```sql
START TRANSACTION;
SELECT gam.id, gam.group_id, gam.content, gam.interval_minutes, gam.start_at, gam.next_run_at,
       g.zalo_group_id
  FROM group_auto_messages gam
  JOIN zalo_groups g ON g.id = gam.group_id
 WHERE gam.is_enabled = 1 AND g.is_approved = 1 AND g.is_present = 1
   AND gam.next_run_at <= UTC_TIMESTAMP(3)
 ORDER BY gam.next_run_at
 LIMIT 1
 FOR UPDATE OF gam SKIP LOCKED;
-- (ứng dụng quyết định: gửi hay bỏ qua)
INSERT INTO message_jobs (auto_message_id, group_id, kind, scheduled_for, content_snapshot, status, adapter, started_at)
VALUES (?, ?, 'scheduled', ?, ?, 'sending', ?, UTC_TIMESTAMP(3));
UPDATE group_auto_messages SET next_run_at = ? WHERE id = ?;
COMMIT;
```
Đụng `uq_jobs_slot` → rollback và coi là đã xử lý (không gửi).

**Recovery khi worker khởi động:**
```sql
UPDATE message_jobs
   SET status = 'uncertain', error_code = 'WORKER_RESTART', finished_at = UTC_TIMESTAMP(3)
 WHERE status = 'sending';
```

**Đếm trần ngày** (ngày theo giờ VN, quy đổi ra khoảng UTC ở tầng ứng dụng):
```sql
SELECT COUNT(*) FROM message_jobs
 WHERE status IN ('sending','sent','uncertain') AND started_at >= ? AND started_at < ?;
```

## 5. Dọn dẹp
Job hằng ngày (node-cron 03:00 VN) trong worker: xóa `message_jobs` và `audit_logs` cũ hơn `history_retention_days`, xóa `worker_commands` đã xong > 7 ngày. Bảng `sessions` do express-mysql-session tự dọn.

## 6. Migration 002 — ảnh đính kèm & chu kỳ 1 phút
- `group_auto_messages.chk_gam_interval`: `interval_minutes >= 1` (trước là 15).
- Bảng `message_attachments` (id, auto_message_id NULL = vừa tải lên chưa gắn, position, stored_name `<uuid>.<ext>`, original_name, mime, size_bytes, width, height, sha256, uploaded_by, created_at).
- `message_jobs.attachments_snapshot JSON`: danh sách ảnh tại thời điểm gửi `[{ storedName, originalName, mime, size, width, height }]`.
- File ảnh nằm trong `ATTACHMENTS_DIR` (mặc định `storage/attachments`), không nằm trong DB.

## 7. Migration 003 — tự thu hồi tin trước
- `group_auto_messages.recall_previous` (0/1).
- `message_jobs.zalo_msg_refs JSON`: `[{ msgId, cliMsgId? }]`. Một lần gửi có thể tạo nhiều tin trên Zalo (chữ + từng ảnh). `cliMsgId` lấy từ `getCloudMessage`, vì zca-js không trả về khi gửi (`getGroupChatHistory` đã bị Zalo gỡ).
- `message_jobs.recall_status` (`recalled` | `partial` | `failed`), `recalled_at`, `recall_error`.
