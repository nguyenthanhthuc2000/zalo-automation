# TASKS — Danh sách công việc theo phase

Quy ước:
- Mã task `P<phase>.<số>`. Đánh dấu `[x]` khi xong.
- Mỗi phase làm trên nhánh `phase-N-<ten>`, xong thì ghi báo cáo vào `docs/IMPLEMENTATION_PLAN.md` §3 rồi mới sang phase sau.
- 👤 = chủ dự án tự làm (agent không làm thay được).

---

## Phase 1 — Tài liệu & khung dự án ✅
- [x] P1.1 Chốt phạm vi: 1 tài khoản, mỗi nhóm 1 tin text, chu kỳ riêng, không gửi ảnh
- [x] P1.2 Chốt quyết định nghiệp vụ D1–D11 (`docs/SPEC.md` §3)
- [x] P1.3 Viết SPEC, PRD, ARCHITECTURE, DATABASE, API, SECURITY, DEPLOYMENT, TESTING, IMPLEMENTATION_PLAN
- [x] P1.4 `package.json` pin version + `package-lock.json`, `npm audit` = 0
- [x] P1.5 `.nvmrc`, `.gitignore`, `.env.example`, `ecosystem.config.cjs`
- [x] P1.6 Xác minh API zca-js 2.4.0 từ `.d.ts`
- [x] P1.7 Push lên GitHub

## Phase 2 — Kiểm chứng zca-js với tài khoản thật
**Mục tiêu:** xác nhận mô hình "web lấy QR, worker dùng phiên" chạy được trước khi xây app.
- [x] P2.1 `src/utils/crypto.js`: AES-256-GCM encrypt/decrypt (dùng lại ở Phase 4) + unit test
- [x] P2.2 `scripts/zalo-probe.js qr`: đăng nhập QR, lưu QR ra `tmp/qr.png`, lưu credential mã hóa ra `tmp/probe-credentials.enc`
- [x] P2.3 `zalo-probe.js restore`: process mới đăng nhập lại từ credential đã lưu, in `uid`
- [x] P2.4 `zalo-probe.js groups`: `getAllGroups` + `getGroupInfo` theo lô, in `{id, name, totalMember}`
- [x] P2.5 `zalo-probe.js send <groupId> <text>`: gửi text, in `msgId`
- [x] P2.6 `zalo-probe.js check`: gọi `fetchAccountInfo()` mỗi 5 phút trong 30 phút
- [x] P2.7 Hướng dẫn chạy (`docs/PHASE2_PROBE.md`), đảm bảo không in credential
- [ ] P2.8 👤 Chạy checklist trong `docs/PHASE2_PROBE.md` với tài khoản phụ + nhóm thử; dán kết quả & mã lỗi vào báo cáo
- [ ] P2.9 Cập nhật ARCHITECTURE/SPEC theo kết quả thực tế (giới hạn độ dài, mã lỗi hết phiên, độ bền phiên)
- [ ] P2.10 Báo cáo Phase 2

## Phase 3 — Express + MySQL
- [ ] P3.1 👤 Cài Docker Desktop, `cp .env.example .env` + `cp .env.test.example .env.test`, `docker compose up -d` (MySQL 8 + DB test tự tạo)
- [ ] P3.2 `src/config/`: đọc & validate env bằng zod, fail sớm nếu thiếu secret
- [ ] P3.3 `src/db/`: pool mysql2 (`timezone: 'Z'`, `SET time_zone='+00:00'`), helper `withTransaction`
- [ ] P3.4 `migrations/001_init.sql` … theo `docs/DATABASE.md` + seed settings
- [ ] P3.5 `scripts/migrate.js` + bảng `schema_migrations`, chạy lại không lỗi
- [ ] P3.6 `src/utils/logger.js` + `redact()` + unit test
- [ ] P3.7 `src/utils/time.js`: UTC ↔ Asia/Ho_Chi_Minh, format hiển thị
- [ ] P3.8 `src/server.js`: Express, helmet, body limit, static `/assets` (Bootstrap từ node_modules), error handler, `/healthz`
- [ ] P3.9 Layout EJS gốc (sidebar, topbar, toast container) — khung trống
- [ ] P3.10 Integration test I1 (migrate từ DB trống, chạy lần 2)
- [ ] P3.11 Báo cáo Phase 3

