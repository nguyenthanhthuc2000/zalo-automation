# IMPLEMENTATION PLAN

Nguyên tắc:
- Mỗi lần chỉ làm **một phase**.
- Xong phase phải chạy test và ghi báo cáo vào §3 rồi **dừng lại** chờ chủ dự án duyệt.
- Mỗi phase là một (hoặc vài) commit trên nhánh riêng: `phase-N-ten`.

## 1. Các phase

| Phase | Nội dung | Tiêu chí hoàn thành |
|---|---|---|
| **1** ✅ | Tài liệu kỹ thuật + khung dự án (package.json, lockfile, .env.example, PM2 config) | Có đủ docs; `npm ci` chạy được; `npm audit` = 0 lỗ hổng; engines tương thích 20.18.1 |
| **2** | Script `scripts/zalo-probe.js` kiểm chứng zca-js với tài khoản và nhóm thử | Chủ dự án chạy xong checklist Phase 2 và dán kết quả vào §3 |
| **3** | Express + MySQL: config (zod), pool, migrations, `migrate.js`, layout EJS, `/healthz`, logger + redact | `npm run migrate` chạy trên DB trống; I1 pass; server lên `127.0.0.1:3000` |
| **4** | Auth admin (scrypt, session store, CSRF, rate limit, helmet), `create-admin.js`, adapter interface + MockMessagingAdapter, utils crypto | Unit test crypto/redact/mock pass; test HTTP auth/CSRF pass |
| **5** | ZcaMessagingAdapter, QR login qua Socket.IO, lưu credential mã hóa, worker khôi phục phiên, đồng bộ nhóm, duyệt nhóm | Quét QR thành công trên local; restart không mất phiên; đồng bộ ra đúng nhóm; không có credential trong log và HTML |
| **6** | `nextRun`, worker (claim/send/finalize, recovery, heartbeat, commands, graceful shutdown, dọn dẹp), cấu hình tin, gửi thử, dừng khẩn cấp | Toàn bộ unit `nextRun` + I2–I14 pass với Mock |
| **7** | Dashboard hoàn chỉnh: sidebar, thẻ trạng thái, bảng, modal, toast, loading, empty state, realtime | Responsive ≥ 360px; mọi trang có trạng thái rỗng; badge realtime đổi trong ≤ 5 giây |
| **8** | Kiểm thử local end-to-end (mock 2 giờ + gửi thật có kiểm soát) | Checklist Phase 8 trong TESTING.md đạt |
| **9** | Rà soát deploy: chạy thử DEPLOYMENT.md trên VPS staging hoặc review | Checklist §10 DEPLOYMENT.md đạt |

### Checklist Phase 2 (chủ dự án tự chạy — agent không quét QR thay được)
Dùng **tài khoản Zalo phụ** và **1 nhóm thử** do bạn làm trưởng nhóm.
1. `node -v` ra `v20.18.1`; `npm ci` không lỗi.
2. `npm run zalo:probe -- qr` → QR được lưu ra file `tmp/qr.png` → quét bằng điện thoại → script in `uid`, tên hiển thị; credential được lưu **đã mã hóa** vào `tmp/probe-credentials.enc`.
3. `npm run zalo:probe -- restore` → đăng nhập lại từ file đó **trong một process mới** → in `uid`. (Xác nhận mô hình "web lấy QR, worker dùng phiên".)
4. `npm run zalo:probe -- groups` → in danh sách `{ id, name, totalMember }`.
5. `npm run zalo:probe -- send <groupId> "Tin thử nghiệm"` → tin xuất hiện trong nhóm; script in `msgId`.
6. Ghi lại hình dạng lỗi khi: gửi vào groupId sai; gửi sau khi đăng xuất Zalo Web trên điện thoại (phiên bị hủy). Dán `code`/`message` (không dán cookie).
7. Gửi chuỗi 2000 ký tự có emoji và xuống dòng → kiểm tra hiển thị và giới hạn độ dài.
8. Để process `restore` chạy 30 phút, gọi `fetchAccountInfo()` mỗi 5 phút → phiên có bị rớt không?

