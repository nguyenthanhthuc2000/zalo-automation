# Zalo Auto Sender

Ứng dụng web tự động gửi **tin nhắn text định kỳ** vào các **nhóm Zalo đã duyệt** từ **một** tài khoản Zalo. Mỗi nhóm có nội dung và chu kỳ gửi riêng. Web và worker chạy thành 2 process độc lập dưới PM2, vẫn gửi đúng lịch khi đã đóng trình duyệt.

> ⚠️ Dùng [zca-js](https://github.com/RFS-ADRENO/zca-js), một **API Zalo không chính thức**. Tài khoản có thể bị Zalo hạn chế. Chỉ dùng với tài khoản và nhóm mà bạn có quyền, ở tần suất thấp. Mặc định chạy **mock** (không gửi thật).

**Trạng thái:** Phase 1/9 xong (tài liệu và khung dự án). Xem [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md).

## Công nghệ
Node.js 20.18.1 (ESM) · Express 5 · EJS · Bootstrap 5 · MySQL 8 (mysql2) · zca-js · node-cron · Socket.IO · express-session · PM2

## Chạy local (từ Phase 3 trở đi)
```bash
nvm use                      # 20.18.1
npm ci
cp .env.example .env         # điền DB_* và tạo 3 secret theo hướng dẫn trong file
npm run migrate
npm run user:create
npm run dev                  # web: http://127.0.0.1:3000
npm run dev:worker           # worker (terminal thứ 2)
```

## Scripts
| Lệnh | Mô tả |
|---|---|
| `npm run dev` / `npm run dev:worker` | Web / worker, tự reload khi sửa code |
| `npm start` / `npm run worker` | Chạy production (không watch) |
| `npm run migrate` | Chạy SQL migrations |
| `npm run user:create` | Tạo tài khoản admin |
| `npm run zalo:probe -- <qr\|restore\|groups\|send\|check>` | Kiểm chứng zca-js (Phase 2) |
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
| [TASKS](docs/TASKS.md) | Danh sách task chi tiết theo phase (checkbox) |