## Phase 4 — Xác thực admin & Mock adapter
- [ ] P4.1 Hash mật khẩu scrypt (`hashPassword`, `verifyPassword`) + unit test
- [ ] P4.2 `scripts/create-admin.js` (nhập mật khẩu ẩn, ≥ 12 ký tự)
- [ ] P4.3 Session: express-session + express-mysql-session, cookie `zas.sid`, idle timeout, regenerate khi login
- [ ] P4.4 CSRF (csrf-csrf + cookie-parser), token trong `<meta>` cho fetch
- [ ] P4.5 Rate limit login + khóa tài khoản sau 10 lần sai
- [ ] P4.6 Trang `/login`, `/logout`, middleware `requireAuth` (HTML → 302, API → 401)
- [ ] P4.7 `auditService` + ghi `auth.login`, `auth.logout`, `auth.failed`
- [ ] P4.8 `MessagingAdapter` interface + 3 lớp lỗi (`AuthExpired`, `DeliveryRejected`, `DeliveryUncertain`)
- [ ] P4.9 `MockMessagingAdapter` với `MOCK_FAILURE_MODE` + unit test
- [ ] P4.10 `adapters/index.js` chọn adapter (env + setting `real_delivery_enabled`)
- [ ] P4.11 Test HTTP: chưa đăng nhập, thiếu CSRF, brute-force → 429, header CSP
- [ ] P4.12 Báo cáo Phase 4

## Phase 5 — Tích hợp Zalo
- [ ] P5.1 `ZcaMessagingAdapter` (login, loginQR, listGroups, sendGroupText, checkSession) + map lỗi theo fixture Phase 2
- [ ] P5.2 Socket.IO gắn session, room `admin:<id>` và `admins`
- [ ] P5.3 `zaloService.startQrLogin`: 1 phiên QR tại một thời điểm, timeout 3 phút, emit `qr:*`
- [ ] P5.4 Lưu credential mã hóa vào `zalo_account`, bỏ instance ở web, ghi lệnh `reload_session`
- [ ] P5.5 Worker khung tối thiểu: khôi phục phiên khi khởi động, xử lý `worker_commands` (`reload_session`, `disconnect`, `sync_groups`), heartbeat
- [ ] P5.6 Đồng bộ nhóm: upsert `zalo_groups`, đánh dấu `is_present=0` cho nhóm đã rời
- [ ] P5.7 Trang `/zalo` (QR, trạng thái, ngắt kết nối) và `/groups` (danh sách, duyệt/bỏ duyệt)
- [ ] P5.8 Kiểm tra phiên mỗi 10 phút → `expired` khi hết hạn
- [ ] P5.9 Quét: HTML/JSON/log không chứa cookie, imei, userAgent
- [ ] P5.10 👤 Quét QR local, restart cả 2 process, xác nhận không mất phiên
- [ ] P5.11 Báo cáo Phase 5

## Phase 6 — Lập lịch & worker
- [ ] P6.1 `scheduling/nextRun.js` + unit test đầy đủ (viết TRƯỚC worker): neo lịch, không gửi bù, khung giờ tắt/bật/qua đêm
- [ ] P6.2 Repository `group_auto_messages` + `message_jobs`
- [ ] P6.3 Claim job theo lịch: `FOR UPDATE SKIP LOCKED`, bỏ qua khi trễ > grace hoặc ngoài khung giờ
- [ ] P6.4 Send ngoài transaction với timeout; finalize `sent | failed | uncertain`
- [ ] P6.5 Guard trước mỗi lần gửi: emergency stop, trần ngày, khoảng cách tối thiểu, nhóm còn duyệt
- [ ] P6.6 Tự tạm dừng nhóm sau N lỗi liên tiếp; tạm dừng toàn bộ khi `AuthExpired`
- [ ] P6.7 Recovery khi khởi động: `sending` → `uncertain`
- [ ] P6.8 Gửi thử (`kind='manual'`, `pending`) qua worker, giới hạn 1 lần/60s/nhóm
- [ ] P6.9 Graceful shutdown (SIGINT/SIGTERM), `worker_state`
- [ ] P6.10 Cron dọn dẹp 03:00 VN theo `history_retention_days`
- [ ] P6.11 API cấu hình tin: GET/PUT/pause/resume/delete/preview, optimistic lock `version`
- [ ] P6.12 API emergency stop + settings (xác nhận "DUNG", "GUI THAT"), tính lại `next_run_at` khi tắt dừng khẩn cấp
- [ ] P6.13 Integration test I2–I14 với Mock
- [ ] P6.14 Báo cáo Phase 6