## 2. Prompt cho AI agent theo từng phase

Dùng nguyên văn, thay `N`:

```
Đọc docs/SPEC.md, docs/ARCHITECTURE.md, docs/DATABASE.md, docs/SECURITY.md và mục Phase N
trong docs/IMPLEMENTATION_PLAN.md. Chỉ làm Phase N, không làm trước phase sau.
- Chỉ dùng dependency đã có trong package.json; nếu buộc phải thêm, dừng lại và hỏi.
- Với zca-js: chỉ dùng method có trong node_modules/zca-js/dist/*.d.ts.
- Viết test theo docs/TESTING.md cho phần vừa làm, chạy test.
- Ghi báo cáo vào §3 IMPLEMENTATION_PLAN.md: đã làm gì, lệnh test + kết quả,
  giới hạn, vấn đề tồn đọng, đề xuất cho phase sau. Sau đó dừng lại.
```

Bổ sung riêng cho từng phase:
- **Phase 2:** "Viết `scripts/zalo-probe.js` với các lệnh con `qr | restore | groups | send | check` đúng checklist Phase 2. Mã hóa credential bằng AES-256-GCM với `CREDENTIALS_ENCRYPTION_KEY`. Không in credential ra màn hình. Bạn không chạy được bước quét QR; viết hướng dẫn để tôi chạy."
- **Phase 6:** "Viết `src/scheduling/nextRun.js` và test của nó TRƯỚC, sau đó mới viết worker."
- **Phase 7:** "Màu chính #0068FF, Bootstrap 5 từ node_modules, không inline script/style, toàn bộ chữ tiếng Việt."

## 3. Báo cáo các phase

### Phase 1 — Tài liệu & khung dự án (2026-12-01)

**Đã làm**
- Chốt phạm vi: 1 tài khoản Zalo; mỗi nhóm 1 tin text với chu kỳ riêng; không gửi ảnh.
- Chốt 11 quyết định nghiệp vụ (SPEC §3): chu kỳ tối thiểu 30 phút, khung giờ tùy chỉnh (mặc định không giới hạn), không gửi bù, cách nhau 20 giây, trần 200 tin/ngày, tự tạm dừng sau 3 lần lỗi.
- Viết docs: SPEC, PRD, ARCHITECTURE, DATABASE, API, SECURITY, DEPLOYMENT, TESTING, IMPLEMENTATION_PLAN.
- Cấu hình dự án: package.json (pin chính xác), package-lock.json, .nvmrc, .gitignore, .env.example, ecosystem.config.cjs.
- Đã xác minh API zca-js 2.4.0 từ file `.d.ts`: `loginQR`, `login`, `getAllGroups`, `getGroupInfo`, `sendMessage`, `fetchAccountInfo`, `ThreadType.Group`, `ZaloApiError`.

**Kết quả kiểm tra**
- `npm ci`: OK, 141 gói. `npm audit --omit=dev`: **0 lỗ hổng**. Đã ép `express-mysql-session` dùng mysql2 3.26.0 qua `overrides` để vá GHSA-3f6p-5ww8-9rcr.
- Đã đối chiếu `engines.node` của toàn bộ 141 gói với Node 20.18.1: không vi phạm.
- `import('zca-js')` và `import('express-mysql-session')` load thành công.

**Giới hạn và vấn đề tồn đọng**
- Lockfile được tạo bằng Node 22 / npm 10.9 trong môi trường build. Khi chạy trên Node 20.18.1 (npm 10.8), nên chạy `npm ci` để xác nhận lại. Không có gói native nên rủi ro thấp.
- Chưa có MySQL trong môi trường build nên DDL chưa được chạy thử; sẽ kiểm ở Phase 3 (I1).
- Chưa kiểm chứng zca-js với tài khoản thật (Phase 2): QR từ process này có dùng được ở process khác không, độ bền phiên, mã lỗi khi hết phiên, giới hạn độ dài tin.
- Rủi ro nền tảng: zca-js là API không chính thức nên tài khoản có thể bị hạn chế.

### Phase 2 — Kiểm chứng zca-js (2026-12-01, phần code xong — chờ chạy thật)

