# ARCHITECTURE — Zalo Auto Sender

## 1. Tổng quan

```
 Trình duyệt (admin)
   │  HTTPS + Socket.IO
   ▼
 Nginx ──► zalo-web  (Express + EJS + Socket.IO)        zalo-worker (node-cron tick)
             │  - UI, auth, CSRF                            │  - giữ instance zca-js DUY NHẤT
             │  - QR login (tạm thời)                       │  - quét lịch, khóa, gửi
             │  - đọc trạng thái, phát realtime             │  - xử lý lệnh từ web
             │                                              │  - ghi heartbeat
             └──────────────►  MySQL 8  ◄───────────────────┘
                         (nguồn sự thật + hàng đợi + kênh lệnh)
```

Hai process **không gọi nhau trực tiếp**. Mọi giao tiếp đi qua MySQL:

| Hướng | Cơ chế |
|---|---|
| Web → Worker | Bảng `worker_commands` (sync nhóm, nạp lại phiên) và `message_jobs` trạng thái `pending` (gửi thử) |
| Worker → Web | Bảng `worker_state` (heartbeat, trạng thái), `zalo_account.status`, `message_jobs` |
| Web → Trình duyệt | Web poll DB mỗi 3 giây, chỉ emit Socket.IO khi trạng thái **thay đổi** |

Chấp nhận độ trễ realtime ~3–5 giây để đổi lấy kiến trúc đơn giản, không cần Redis/IPC.

## 2. Cấu trúc thư mục

```
src/
  server.js                # entry web
  worker.js                # entry worker
  config/                  # đọc & validate env (zod), hằng số
  db/                      # pool mysql2, helper transaction
  routes/                  # khai báo route → controller
  controllers/             # nhận req, validate, gọi service, render
  services/                # nghiệp vụ: auth, zalo, groups, autoMessages, settings, audit, status
  repositories/            # SQL thuần, parameterized, 1 file/bảng
  adapters/
    MessagingAdapter.js    # interface (JSDoc)
    MockMessagingAdapter.js
    ZcaMessagingAdapter.js
    index.js               # chọn adapter theo env + setting
  workers/
    scheduler.js           # vòng tick: claim → send → finalize
    commands.js            # xử lý worker_commands
    recovery.js            # sending → uncertain khi khởi động
    heartbeat.js
  scheduling/
    nextRun.js             # HÀM THUẦN tính mốc kế tiếp (unit test kỹ)
  middleware/              # requireAuth, csrf, rateLimit, errorHandler, locals
  realtime/                # Socket.IO: auth theo session, status broadcaster, QR room
  utils/                   # crypto (AES-GCM, scrypt), time (UTC↔VN), logger + redact
  views/                   # EJS: layouts, partials, pages
public/
  css/app.css
  js/*.js                  # JS client — không inline script (CSP)
migrations/                # 001_*.sql …
scripts/                   # migrate.js, create-admin.js, zalo-probe.js
test/unit/  test/integration/
```

Quy tắc phụ thuộc: `routes → controllers → services → repositories/adapters`. Controller không viết SQL; repository không chứa nghiệp vụ; chỉ `adapters/` được import `zca-js`.

## 3. Adapter

```js
/** @interface MessagingAdapter */
async connectFromCredentials(credentials)   // → { uid, displayName }
async startQrLogin({ onQr, onScanned, onExpired, onDeclined })
                                            // → { credentials, uid, displayName }  (chỉ dùng ở web)
async listGroups()                          // → [{ zaloGroupId, name, totalMembers }]
async sendGroupText(zaloGroupId, text)      // → { messageId }
async checkSession()                        // → true | ném AuthExpiredError
async disconnect()
```

Lỗi được chuẩn hóa thành 3 loại để worker quyết định:

| Lỗi | Ý nghĩa | Worker xử lý |
|---|---|---|
| `AuthExpiredError` | Phiên Zalo không còn hợp lệ | job `failed`, tạm dừng toàn bộ, `zalo_account.status = expired` |
| `DeliveryRejectedError` | Zalo trả lỗi rõ ràng (không vào nhóm, bị chặn…) | job `failed`, `consecutive_failures++` |
| `DeliveryUncertainError` | Timeout / mất kết nối sau khi đã gửi request | job `uncertain`, **không retry** |

