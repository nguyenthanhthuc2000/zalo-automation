# PRD — Zalo Auto Sender

## 1. Bối cảnh

Chủ dự án quản lý một số nhóm Zalo và cần nhắc/đăng thông báo lặp lại theo chu kỳ, mỗi nhóm một nội dung và nhịp riêng. Làm tay thì dễ quên, sai giờ. Ứng dụng chạy nền trên VPS, vẫn gửi đúng lịch khi đã đóng trình duyệt.

## 2. Người dùng

- **Admin** (1–vài người, cùng quyền): kết nối Zalo, duyệt nhóm, cấu hình tin, theo dõi lịch sử, dừng khẩn cấp.

## 3. User stories & tiêu chí chấp nhận

| ID | Story | Tiêu chí chấp nhận |
|---|---|---|
| US1 | Đăng nhập admin | Sai mật khẩu 5 lần/15 phút → bị chặn tạm. Phiên hết sau 120 phút không thao tác. |
| US2 | Kết nối Zalo bằng QR | Bấm "Kết nối" → QR hiện trên trang trong vài giây; quét xong → trạng thái "Đã kết nối" kèm tên Zalo; QR hết hạn → nút "Tạo QR mới". Cookie không bao giờ xuất hiện ở trình duyệt. |
| US3 | Phiên được giữ khi restart | Restart web + worker → trạng thái vẫn "Đã kết nối", không cần quét lại (trừ khi Zalo hủy phiên). |
| US4 | Đồng bộ nhóm | Bấm "Đồng bộ" → danh sách nhóm (tên, số thành viên) cập nhật. Nhóm mới mặc định **chưa duyệt**. Nhóm đã rời → đánh dấu "Không còn trong nhóm" và tự tạm dừng. |
| US5 | Duyệt nhóm | Chỉ nhóm đã duyệt mới cấu hình/gửi được. Bỏ duyệt → tạm dừng tin của nhóm. Mọi thao tác ghi audit log. |
| US6 | Cấu hình tin cho nhóm | Modal: nội dung (đếm ký tự, tối đa 2000), chu kỳ (phút, ≥ tối thiểu), giờ bắt đầu, bật/tắt. Hiển thị "Lần gửi kế tiếp" theo giờ VN, đã tính khung giờ (nếu bật). |
| US7 | Tạm dừng / tiếp tục / xóa | Tiếp tục → `next_run_at` = mốc kế tiếp trong tương lai (không gửi bù). |
| US8 | Gửi thử | Gửi đúng nội dung hiện tại 1 lần qua worker; vẫn tuân theo dừng khẩn cấp, trần ngày, khoảng cách tối thiểu; **bỏ qua** khung giờ. |
| US9 | Lịch sử gửi | Bảng lọc theo nhóm, trạng thái, khoảng ngày; phân trang; giờ hiển thị VN. Trạng thái `uncertain` nổi bật kèm hướng dẫn "kiểm tra trên Zalo". |
| US10 | Dừng khẩn cấp | 1 nút trên topbar, có xác nhận. Bật → worker không gửi thêm tin nào kể từ lần kiểm tra kế tiếp (≤ 1 lần gửi đang dở). |
| US11 | Trạng thái realtime | Badge Zalo (Đã kết nối / Hết phiên / Mất kết nối) và Worker (Đang chạy / Mất tín hiệu > 30s) tự cập nhật không cần F5. |
| US12 | Cài đặt | Khung giờ gửi (bật/tắt, giờ bắt đầu–kết thúc; mặc định tắt = gửi 24/24), chu kỳ tối thiểu, khoảng cách, trần ngày, ngưỡng lỗi, ngưỡng trễ, "Cho phép gửi thật". |

## 4. Yêu cầu phi chức năng

- Không gửi trùng: mỗi `(nhóm, mốc giờ)` tối đa 1 bản ghi gửi (unique key).
- Worker tự hồi phục sau restart; không gửi dồn.
- Thời gian lưu UTC trong DB, hiển thị Asia/Ho_Chi_Minh.
- Giao diện tiếng Việt, responsive, màu chính `#0068FF`.
- Chạy được trên VPS 1 vCPU / 1 GB RAM.

## 5. Ngoài phạm vi
Xem `docs/SPEC.md` §2.

## 6. Rủi ro

| Rủi ro | Mức | Giảm thiểu |
|---|---|---|
| Zalo khóa / hạn chế tài khoản do dùng API không chính thức | Cao | Tài khoản phụ, chu kỳ tối thiểu, khung giờ, trần ngày, khoảng cách gửi, chỉ nhóm đã duyệt |
| zca-js hỏng khi Zalo cập nhật | Trung bình | Adapter tách biệt; pin version; phát hiện lỗi → tạm dừng, báo trên dashboard |
| Phiên hết hạn ngoài giờ | Trung bình | Tự tạm dừng, badge đỏ; (tùy chọn sau) thông báo |
| Lộ credential | Cao | AES-256-GCM, khóa tách khỏi DB, không log, không gửi về client |
