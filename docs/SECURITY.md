# SECURITY

## 1. Mô hình đe dọa (tóm tắt)

| Tài sản | Mối đe dọa | Biện pháp chính |
|---|---|---|
| Credential Zalo (cookie/imei/UA) | Lộ DB, lộ log, lộ ra client | AES-256-GCM, khóa trong env, redact log, không gửi về client |
| Tài khoản admin | Brute-force, chiếm session | scrypt, rate limit, khóa tạm, cookie httpOnly/secure, regenerate session |
| Tài khoản Zalo | Bị khóa do gửi bất thường | Chu kỳ tối thiểu, khung giờ, khoảng cách, trần ngày, chỉ nhóm đã duyệt, dừng khẩn cấp |
| Dữ liệu ứng dụng | SQLi, XSS, CSRF | Prepared statement, escape EJS + CSP, csrf-csrf |

## 2. Mã hóa credential Zalo

- Thuật toán: **AES-256-GCM** (`node:crypto`). IV 12 byte ngẫu nhiên cho mỗi lần mã hóa, auth tag 16 byte.
- Khóa: `CREDENTIALS_ENCRYPTION_KEY` (32 byte, base64) trong `.env`. Khởi động sẽ thất bại nếu thiếu khóa hoặc sai độ dài.
- AAD = `zalo_account:1:v<key_version>`, để chặn việc copy ciphertext sang ngữ cảnh khác.
- Plaintext là JSON `{ cookie, imei, userAgent }`; chỉ tồn tại trong bộ nhớ của worker (và web trong lúc QR login).
- Xoay khóa: thêm `CREDENTIALS_KEY_PREVIOUS`, giải mã bằng khóa cũ rồi mã hóa lại bằng khóa mới qua script; tăng `key_version`.
- Backup DB **không** chứa khóa. Lưu khóa riêng (trình quản lý mật khẩu).

## 3. Xác thực admin

- Hash: `crypto.scrypt`, N=2^15, r=8, p=1, salt 16 byte, keylen 64. Lưu dạng `scrypt$32768$8$1$<salt_b64>$<hash_b64>`. So sánh bằng `timingSafeEqual`.
- Tạo admin bằng `npm run user:create` (nhập mật khẩu ẩn, tối thiểu 12 ký tự). Không có trang đăng ký.
- Đăng nhập sai: rate limit 5 lần / 15 phút theo IP+username; sai 10 lần liên tiếp → khóa tài khoản 30 phút. Thông báo lỗi chung chung ("Sai tên đăng nhập hoặc mật khẩu").
- Session: `express-session` + store MySQL; cookie `httpOnly`, `sameSite=lax`, `secure` khi production; tên cookie riêng (`zas.sid`); `req.session.regenerate()` khi đăng nhập; idle timeout `SESSION_IDLE_MINUTES` (rolling).

## 4. Web

- **SQL injection:** chỉ `execute`/`query` với placeholder. Tên cột/sort lấy từ whitelist. Lint/grep trong CI: cấm template string chứa `SELECT|INSERT|UPDATE|DELETE` có `${`.
- **XSS:** EJS chỉ dùng `<%= %>`. `<%- %>` chỉ dùng cho `include` partial. Nội dung tin hiển thị qua `textContent` ở client. CSP qua helmet: `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' wss:; frame-ancestors 'none'; object-src 'none'`. Không inline script/style; Bootstrap phục vụ từ `node_modules` qua `/assets`.
- **CSRF:** `csrf-csrf` (double-submit, cookie `__Host-` khi chạy HTTPS). Token nằm trong `<meta name="csrf-token">` để `fetch` dùng.
- **Headers:** helmet mặc định + HSTS ở Nginx; `x-powered-by` tắt.
- **Body limit:** `express.json({ limit: '16kb' })`, `urlencoded` cũng vậy.
- **Upload ảnh:** multer lưu trong bộ nhớ (≤ 10 MB/ảnh, ≤ 5 ảnh/lần); xác định loại bằng **magic bytes** (JPEG/PNG/WebP), không tin đuôi file hay mimetype; giới hạn kích thước ảnh ≤ 12000 px; lưu với tên ngẫu nhiên `<uuid>.<ext>` trong `ATTACHMENTS_DIR`, tên gốc chỉ để hiển thị; chỉ admin đã đăng nhập xem được (`/api/attachments/:id/file`, `Content-Type` theo loại đã nhận diện, `nosniff`); ảnh chỉ gắn được vào cấu hình nếu do chính người đó tải lên; ảnh không dùng tới bị dọn sau 1 ngày.
- **Socket.IO:** xác thực bằng session; `cors.origin = APP_BASE_URL`; không nhận lệnh ghi qua socket.
- **Bind:** web chỉ listen `127.0.0.1`; ra ngoài qua Nginx.

## 5. Logging

- Logger trung tâm có hàm `redact()`: xóa đệ quy các khóa `cookie|cookies|imei|userAgent|password|token|secret|credentials|authorization|set-cookie`.
- Khởi tạo zca-js với `logging: false`.
- Không log nội dung `req.body` của `/login` hoặc `/api/zalo/*`.
- `zalo_account.last_error`, `message_jobs.error_message` và `audit_logs.details` đều đi qua `redact()` và được cắt còn 500 ký tự.

## 6. Bảo vệ tài khoản Zalo & nền tảng

- Mặc định **mock**. Để gửi thật cần 2 khóa: `ZALO_ADAPTER=zca` (quyền server) **và** setting `real_delivery_enabled` (bật trên UI, gõ xác nhận "GUI THAT", có ghi audit).
- Chỉ gửi vào nhóm `is_approved=1 AND is_present=1`; worker kiểm tra lại ngay trong transaction claim.
- Giới hạn: chu kỳ ≥ 1 phút (CHECK trong DB) và ≥ setting (mặc định 30); khoảng cách ≥ `min_gap_seconds`; trần ngày; khung giờ (tùy chọn, mặc định tắt); không gửi bù.
- Dừng khẩn cấp được kiểm tra trước **mỗi** lần gửi.
- Không retry job `uncertain`; không tự retry job `failed`.
- Không vượt CAPTCHA/xác minh; nếu Zalo yêu cầu xác minh → coi như `expired`, chờ người xử lý.
- Không xoay vòng IP/tài khoản, không ngẫu nhiên hóa nội dung để né lọc spam.

## 7. Vận hành

- `.env` quyền `600`, thuộc user chạy app (không phải root).
- MySQL user riêng, chỉ có quyền trên `zalo_auto_sender.*`; MySQL chỉ bind `127.0.0.1`.
- `npm ci` từ lockfile; `npm audit --omit=dev` trước mỗi lần deploy (hiện tại: 0 lỗ hổng).
- `express-mysql-session` được `overrides` để dùng chung mysql2 3.26.0 (bản mysql2 cũ đi kèm có lỗ hổng GHSA-3f6p-5ww8-9rcr).