**Đã làm**
- `src/utils/crypto.js`: AES-256-GCM (IV 12 byte ngẫu nhiên, tag 16 byte, AAD theo ngữ cảnh + key version), `parseKey` kiểm tra khóa 32 byte, envelope JSON cho file. Lỗi giải mã gộp thành `DecryptError` để không lộ nguyên nhân.
- `src/utils/redact.js`: `redact()` che khóa nhạy cảm đệ quy (có xử lý vòng tham chiếu), `redactString()` che cookie/token trong chuỗi lỗi, `safeErrorMessage()` cắt còn ≤ 500 ký tự. Sẽ dùng lại cho logger ở Phase 3.
- `scripts/zalo-probe.js` gồm các lệnh `qr | restore | groups [--json] | send <id> --text|--file --yes | check`.
  - Chỉ dùng method đã xác minh: `loginQR`, `login`, `getOwnId`, `fetchAccountInfo`, `getAllGroups`, `getGroupInfo` (lô 50, nghỉ 1 giây giữa các lô), `sendMessage(..., ThreadType.Group)`.
  - Khởi tạo `Zalo` với `logging:false, checkUpdate:false, selfListen:false`, không bật listener.
  - Credential lưu mã hóa tại `tmp/probe-credentials.enc` (quyền 600), không bao giờ in ra màn hình.
  - Lệnh gửi bắt buộc `--yes`; kiểm tra khóa mã hóa trước khi hiện QR.
- `docs/PHASE2_PROBE.md`: checklist 9 bước + mẫu báo cáo.
- Script test npm đổi sang `node --test test/unit/*.test.js` để chạy được cả trên Node 20 lẫn 22.

**Kết quả kiểm tra (môi trường build, chạy bằng Node v20.18.1)**
- `npm ci` OK; `npm test`: **15/15 pass** (crypto 10, redact 5).
- Smoke test script: `--help`; thiếu credential; thiếu `--yes`; groupId sai định dạng; thiếu khóa; file credential hỏng → đều báo lỗi đúng, exit code ≠ 0.
- Dùng credential giả → zca-js trả `ZcaApiError: "Đăng nhập thất bại"`, script exit 2 với hướng dẫn chạy lại `qr`.
- `qr`: kết nối được tới Zalo, sinh `tmp/qr.png` (PNG 399×399). Chưa quét vì không có tài khoản.

**Chưa xác minh (cần P2.8 — chủ dự án chạy)**
- Credential lấy từ QR có dùng lại được ở process khác không (bước 3).
- Hình dạng lỗi khi gửi sai nhóm hoặc khi phiên hết hạn (6a/6b), dùng để map vào `AuthExpired` / `DeliveryRejected` / `DeliveryUncertain`.
- Giới hạn độ dài tin thực tế (bước 7).
- Độ bền phiên và việc mở Zalo Web có đá phiên của script ra không (bước 8–9).

**Ghi chú**
- QR của zca-js hết hạn sau ~100 giây; script tự tạo lại tối đa 3 lần.
- Từ chối trên điện thoại → `abort` → exit 2.

### Phase 3–7 — App hoàn chỉnh chạy được ở chế độ mock (2026-12-01)

Theo yêu cầu "làm tất cả rồi khởi động để test", Phase 3–7 được làm liền một lượt trên nhánh `feature/mvp`.

