-- 003: tự thu hồi tin trước đó khi gửi tin mới (theo từng nhóm).

ALTER TABLE group_auto_messages
  ADD COLUMN recall_previous TINYINT(1) NOT NULL DEFAULT 0 AFTER is_enabled;

ALTER TABLE message_jobs
  ADD COLUMN zalo_msg_refs JSON NULL AFTER zalo_msg_id,           -- [{ msgId, cliMsgId? }] mọi tin Zalo tạo ra từ lần gửi
  ADD COLUMN recall_status ENUM('recalled','partial','failed') NULL AFTER review_outcome,
  ADD COLUMN recalled_at DATETIME(3) NULL AFTER recall_status,
  ADD COLUMN recall_error VARCHAR(500) NULL AFTER recalled_at,
  ADD KEY idx_jobs_recall (group_id, status, recall_status, finished_at);
