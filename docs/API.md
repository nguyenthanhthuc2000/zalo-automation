# API — Routes & Socket.IO

Ứng dụng render server-side (EJS). Các route `/api/*` trả JSON cho modal, bảng và toast.

Quy ước:
- Mọi route trừ `/login`, `/healthz` và `/assets/*` đều cần đăng nhập (`requireAuth`).
- Mọi request thay đổi dữ liệu (POST/PUT/PATCH/DELETE) cần CSRF token: field `_csrf` trong form, hoặc header `X-CSRF-Token` với `fetch`.
- Body được validate bằng zod. Lỗi validate trả 422 kèm `{ errors: { field: "thông báo tiếng Việt" } }`.
- JSON lỗi chuẩn: `{ error: { code, message } }`. Không trả stack trace ở production.
- Thời gian trong JSON: ISO-8601 UTC (`...Z`). Client hiển thị theo Asia/Ho_Chi_Minh.

## 0. Ảnh đính kèm
| Method | Path | Body | Kết quả |
|---|---|---|---|
| POST | `/api/attachments` | multipart `files` (≤ 5 ảnh JPG/PNG/WebP, ≤ 10 MB) | 201 `{ items: [{ id, originalName, width, height, size, url }] }`; 422 nếu không phải ảnh; 413 nếu quá lớn |
| GET | `/api/attachments/:id/file` | — | Ảnh (chỉ khi đã đăng nhập) |
| GET | `/api/jobs/:id/attachments/:index` | — | Ảnh thứ `index` (0–4) của một lần gửi, theo snapshot — dùng cho Lịch sử |

`PUT /api/groups/:id/auto-message` nhận thêm `attachmentIds: number[]` (thứ tự = thứ tự gửi). Nội dung chữ được để trống nếu có ít nhất 1 ảnh.

## 1. Trang (HTML)

| Method | Path | Mô tả |
|---|---|---|
| GET | `/login` | Form đăng nhập |
| POST | `/login` | Đăng nhập (rate limit 5 lần / 15 phút / IP + username) |
| POST | `/logout` | Đăng xuất, hủy session |
| GET | `/` | Tổng quan: thẻ trạng thái Zalo/Worker, số tin gửi hôm nay / trần, 5 lần gửi sắp tới, 10 job gần nhất |
| GET | `/zalo` | Kết nối Zalo: trạng thái, tên tài khoản, nút Kết nối / Ngắt |
| GET | `/groups` | Danh sách nhóm + cấu hình tin của từng nhóm |
| GET | `/history` | Lịch sử gửi. Query: `group`, `status`, `from`, `to`, `page` |
| GET | `/audit` | Nhật ký thao tác. Query: `action`, `from`, `to`, `page` |
| GET | `/settings` | Cài đặt hệ thống |
| GET | `/healthz` | `{ ok: true }` — không lộ thông tin nội bộ |

## 2. JSON API

### Zalo
| Method | Path | Body | Kết quả |
|---|---|---|---|
| POST | `/api/zalo/connect` | — | 202. Bắt đầu phiên QR; QR gửi qua Socket.IO. 409 nếu đang có phiên QR khác |
| POST | `/api/zalo/connect/cancel` | — | 200 |
| POST | `/api/zalo/disconnect` | — | 200. Xóa credential, tạm dừng gửi, ghi lệnh `disconnect` cho worker |

### Nhóm
| Method | Path | Body | Kết quả |
|---|---|---|---|
| GET | `/api/groups` | query `q`, `approved` | Danh sách nhóm kèm cấu hình tin |
| POST | `/api/groups/sync` | — | 202 `{ commandId }`; kết quả đẩy qua `command:done` |
| POST | `/api/groups/:id/approve` | — | 200 |
| POST | `/api/groups/:id/unapprove` | — | 200; tin của nhóm bị tạm dừng (`group_unapproved`) |

