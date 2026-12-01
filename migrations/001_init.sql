-- 001_init: schema ban đầu. Xem docs/DATABASE.md.
-- Thời gian lưu UTC (DATETIME(3)).

CREATE TABLE users (
  id                  BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  username            VARCHAR(50)  NOT NULL,
  password_hash       VARCHAR(255) NOT NULL,
  display_name        VARCHAR(100) NULL,
  is_active           TINYINT(1)   NOT NULL DEFAULT 1,
  failed_login_count  INT UNSIGNED NOT NULL DEFAULT 0,
  locked_until        DATETIME(3)  NULL,
  last_login_at       DATETIME(3)  NULL,
  created_at          DATETIME(3)  NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  updated_at          DATETIME(3)  NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  UNIQUE KEY uq_users_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE zalo_account (
  id                     TINYINT UNSIGNED PRIMARY KEY DEFAULT 1,
  status                 ENUM('disconnected','connecting','connected','expired','error') NOT NULL DEFAULT 'disconnected',
  zalo_uid               VARCHAR(32)  NULL,
  display_name           VARCHAR(255) NULL,
  credentials_ciphertext MEDIUMBLOB   NULL,
  credentials_iv         VARBINARY(12) NULL,
  credentials_tag        VARBINARY(16) NULL,
  key_version            TINYINT UNSIGNED NULL,
  connected_at           DATETIME(3)  NULL,
  last_checked_at        DATETIME(3)  NULL,
  last_error             VARCHAR(500) NULL,
  updated_at             DATETIME(3)  NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  CONSTRAINT chk_zalo_account_single CHECK (id = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE zalo_groups (
  id              BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  zalo_group_id   VARCHAR(32)  NOT NULL,
  name            VARCHAR(255) NOT NULL,
  total_members   INT UNSIGNED NULL,
  is_approved     TINYINT(1)   NOT NULL DEFAULT 0,
  approved_by     BIGINT UNSIGNED NULL,
  approved_at     DATETIME(3)  NULL,
  is_present      TINYINT(1)   NOT NULL DEFAULT 1,
  last_synced_at  DATETIME(3)  NULL,
  created_at      DATETIME(3)  NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  updated_at      DATETIME(3)  NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  UNIQUE KEY uq_zalo_groups_zid (zalo_group_id),
  KEY idx_zalo_groups_approved (is_approved, is_present),
  CONSTRAINT fk_zalo_groups_approved_by FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE group_auto_messages (
  id                    BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  group_id              BIGINT UNSIGNED NOT NULL,
  content               TEXT NOT NULL,
  interval_minutes      INT UNSIGNED NOT NULL,
  start_at              DATETIME(3) NOT NULL,
  next_run_at           DATETIME(3) NULL,
  is_enabled            TINYINT(1)  NOT NULL DEFAULT 0,
  paused_reason         ENUM('manual','auth_expired','group_unapproved','group_left','too_many_failures') NULL,
  consecutive_failures  INT UNSIGNED NOT NULL DEFAULT 0,
  last_sent_at          DATETIME(3) NULL,
  version               INT UNSIGNED NOT NULL DEFAULT 1,
  created_by            BIGINT UNSIGNED NULL,
  updated_by            BIGINT UNSIGNED NULL,
  created_at            DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  updated_at            DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  UNIQUE KEY uq_gam_group (group_id),
  KEY idx_gam_due (is_enabled, next_run_at),
  CONSTRAINT chk_gam_interval CHECK (interval_minutes >= 15),
  CONSTRAINT fk_gam_group   FOREIGN KEY (group_id)   REFERENCES zalo_groups(id) ON DELETE CASCADE,
  CONSTRAINT fk_gam_created FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_gam_updated FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE message_jobs (
  id                  BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  auto_message_id     BIGINT UNSIGNED NULL,
  group_id            BIGINT UNSIGNED NOT NULL,
  kind                ENUM('scheduled','manual') NOT NULL,
  scheduled_for       DATETIME(3) NOT NULL,
  content_snapshot    TEXT NOT NULL,
  status              ENUM('pending','sending','sent','failed','uncertain','cancelled') NOT NULL,
  adapter             ENUM('mock','zca') NULL,
  zalo_msg_id         VARCHAR(32)  NULL,
  error_code          VARCHAR(64)  NULL,
  error_message       VARCHAR(500) NULL,
  requested_by        BIGINT UNSIGNED NULL,
  started_at          DATETIME(3) NULL,
  finished_at         DATETIME(3) NULL,
  reviewed_by         BIGINT UNSIGNED NULL,
  reviewed_at         DATETIME(3) NULL,
  review_outcome      ENUM('confirmed_sent','confirmed_not_sent') NULL,
  created_at          DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  UNIQUE KEY uq_jobs_slot (group_id, kind, scheduled_for),
  KEY idx_jobs_status (status, scheduled_for),
  KEY idx_jobs_created (created_at),
  KEY idx_jobs_started (started_at),
  KEY idx_jobs_group_created (group_id, created_at),
  CONSTRAINT fk_jobs_gam   FOREIGN KEY (auto_message_id) REFERENCES group_auto_messages(id) ON DELETE SET NULL,
  CONSTRAINT fk_jobs_group FOREIGN KEY (group_id)        REFERENCES zalo_groups(id) ON DELETE RESTRICT,
  CONSTRAINT fk_jobs_req   FOREIGN KEY (requested_by)    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_jobs_rev   FOREIGN KEY (reviewed_by)     REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE audit_logs (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id      BIGINT UNSIGNED NULL,
  action       VARCHAR(64) NOT NULL,
  entity_type  VARCHAR(32) NULL,
  entity_id    VARCHAR(64) NULL,
  details      JSON NULL,
  ip           VARCHAR(45) NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  KEY idx_audit_created (created_at),
  KEY idx_audit_entity (entity_type, entity_id),
  CONSTRAINT fk_audit_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE settings (
  `key`       VARCHAR(64) PRIMARY KEY,
  value       JSON NOT NULL,
  updated_by  BIGINT UNSIGNED NULL,
  updated_at  DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  CONSTRAINT fk_settings_user FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE worker_state (
  id             TINYINT UNSIGNED PRIMARY KEY DEFAULT 1,
  status         ENUM('starting','running','paused','stopping','stopped') NOT NULL DEFAULT 'stopped',
  adapter        ENUM('mock','zca') NULL,
  pid            INT UNSIGNED NULL,
  hostname       VARCHAR(255) NULL,
  started_at     DATETIME(3) NULL,
  heartbeat_at   DATETIME(3) NULL,
  last_tick_at   DATETIME(3) NULL,
  message        VARCHAR(255) NULL,
  CONSTRAINT chk_worker_state_single CHECK (id = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE sessions (
  session_id  VARCHAR(128) COLLATE utf8mb4_bin NOT NULL PRIMARY KEY,
  expires     INT UNSIGNED NOT NULL,
  data        MEDIUMTEXT COLLATE utf8mb4_bin,
  KEY idx_sessions_expires (expires)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

INSERT INTO zalo_account (id) VALUES (1);
INSERT INTO worker_state (id) VALUES (1);
INSERT INTO settings (`key`, value) VALUES
  ('emergency_stop',          CAST('false' AS JSON)),
  ('real_delivery_enabled',   CAST('false' AS JSON)),
  ('send_window',             CAST('{"enabled":false,"start":"07:00","end":"21:00"}' AS JSON)),
  ('min_interval_minutes',    CAST('30' AS JSON)),
  ('min_gap_seconds',         CAST('20' AS JSON)),
  ('daily_cap',               CAST('200' AS JSON)),
  ('late_grace_minutes',      CAST('5' AS JSON)),
  ('failure_pause_threshold', CAST('3' AS JSON)),
  ('history_retention_days',  CAST('180' AS JSON));
