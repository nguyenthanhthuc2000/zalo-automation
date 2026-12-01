# TESTING

- Framework: `node:test` + `node:assert/strict` (có sẵn trong Node 20, không thêm dependency).
- `npm test`: unit test, không cần DB/mạng, chạy nhanh.
- `npm run test:integration`: dùng MySQL thật, database riêng `zalo_auto_sender_test` (cấu hình trong `.env.test`, copy từ `.env.test.example`; trên Docker local DB này được tạo sẵn). Mỗi file test tự migrate + truncate. **Luôn dùng MockMessagingAdapter.**
- Không test nào được gọi Zalo thật. Kiểm thử Zalo thật là thủ công (Phase 2, Phase 8).

## 1. Unit

| Module | Trường hợp |
|---|---|
| `scheduling/nextRun` | `startAt` trong tương lai → trả `startAt`; neo đúng `startAt + k·interval` qua nhiều ngày; không trôi khi gọi liên tiếp; worker ngừng 5 giờ → trả mốc > now (không gửi bù); khung giờ tắt (mặc định) → mốc 02:00 vẫn hợp lệ; bật khung 07–21: mốc 21:30 → nhảy sang mốc đầu tiên ≥ 07:00 hôm sau theo lưới; khung qua đêm 22:00–06:00: mốc 23:00 hợp lệ, 12:00 bị bỏ; chu kỳ 1440 phút có mốc ngoài khung → vòng lặp có giới hạn và cảnh báo; biên 07:00:00 và 21:00:00 (khung tính `[start, end)`); quy đổi UTC↔VN (UTC+7, không DST) |
| `utils/crypto` (AES-GCM) | Mã hóa/giải mã khớp; sửa 1 byte ciphertext/tag/IV → lỗi; sai AAD → lỗi; sai khóa → lỗi; IV khác nhau mỗi lần |
| `utils/crypto` (scrypt) | Hash/verify đúng; sai mật khẩu → false; chuỗi hash hỏng → false (không throw) |
| `utils/logger.redact` | Xóa cookie/imei/userAgent/password ở mọi độ sâu, trong mảng, không phân biệt hoa thường; không làm thay đổi object gốc |
| Validators (zod) | Nội dung rỗng/toàn khoảng trắng/2001 ký tự; chu kỳ < tối thiểu, không nguyên, > 10080; `startAt` sai định dạng |
| Adapter lỗi | Map lỗi zca → `AuthExpired` / `DeliveryRejected` / `DeliveryUncertain` (dùng fixture lỗi lấy từ Phase 2) |
| MockMessagingAdapter | Từng `MOCK_FAILURE_MODE` cho đúng loại lỗi |

## 2. Integration (MySQL + Mock)

| # | Kịch bản | Kỳ vọng |
|---|---|---|
| I1 | Migrate từ DB trống, chạy lại lần 2 | Thành công, idempotent |
| I2 | 2 worker cùng claim 1 nhóm đến hạn (2 kết nối song song) | Đúng 1 job `sending`; worker kia không lấy được gì |
| I3 | INSERT trùng `(group, kind, scheduled_for)` | Vi phạm unique → không gửi lần 2 |
| I4 | Có job `sending` rồi khởi động worker | Job chuyển `uncertain`, không gửi lại |
| I5 | Mock `timeout` | Job `uncertain`, `consecutive_failures` không reset, không retry |
| I6 | Mock `fail` 3 lần liên tiếp | Nhóm bị tạm dừng `too_many_failures` |
| I7 | Mock `auth_expired` | `zalo_account.status=expired`, không gửi job tiếp theo |
| I8 | `emergency_stop=true` giữa tick | Không job mới nào vào `sending` |
| I9 | Đạt `daily_cap` | Dừng tới 00:00 VN hôm sau |
| I10 | Nhóm bị bỏ duyệt / `is_present=0` | Không được claim |
| I11 | Mốc trễ > `late_grace_minutes` | Không gửi; `next_run_at` nhảy tới tương lai |
| I12 | Gửi thử khi khung giờ đang bật và đang ngoài khung | Vẫn gửi; khi emergency stop thì không gửi |
| I13 | Graceful shutdown khi đang gửi | Chờ xong lần gửi, `worker_state=stopped` |
| I14 | Sửa cấu hình với `version` cũ | 409 |

## 3. HTTP (supertest-free: dùng `fetch` tới app chạy trên cổng ngẫu nhiên)

- Chưa đăng nhập → 302 về `/login`; `/api/*` → 401.
- POST thiếu CSRF token → 403.
- Đăng nhập sai 6 lần → 429.
- Response không chứa chuỗi `cookie`, `imei` (quét toàn bộ HTML `/zalo` và `/api/status`).
- Header CSP có mặt; không có `x-powered-by`.
- Tạo/sửa cấu hình tin với dữ liệu sai → 422 kèm thông báo tiếng Việt.

## 4. Kiểm thử thủ công

**Phase 2 (tài khoản & nhóm thử nghiệm — do chủ dự án chạy):** xem checklist trong `docs/IMPLEMENTATION_PLAN.md` Phase 2.

**Phase 8 (local, end-to-end):**
1. Mock: tạo 3 nhóm với chu kỳ 15/30/60 phút (tạm hạ tối thiểu xuống 15) → để chạy 2 giờ → lịch sử đúng số lượng, đúng mốc, không trùng.
2. Kill -9 worker giữa chừng → khởi động lại → không gửi bù, không trùng.
3. Đóng trình duyệt 1 giờ → job vẫn chạy.
4. Gửi thật 1 nhóm thử nghiệm: chu kỳ 30 phút trong 2 giờ → đối chiếu tin trên Zalo với lịch sử.
5. Đăng xuất Zalo trên điện thoại (hủy phiên web) → app chuyển `expired`, dừng gửi.

## 5. Báo cáo mỗi phase
Ghi vào cuối `docs/IMPLEMENTATION_PLAN.md`: lệnh đã chạy, số test pass/fail, giới hạn và vấn đề tồn đọng.