### Tin tự động (mỗi nhóm 1 bản ghi)
| Method | Path | Body | Kết quả |
|---|---|---|---|
| GET | `/api/groups/:id/auto-message` | — | Cấu hình hiện tại + `nextRunPreview` (3 mốc kế tiếp) |
| PUT | `/api/groups/:id/auto-message` | `{ content, intervalMinutes, startAt, enabled, version? }` | 200. Tạo hoặc cập nhật. 409 nếu `version` lệch (người khác vừa sửa) |
| POST | `/api/groups/:id/auto-message/pause` | — | 200 |
| POST | `/api/groups/:id/auto-message/resume` | — | 200; `next_run_at` = mốc kế tiếp > now |
| DELETE | `/api/groups/:id/auto-message` | — | 200 |
| POST | `/api/groups/:id/auto-message/preview` | `{ intervalMinutes, startAt }` | 3 mốc kế tiếp (không lưu) |
| POST | `/api/groups/:id/test-send` | — | 202 `{ jobId }`; giới hạn 1 lần / 60 giây / nhóm |

Ràng buộc validate: `content` dài 1–2000 ký tự sau khi trim; `intervalMinutes` là số nguyên ≥ `min_interval_minutes` (sàn 15) và ≤ 10080 (7 ngày); `startAt` là ISO hợp lệ; nhóm phải đã duyệt và còn hiện diện.

### Lịch sử & job
| Method | Path | Body | Kết quả |
|---|---|---|---|
| GET | `/api/jobs` | query như `/history` | Phân trang `{ items, page, total }` |
| POST | `/api/jobs/:id/review` | `{ outcome: 'confirmed_sent' \| 'confirmed_not_sent' }` | 200. Chỉ dành cho job `uncertain`: ghi nhận đã kiểm tra trên Zalo. **Không gửi lại** |

### Hệ thống
| Method | Path | Body | Kết quả |
|---|---|---|---|
| GET | `/api/dashboard` | — | Dữ liệu trang tổng quan |
| POST | `/api/settings/real-delivery` | `{ enabled, confirm: "GUI THAT" }` | Bật/tắt gửi thật (chỉ khi `ZALO_ADAPTER=zca`) |
| GET | `/api/status` | — | `{ zalo, worker, emergencyStop, realDelivery, sentToday, dailyCap }` |
| POST | `/api/emergency-stop` | `{ enabled: boolean, confirm: "DUNG" }` | 200. Khi tắt dừng khẩn cấp, `next_run_at` của mọi nhóm được tính lại > now |
| PUT | `/api/settings` | các key cho phép | 200. Bật `real_delivery_enabled` yêu cầu `confirm: "GUI THAT"` và `ZALO_ADAPTER=zca` |

## 3. Socket.IO

Kết nối dùng chung `express-session`; socket chưa đăng nhập bị từ chối ở middleware. Mỗi admin join room `admin:<userId>`; mọi admin join room `admins`.

| Sự kiện (server → client) | Room | Payload |
|---|---|---|
| `status:update` | admins | `{ zalo: {status, displayName}, worker: {status, heartbeatAgeSec, adapter, message}, emergencyStop, sentToday, dailyCap }` — chỉ phát khi có thay đổi |
| `qr:generated` | admin:<id> | `{ image }` (data URL PNG) |
| `qr:scanned` | admin:<id> | `{ displayName }` |
| `qr:expired` | admin:<id> | `{}` — đang tạo QR mới |
| `qr:cancelled` | admin:<id> | `{ message }` — hủy / hết 3 phút / từ chối trên điện thoại |
| `qr:success` | admin:<id> | `{ displayName }` |
| `qr:error` | admin:<id> | `{ message }` (đã lọc) |
| `job:updated` | admins | `{ id, groupId, status, finishedAt }` |
| `command:done` | admins | `{ id, type, status, summary }` |

Client không gửi sự kiện nào làm thay đổi dữ liệu qua socket; mọi thao tác đi qua HTTP có CSRF.

**Không payload nào chứa cookie, imei, userAgent hay credential.**
