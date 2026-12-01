# SPEC — Zalo Auto Sender (bản đã chốt)

> Đây là đặc tả gốc. Mọi phase và mọi prompt cho AI agent đều phải đọc file này trước.
> Khi có mâu thuẫn giữa các tài liệu, file này thắng.

## 1. Mục tiêu

Ứng dụng web độc lập (không tích hợp Laravel) giúp **một** tài khoản Zalo cá nhân tự động gửi **tin nhắn text** vào các **nhóm Zalo đã được duyệt**. **Mỗi nhóm có một nội dung riêng và chu kỳ gửi riêng** (ví dụ nhóm A: 60 phút/lần; nhóm B: 180 phút/lần).

Phát triển và kiểm thử trên máy local, sau đó triển khai lên VPS. Không tự động deploy.

## 2. Phạm vi

### Có
- Đăng nhập admin (tài khoản tạo bằng CLI, không có trang đăng ký).
- Kết nối **1** tài khoản Zalo bằng QR, khôi phục phiên đã mã hóa sau khi restart.
- Đồng bộ danh sách nhóm; admin **duyệt** từng nhóm trước khi được cấu hình gửi.
- Mỗi nhóm: 1 cấu hình tin tự động gồm nội dung text và/hoặc **tối đa 5 ảnh** (JPG/PNG/WebP, ≤ 10 MB/ảnh), chu kỳ (phút), giờ bắt đầu, bật/tạm dừng.
- Tùy chọn theo nhóm: **tự thu hồi tin trước đó** khi tin mới gửi thành công (nhóm chỉ còn tin mới nhất).
- Gửi thử ngay 1 lần ("Gửi thử") — đi qua worker, không gửi trực tiếp từ web.
- Lịch sử gửi, nhật ký thao tác (audit log), cài đặt hệ thống, **dừng khẩn cấp**.
- Trạng thái kết nối Zalo và worker hiển thị realtime.
- Mock mode mặc định.

### Không (đã loại khỏi spec gốc)
- File đính kèm không phải ảnh (PDF, video…), GIF.
- Nhiều tài khoản Zalo.
- Template dùng chung, lịch one-time / daily / weekly theo giờ cố định.
- Gửi tin cho cá nhân (chỉ gửi vào nhóm).
- Nhận / trả lời tin nhắn (không bật listener).

## 3. Quyết định nghiệp vụ đã chốt

| # | Chủ đề | Quyết định | Có thể đổi ở |
|---|---|---|---|
| D1 | Đơn vị chu kỳ | Phút. Tối thiểu mặc định **30**, có thể hạ tới **1 phút** trong Cài đặt (sàn cứng 1, DB CHECK) | Cài đặt |
| D2 | Khung giờ gửi | Mặc định **không giới hạn** (gửi 24/24). Admin tự bật và đặt giờ bắt đầu–kết thúc theo Asia/Ho_Chi_Minh; hỗ trợ khung qua đêm (vd 22:00–06:00). Khi bật: mốc ngoài khung → bỏ qua, chờ mốc kế tiếp trong khung | Cài đặt |
| D3 | Mốc bắt đầu | Admin chọn `start_at`, mặc định = phút kế tiếp. Lịch neo: `start_at + k × interval` | Form cấu hình nhóm |
| D4 | Worker ngừng chạy / trễ | Trễ > **5 phút** so với mốc → **bỏ qua, không gửi bù**, nhảy tới mốc kế tiếp trong tương lai | Cài đặt |
| D5 | Khoảng cách giữa 2 lần gửi (toàn tài khoản) | ≥ **20 giây** | Cài đặt |
| D6 | Trần mỗi ngày (toàn tài khoản, theo ngày VN) | **200** tin; chạm trần → dừng gửi tới 00:00 hôm sau | Cài đặt |
| D7 | Lỗi liên tiếp | Nhóm lỗi **3** lần liên tiếp → tự tạm dừng nhóm đó | Cài đặt |
| D8 | Gửi không chắc chắn | Timeout / mất kết nối sau khi đã gọi API → `uncertain`, **không retry tự động** | — |
| D9 | Phiên Zalo hết hạn | Tạm dừng toàn bộ gửi, trạng thái `expired`, cần quét QR lại | — |
| D10 | Sửa nội dung / chu kỳ khi đang chạy | Áp dụng từ lần gửi kế tiếp; đổi chu kỳ hoặc `start_at` thì tính lại `next_run_at` | — |
| D11 | Độ dài nội dung | 1–2000 ký tự (sẽ xác nhận giới hạn thực tế ở Phase 2) | — |

## 4. Công nghệ

Bắt buộc: Node.js **20.18.1**, ES Modules, Express, EJS, Bootstrap 5, MySQL **8.0+**, mysql2, zca-js, node-cron, Socket.IO, express-session, PM2, npm.

Thư viện phụ được phép (đã pin trong `package.json`): `express-mysql-session`, `csrf-csrf`, `cookie-parser`, `helmet`, `express-rate-limit`, `zod`, `bootstrap-icons`.

Dùng sẵn trong Node, **không thêm dependency**: hash mật khẩu bằng `crypto.scrypt`, mã hóa bằng `crypto` AES-256-GCM, test bằng `node:test`, nạp `.env` bằng `node --env-file`.

Môi trường: **local dùng Docker Compose** (MySQL 8.0 + Node 20.18.1 trong container, `docker-compose.yml`); **production không dùng Docker** (Node + MySQL + PM2 cài trực tiếp trên VPS). Vì vậy code **không được phụ thuộc Docker**: không hardcode hostname `mysql`, mọi cấu hình đi qua biến môi trường; mọi script phải chạy được cả trong container lẫn trực tiếp trên máy.

Cấm: Laravel, React, TypeScript, PostgreSQL, Redis, Prisma, Electron, Playwright, Selenium. Không thêm dependency khác nếu chưa ghi lý do vào `docs/ARCHITECTURE.md`.

## 5. Quy tắc với zca-js

- zca-js là **API không chính thức** (reverse-engineered). Tài khoản có thể bị Zalo hạn chế/khóa; thư viện có thể hỏng khi Zalo thay đổi. Chỉ dùng tài khoản và nhóm mà chủ dự án có quyền, tần suất thấp.
- Chỉ dùng method có thật trong bản đã cài (`node_modules/zca-js/dist/*.d.ts`). Không bịa method. Danh sách đã xác minh ở `docs/ARCHITECTURE.md` §5.
- Khởi tạo với `{ logging: false, checkUpdate: false, selfListen: false }`. **Không** gọi `api.listener.start()`.
- Không vượt CAPTCHA, không xoay vòng tài khoản/IP, không giả lập hành vi người để né phát hiện.

## 6. Các phase

Xem `docs/IMPLEMENTATION_PLAN.md`. Làm từng phase, báo kết quả test, giới hạn và vấn đề tồn đọng trước khi sang phase tiếp theo.