## Phase 7 — Dashboard
- [ ] P7.1 Design token: màu chính `#0068FF`, `public/css/app.css`, sidebar responsive (collapse trên mobile)
- [ ] P7.2 Trang Tổng quan: thẻ Zalo / Worker / Đã gửi hôm nay / Lần gửi kế tiếp, bảng 10 job gần nhất
- [ ] P7.3 Trang Nhóm: tìm kiếm, lọc đã duyệt, modal cấu hình tin (đếm ký tự, preview 3 mốc kế tiếp, giờ VN)
- [ ] P7.4 Trang Lịch sử: lọc nhóm/trạng thái/ngày, phân trang, xác nhận job `uncertain`
- [ ] P7.5 Trang Nhật ký (audit) và Cài đặt (khung giờ bật/tắt, giới hạn, gửi thật)
- [ ] P7.6 Nút Dừng khẩn cấp trên topbar + modal xác nhận
- [ ] P7.7 Realtime: web poll DB 3s, emit `status:update`, `job:updated`, `command:done` khi có thay đổi
- [ ] P7.8 Toast, loading state, empty state cho mọi bảng
- [ ] P7.9 JS client tách file (không inline, đạt CSP), hiển thị nội dung qua `textContent`
- [ ] P7.10 Kiểm tra trên 360px, 768px, 1280px
- [ ] P7.11 Báo cáo Phase 7

## Phase 8 — Kiểm thử local
- [ ] P8.1 `npm run test:all` xanh toàn bộ, chạy được cả trong container (`docker compose --profile app run --rm web npm run test:all`) lẫn trực tiếp trên máy
- [ ] P8.1b Chạy thử 1 lần **không Docker** (Node 20.18.1 + MySQL cài trên máy hoặc VM) để chắc code không phụ thuộc Docker
- [ ] P8.2 👤 Mock 2 giờ với 3 nhóm (15/30/60 phút) → đối chiếu lịch sử
- [ ] P8.3 👤 `kill -9` worker giữa chừng → không trùng, không gửi bù
- [ ] P8.4 👤 Đóng trình duyệt 1 giờ → job vẫn chạy
- [ ] P8.5 👤 Gửi thật 1 nhóm thử, chu kỳ 30 phút trong 2 giờ → đối chiếu tin trên Zalo
- [ ] P8.6 👤 Hủy phiên Zalo Web trên điện thoại → app chuyển `expired`, dừng gửi
- [ ] P8.7 Rà soát bảo mật theo SECURITY.md (grep SQL nối chuỗi, `<%-`, log credential)
- [ ] P8.8 Sửa lỗi phát sinh, báo cáo Phase 8

## Phase 9 — Chuẩn bị deploy VPS
- [ ] P9.1 Rà lại DEPLOYMENT.md theo code thực tế (biến env, lệnh, cổng)
- [ ] P9.2 Script tiện ích: `scripts/rotate-key.js` (xoay khóa mã hóa) nếu cần
- [ ] P9.3 👤 Chuẩn bị VPS, domain, MySQL, Nginx, HTTPS
- [ ] P9.4 👤 Deploy theo DEPLOYMENT.md, quét QR trên dashboard VPS
- [ ] P9.5 👤 Chạy checklist §10 DEPLOYMENT.md, cấu hình backup
- [ ] P9.6 Báo cáo Phase 9