`MockMessagingAdapter` mô phỏng đủ 3 loại qua `MOCK_FAILURE_MODE`, có trễ ngẫu nhiên 200–800 ms, ghi nội dung "đã gửi" ra log (không ra mạng).

Chọn adapter (đã hiện thực ở `src/adapters/index.js`):
- **Kết nối** (QR, khôi phục phiên, đồng bộ nhóm) theo `ZALO_ADAPTER` (`mock` | `zca`).
- **Gửi** chỉ dùng zca khi `ZALO_ADAPTER=zca` **và** setting `real_delivery_enabled = true`; ngược lại gửi qua Mock (job ghi `adapter='mock'`). Nhờ vậy có thể quét QR & đồng bộ nhóm thật trong khi tin vẫn chỉ giả lập. Worker đọc lại setting mỗi lần gửi.
- Phân loại lỗi zca hiện dùng heuristic (`classifyZcaError`) — cập nhật theo mã lỗi thật sau Phase 2.

## 4. Luồng chính

### 4.1 Kết nối QR (trong web process)
1. Admin bấm "Kết nối" → `POST /zalo/connect` → service tạo phiên QR, gắn với socket room `admin:<userId>`.
2. Sự kiện `QRCodeGenerated` → emit ảnh QR (base64) vào room. `QRCodeExpired` / `Declined` → emit tương ứng.
3. `GotLoginInfo` trả `{ cookie, imei, userAgent }` → mã hóa AES-256-GCM → lưu `zalo_account` (status `connected`) → **bỏ instance ở web** (không giữ, không listener).
4. Ghi `worker_commands(type='reload_session')`. Worker đăng nhập lại từ credential đã lưu và trở thành process duy nhất dùng phiên.
5. Chỉ 1 phiên QR chạy tại một thời điểm; timeout 3 phút.

> Phase 2 phải xác minh: credential lấy từ QR ở web có dùng được ngay ở worker (cùng máy/IP) không. Trên VPS, **quét QR qua dashboard của chính VPS** để IP đăng nhập và IP gửi trùng nhau.

### 4.2 Vòng tick của worker (mỗi `WORKER_TICK_SECONDS`)
```
recovery (chỉ lúc khởi động): message_jobs 'sending' → 'uncertain'
mỗi tick:
  heartbeat
  xử lý worker_commands pending
  nếu emergency_stop / chưa kết nối / trần ngày → dừng tick
  CLAIM  (transaction ngắn):
    SELECT ... FROM group_auto_messages gam JOIN zalo_groups g
      WHERE gam.is_enabled=1 AND g.is_approved=1 AND g.is_present=1
        AND gam.next_run_at <= NOW(3)
      ORDER BY gam.next_run_at LIMIT 1
      FOR UPDATE SKIP LOCKED
    - nếu trễ > late_grace hoặc (khung giờ đang bật và mốc ngoài khung) → chỉ cập nhật next_run_at (bỏ qua), COMMIT
    - ngược lại: INSERT message_jobs(status='sending', scheduled_for=next_run_at, content_snapshot)
               UPDATE next_run_at = nextRun(...)
               COMMIT
  SEND (ngoài transaction): adapter.sendGroupText với timeout SEND_TIMEOUT_SECONDS
  FINALIZE: cập nhật job → sent | failed | uncertain; cập nhật consecutive_failures / last_sent_at
  chờ min_gap_seconds trước khi claim job tiếp theo trong cùng tick
```
Các job gửi thử (`kind='manual'`, `status='pending'`) được claim tương tự bằng `FOR UPDATE SKIP LOCKED` trên `message_jobs`.

Vì `next_run_at` được đẩy lên **trước** khi gửi và có unique key `(auto_message_id, scheduled_for)`, worker crash ở bất kỳ điểm nào cũng không gây gửi trùng; trường hợp xấu nhất là 1 job `uncertain`.

Trước **mỗi** lần SEND, kiểm tra lại `emergency_stop` (đọc trực tiếp DB).

