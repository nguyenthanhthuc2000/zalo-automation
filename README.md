# Zalo Auto Sender

Ứng dụng web tự động gửi **tin nhắn text định kỳ** vào các **nhóm Zalo đã duyệt** từ **một** tài khoản Zalo. Mỗi nhóm có nội dung và chu kỳ gửi riêng. Web và worker chạy thành 2 process độc lập dưới PM2, vẫn gửi đúng lịch khi đã đóng trình duyệt.

> ⚠️ Dùng [zca-js](https://github.com/RFS-ADRENO/zca-js), một **API Zalo không chính thức**. Tài khoản có thể bị Zalo hạn chế. Chỉ dùng với tài khoản và nhóm mà bạn có quyền, ở tần suất thấp. Mặc định chạy **mock** (không gửi thật).

**Trạng thái:** Phase 1–7 xong, đã test ở chế độ mock. Chờ kiểm chứng với Zalo thật ([Phase 2](docs/PHASE2_PROBE.md)) và test local (Phase 8).

## Công nghệ
Node.js 20.18.1 (ESM) · Express 5 · EJS · Bootstrap 5 · MySQL 8 (mysql2) · zca-js · node-cron · Socket.IO · express-session · PM2

## Môi trường

| | Local | Production (VPS) |
|---|---|---|
| Cách chạy | **Docker Compose** | **Không Docker**: Node + MySQL + PM2 + Nginx cài trực tiếp |
| MySQL | Container `mysql:8.0` | MySQL 8.0 cài bằng apt |
| Node | Container `node:20.18.1` hoặc nvm trên máy | nvm 20.18.1 |
| Tài liệu | mục dưới đây | [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) |

## Chạy local bằng Docker (từ Phase 3 trở đi)
Yêu cầu: Docker Desktop.
```bash
cp .env.example .env              # điền DB_PASSWORD, DB_ROOT_PASSWORD và 3 secret
cp .env.test.example .env.test    # sửa DB_PASSWORD cho khớp .env

# Cách A — chỉ MySQL trong Docker, Node chạy trên máy (watch nhanh nhất)
docker compose up -d
nvm use && npm ci
npm run migrate && npm run user:create
npm run dev            # http://127.0.0.1:3000
npm run dev:worker     # terminal thứ 2

# Cách B — mọi thứ trong Docker (đúng Node 20.18.1)
docker compose --profile app up
docker compose --profile app run --rm web npm run user:create

# Tùy chọn: Adminer xem DB tại http://127.0.0.1:8080
docker compose --profile tools up -d
```
Các cổng chỉ bind `127.0.0.1`.

## Test nhanh sau khi khởi động
1. Mở http://127.0.0.1:3000 → đăng nhập bằng tài khoản vừa tạo.
2. **Kết nối Zalo** → *Kết nối bằng QR*. Ở chế độ mock, QR là giả và tự xác nhận sau ~5 giây.
3. **Nhóm & tin tự động** → *Đồng bộ nhóm* (mock có 5 nhóm mẫu) → *Duyệt* → *Cấu hình*: nội dung, chu kỳ, giờ bắt đầu → *Lưu*.
4. Bấm ✈ để *Gửi thử*, hoặc chờ tới mốc gửi. Xem kết quả ở **Lịch sử gửi**. Badge trên cùng cập nhật realtime.
5. Thử **Dừng khẩn cấp**, **Cài đặt** (khung giờ, trần ngày…), và tắt/bật lại worker.

**Chuyển sang Zalo thật:** đặt `ZALO_ADAPTER=zca` trong `.env` → `npm run zalo:reset -- --yes` (xóa nhóm/phiên/lịch sử mock, giữ admin & cài đặt) → khởi động lại → quét QR bằng tài khoản phụ → đồng bộ nhóm thật. Lúc này tin **vẫn chỉ giả lập**, cho tới khi bạn vào **Cài đặt → Gửi thật**, gõ `GUI THAT` để bật.
 Xóa sạch DB local: `docker compose down -v`.

## Scripts
| Lệnh | Mô tả |
|---|---|
| `npm run dev` / `npm run dev:worker` | Web / worker, tự reload khi sửa code |
| `npm start` / `npm run worker` | Chạy production (không watch) |
| `npm run migrate` | Chạy SQL migrations |
| `npm run user:create` | Tạo tài khoản admin |
| `npm run zalo:probe -- <qr\|restore\|groups\|send\|check>` | Kiểm chứng zca-js (Phase 2) |
| `npm run zalo:reset -- --yes` | Xóa dữ liệu Zalo (phiên, nhóm, cấu hình tin, lịch sử) — giữ admin & cài đặt |
| `npm test` / `npm run test:integration` | Unit / integration test |
| `npm run pm2:start` | Chạy cả 2 process bằng PM2 |

## Tài liệu
| File | Nội dung |
|---|---|
| [SPEC](docs/SPEC.md) | Đặc tả đã chốt, **đọc trước tiên** |
| [PRD](docs/PRD.md) | User stories, tiêu chí chấp nhận, rủi ro |
| [ARCHITECTURE](docs/ARCHITECTURE.md) | Process, luồng, thuật toán lịch, zca-js API đã xác minh |
| [DATABASE](docs/DATABASE.md) | Schema, DDL, giao dịch khóa job |
| [API](docs/API.md) | Routes, JSON API, sự kiện Socket.IO |
| [SECURITY](docs/SECURITY.md) | Mã hóa, auth, CSRF/XSS/SQLi, bảo vệ tài khoản |
| [DEPLOYMENT](docs/DEPLOYMENT.md) | VPS: Nginx, HTTPS, MySQL, PM2, backup |
| [TESTING](docs/TESTING.md) | Chiến lược test, kịch bản |
| [IMPLEMENTATION_PLAN](docs/IMPLEMENTATION_PLAN.md) | Các phase, prompt cho agent, báo cáo |
| [PHASE2_PROBE](docs/PHASE2_PROBE.md) | Hướng dẫn chạy script kiểm chứng zca-js |
| [TASKS](docs/TASKS.md) | Danh sách task chi tiết theo phase (checkbox) |

## Giấy phép

Phát hành theo [giấy phép MIT](LICENSE): bạn được tự do dùng, sửa, phân phối, kể cả cho mục đích thương mại, miễn là giữ lại thông báo bản quyền và giấy phép. Phần mềm được cung cấp "nguyên trạng", không kèm bảo hành.

Thành phần bên thứ ba giữ giấy phép riêng, ví dụ: [zca-js](https://github.com/RFS-ADRENO/zca-js) (MIT), Bootstrap & Bootstrap Icons (MIT), font Be Vietnam Pro (SIL Open Font License 1.1). Giấy phép MIT của dự án **không** cho phép vượt qua điều khoản sử dụng của Zalo — bạn tự chịu trách nhiệm khi dùng API không chính thức.