**Đã làm**
- **Phase 3:** config bằng zod (fail sớm khi thiếu secret), pool mysql2 (UTC), `migrations/001_init.sql` + `npm run migrate` (chạy lại không lỗi), logger JSON có redact, tiện ích giờ VN, Express 5 + helmet/CSP + static Bootstrap từ node_modules.
- **Phase 4:** scrypt, `npm run user:create` (nhập ẩn, `--reset`), session MySQL (`zas.sid`, idle 120 phút, regenerate khi đăng nhập), CSRF double-submit, rate limit đăng nhập + khóa tài khoản sau 10 lần sai, audit log, Mock adapter (none/fail/timeout/auth_expired/random).
- **Phase 5:** ZcaMessagingAdapter (QR, khôi phục phiên, nhóm, gửi, kiểm tra phiên, phân loại lỗi), QR qua Socket.IO (room riêng từng admin), lưu credential AES-256-GCM, worker nạp phiên qua `worker_commands`, đồng bộ/duyệt nhóm.
- **Phase 6:** `nextRun` (neo lịch, không gửi bù, khung giờ tắt/bật/qua đêm), worker (claim `FOR UPDATE SKIP LOCKED` → gửi ngoài transaction → finalize), recovery `sending → uncertain`, guard (dừng khẩn cấp trước MỖI lần gửi, trần ngày, khoảng cách, phiên), tự tạm dừng sau N lỗi, gửi thử qua worker (giới hạn 60 giây), graceful shutdown, dọn dữ liệu 03:00, API cấu hình tin (optimistic lock), dừng khẩn cấp/cài đặt (tính lại lịch).
- **Phase 7:** dashboard tiếng Việt (sidebar responsive, thẻ trạng thái, bảng, modal, toast, loading, empty state), realtime (web poll DB 3 giây → Socket.IO), JS client tách file, dựng DOM bằng `textContent`, đạt CSP không inline.

**Kết quả kiểm tra (Node v20.18.1 + MySQL 8.0.46, không Docker)**
- `npm test`: **35/35** (crypto, redact, nextRun, password, time).
- `npm run test:integration`: **22/22**:
  - I1 migrate idempotent; I2 hai worker claim song song chỉ ra 1 job; I3 chống trùng mốc; I4 recovery; I5 timeout → uncertain, không retry; I6 tự tạm dừng sau 3 lỗi; I7 hết phiên; I8 dừng khẩn cấp giữa chừng; I9 trần ngày; I10 nhóm chưa duyệt/đã rời; I11 trễ → bỏ qua, không gửi bù; khung giờ; I12 gửi thử; khoảng cách tối thiểu.
  - HTTP: 302/401 khi chưa đăng nhập, CSP, sai/đúng mật khẩu, thiếu CSRF → 403, validate 422 tiếng Việt, version cũ → 409, HTML/JSON không chứa credential.
- Chạy thật web + worker (mock): đăng nhập → kết nối QR mock → đồng bộ 5 nhóm → duyệt → cấu hình → gửi thử → gửi theo lịch (giữ khoảng cách 20 giây, mốc kế tiếp đúng lưới) → dừng khẩn cấp chặn gửi → tắt thì gửi tiếp → SIGTERM worker tắt gọn → job `sending` giả lập thành `uncertain` khi khởi động lại.
- Kiểm thử UI bằng trình duyệt headless (công cụ kiểm thử ngoài dự án, không thêm vào dependency): 7 trang desktop + mobile 390 px, luồng QR → cài đặt → dừng khẩn cấp → modal cấu hình (gồm hiện lỗi validate). Không có lỗi JS hay vi phạm CSP.
- `npm audit --omit=dev`: 0 lỗ hổng.

**Giới hạn và vấn đề tồn đọng**
- **Chưa chạy với Zalo thật.** `classifyZcaError` đang nhận diện lỗi "hết phiên" bằng heuristic. Cần kết quả Phase 2 (bước 6b) để thay bằng mã lỗi thật.
- `docker-compose.yml` chưa được chạy trong môi trường build (không có Docker). Code đã chạy được trực tiếp với MySQL 8.0 + Node 20.18.1.
- Thêm biến `DB_ALLOW_PUBLIC_KEY_RETRIEVAL`: mysql2 3.26 yêu cầu biến này khi kết nối MySQL 8 qua TCP không có TLS.
- Thêm cột `message_jobs.review_outcome` để lưu kết quả admin xác nhận job "không chắc chắn".
- Giờ bắt đầu được chọn theo phút; nếu phút đó vừa trôi qua dưới 60 giây thì vẫn tính là mốc đầu tiên.