### 4.3 Thuật toán `nextRun` (hàm thuần, `src/scheduling/nextRun.js`)
Input: `startAt`, `intervalMinutes`, `now`, `window {enabled, start:'HH:mm', end:'HH:mm', tz}`, `after` (mốc vừa xử lý hoặc null).
1. Mốc ứng viên = `startAt + k·interval` nhỏ nhất **> max(after, now)** (nếu `startAt > now` thì là `startAt`).
2. Nếu `window.enabled = false` → bỏ qua bước này (mặc định). Nếu bật: khung tính `[start, end)`, `start > end` nghĩa là khung qua đêm. Mốc nằm ngoài khung giờ (tính theo tz VN) → tăng k cho tới khi vào khung; giới hạn vòng lặp 2 ngày, quá thì trả mốc đầu khung ngày kế tiếp gần nhất khớp lịch, kèm cảnh báo.
3. Trả về Date UTC.

Giữ neo theo `startAt` → không trôi giờ; không có "gửi bù" vì luôn lấy mốc > now.

### 4.4 Gửi thử, đồng bộ nhóm
- Gửi thử: web INSERT `message_jobs(kind='manual', status='pending', scheduled_for=NOW(3))` → worker xử lý.
- Đồng bộ nhóm: web INSERT `worker_commands(type='sync_groups')` → worker gọi `getAllGroups()` rồi `getGroupInfo(ids)` theo lô 50 → upsert `zalo_groups`; nhóm không còn trong danh sách → `is_present=0` và tạm dừng tin.

### 4.5 Kiểm tra phiên
Mỗi 10 phút worker gọi `adapter.checkSession()` (dự kiến `fetchAccountInfo()`; xác nhận ở Phase 2). Lỗi xác thực → `expired` + dừng gửi.

### 4.6 Tắt gọn (graceful shutdown)
SIGINT/SIGTERM → ngừng claim mới → chờ lần gửi đang dở tối đa `SHUTDOWN_GRACE_SECONDS` → `worker_state.status='stopped'` → đóng pool → thoát. PM2 `kill_timeout` = 30s > grace.

## 5. zca-js — method đã xác minh trong v2.4.0

Đã đọc `node_modules/zca-js/dist/*.d.ts` (2026-12-01):

| Dùng cho | Method / kiểu |
|---|---|
| Khởi tạo | `new Zalo({ logging, checkUpdate, selfListen })` |
| QR login | `zalo.loginQR({ userAgent?, language?, qrPath? }, callback)` → `Promise<API>`; sự kiện `LoginQRCallbackEventType`: `QRCodeGenerated(0)` (`data.image`, `actions.retry/abort`), `QRCodeExpired(1)`, `QRCodeScanned(2)` (`display_name`, `avatar`), `QRCodeDeclined(3)`, `GotLoginInfo(4)` (`data.cookie`, `data.imei`, `data.userAgent`) |
| Đăng nhập lại | `zalo.login({ imei, cookie, userAgent, language? })` → `Promise<API>` |
| Thông tin tài khoản | `api.getOwnId()`, `api.fetchAccountInfo()` |
| Nhóm | `api.getAllGroups()` → `{ gridVerMap: { [groupId]: ver } }`; `api.getGroupInfo(id \| id[])` → `{ gridInfoMap: { [id]: { groupId, name, totalMember, … } } }` |
| Gửi | `api.sendMessage(text \| { msg }, threadId, ThreadType.Group)` → `{ message: { msgId } \| null, attachment: [] }` |
| Lỗi | `ZaloApiError { code }` |

Engines: `node >= 18` → tương thích Node 20.18.1. Không dùng gửi ảnh nên không cần `imageMetadataGetter`/`sharp`.

## 6. Dependency phụ — lý do

| Gói | Lý do |
|---|---|
| express-mysql-session | Session store bền (MemoryStore không dùng cho production). `overrides` ép dùng mysql2 chung để tránh bản mysql2 cũ có lỗ hổng |
| csrf-csrf + cookie-parser | CSRF double-submit (csurf đã deprecated) |
| helmet | Security headers + CSP |
| express-rate-limit | Chặn brute-force login |
| zod | Validate env, form, payload |
| bootstrap-icons | Icon, phục vụ từ local (không CDN) |
| @fontsource/be-vietnam-pro | Font Be Vietnam Pro (OFL) cho giao diện tiếng Việt, phục vụ từ local qua `/assets/fonts` — không gọi Google Fonts, giữ CSP `font-src 'self'` |
