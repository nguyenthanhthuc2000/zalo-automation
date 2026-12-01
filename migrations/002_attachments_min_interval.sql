-- 002: chu kỳ tối thiểu xuống 1 phút; ảnh đính kèm cho tin tự động.

ALTER TABLE group_auto_messages DROP CHECK chk_gam_interval;
ALTER TABLE group_auto_messages ADD CONSTRAINT chk_gam_interval CHECK (interval_minutes >= 1);

-- Ảnh đính kèm. auto_message_id NULL = vừa tải lên, chưa gắn vào cấu hình nào (dọn sau 1 ngày).
CREATE TABLE message_attachments (
  id               BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  auto_message_id  BIGINT UNSIGNED NULL,
  position         TINYINT UNSIGNED NOT NULL DEFAULT 0,
  stored_name      VARCHAR(64)  NOT NULL,          -- <uuid>.<ext>, KHÔNG dùng tên file người dùng
  original_name    VARCHAR(255) NOT NULL,
  mime             VARCHAR(32)  NOT NULL,
  size_bytes       INT UNSIGNED NOT NULL,
  width            INT UNSIGNED NOT NULL,
  height           INT UNSIGNED NOT NULL,
  sha256           CHAR(64)     NOT NULL,
  uploaded_by      BIGINT UNSIGNED NULL,
  created_at       DATETIME(3)  NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  UNIQUE KEY uq_att_stored (stored_name),
  KEY idx_att_gam (auto_message_id, position),
  KEY idx_att_orphan (auto_message_id, created_at),
  CONSTRAINT fk_att_gam  FOREIGN KEY (auto_message_id) REFERENCES group_auto_messages(id) ON DELETE SET NULL,
  CONSTRAINT fk_att_user FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Mỗi lần gửi giữ danh sách ảnh tại thời điểm gửi
ALTER TABLE message_jobs ADD COLUMN attachments_snapshot JSON NULL AFTER content_snapshot;