### Bổ sung sau MVP — chu kỳ 1 phút & ảnh đính kèm (2026-12-01)
- Chu kỳ tối thiểu có thể đặt xuống **1 phút**. Sàn cứng 1 phút được chặn ở DB (CHECK) và validator; mặc định vẫn 30 phút.
- **Ảnh đính kèm:** tối đa 5 ảnh JPG/PNG/WebP mỗi tin.
  - Kiểm tra loại file bằng magic bytes và đọc kích thước ảnh bằng code riêng `src/utils/image.js`, không thêm thư viện.
  - Upload qua multer, lưu file với tên UUID, ghi snapshot danh sách ảnh vào job.
  - Gửi bằng `sendMessage({ msg, attachments: [{ data, filename, metadata }] })`, dữ liệu ảnh đưa thẳng từ bộ nhớ nên không cần `sharp`/`imageMetadataGetter`.
  - 1 ảnh: chữ thành chú thích của ảnh. Nhiều ảnh: zca-js gửi thành nhiều lần, nên lỗi giữa chừng được tính là `uncertain`.
  - Thiếu file ảnh khi gửi → job `failed ATTACHMENT_MISSING`, không gửi gì.
  - Ảnh tải lên mà không dùng tới được dọn sau 1 ngày.
- UI:
  - Khung soạn tin có ô chọn ảnh, ảnh thu nhỏ, nút bỏ ảnh và phần xem trước ảnh trong bong bóng.
  - Danh sách nhóm hiện ảnh đầu tiên và số ảnh.
  - Dòng thời gian "Sắp gửi" hiện ảnh.
  - Lịch sử gửi ghi "kèm N ảnh".
- Test: unit **38/38**, integration **28/28** (Node 20.18.1 + MySQL 8). Các ca mới:
  - Chu kỳ 1 phút.
  - Snapshot ảnh, mock nhận đủ ảnh.
  - Thiếu file ảnh.
  - Chặn ảnh của người khác, chặn quá 5 ảnh.
  - Dọn ảnh mồ côi.
  - Upload PNG thật và file giả mạo.
  - Xem ảnh khi chưa đăng nhập → 401.
- Chưa kiểm chứng: gửi ảnh qua Zalo thật — cần test với tài khoản phụ.

### Bổ sung — tự thu hồi tin trước đó (2026-12-01)
- Mỗi nhóm có công tắc *"Thu hồi tin trước đó khi gửi tin mới"*. Cấu hình mới bật sẵn công tắc này.
- **Khi nào thu hồi:** chỉ sau khi tin mới **gửi thành công**. Worker thu hồi tin `sent` gần nhất trong cùng nhóm, cùng adapter, chưa từng thu hồi. Lỗi thu hồi không ảnh hưởng trạng thái tin mới.
- **zca-js:**
  - Gửi xong lưu toàn bộ `msgId`.
  - Gọi `getCloudMessage(groupId)` ngay sau khi gửi để lấy `cliMsgId` (chưa thấy thì thử lại sau 2 giây). Lúc thu hồi, nếu vẫn thiếu thì tra lại tối đa 4 trang (200 tin gần nhất).
  - Bản đầu dùng `getGroupChatHistory`. Test thật báo "Không tìm thấy tin trong lịch sử nhóm", vì zca-js đã đánh dấu API này ngừng dùng do Zalo gỡ endpoint `/api/group/history`. Đã chuyển sang `getCloudMessage` và hiện rõ lỗi đọc tin thay vì bỏ qua.
  - Thu hồi bằng `api.undo({ msgId, cliMsgId }, groupId, ThreadType.Group)`.
- Lịch sử gửi hiển thị "Đã thu hồi HH:mm", "Thu hồi một phần" hoặc "Thu hồi lỗi" (di chuột để xem lý do).
- Test: unit **44/44** (thêm 6 test adapter zca với api giả), integration **31/31** (thu hồi thành công liên tiếp, tắt thu hồi, gửi mới lỗi thì không thu hồi, thu hồi lỗi được ghi nhận).
- **Chưa kiểm chứng với Zalo thật:**
  - Giới hạn thời gian thu hồi của Zalo.
  - Có tìm thấy tin qua `getCloudMessage` ở nhóm đông tin không.
  - Mã lỗi khi quá hạn thu hồi.
