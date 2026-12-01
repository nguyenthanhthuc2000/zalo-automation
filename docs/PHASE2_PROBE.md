# Phase 2 — Hướng dẫn chạy script kiểm chứng zca-js

Mục tiêu: xác nhận trên **tài khoản Zalo phụ** và **1 nhóm thử nghiệm** (do bạn làm trưởng nhóm) rằng:

1. Đăng nhập QR được.
2. Credential lấy từ QR **dùng lại được ở một process khác**. Đây là nền tảng của mô hình "web lấy QR, worker gửi tin".
3. Lấy được danh sách nhóm và gửi được tin text.
4. Biết hình dạng lỗi khi phiên hết hạn hoặc khi gửi sai nhóm.
5. Biết phiên sống được bao lâu.

> ⚠️ Đây là gửi **thật**. Chỉ dùng tài khoản phụ và nhóm thử. Không gửi dồn.

## 0. Chuẩn bị (chạy trên máy, không cần Docker/MySQL)

```bash
nvm install 20.18.1 && nvm use     # đọc từ .nvmrc
npm ci
cp .env.example .env               # nếu chưa có
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
# → dán vào CREDENTIALS_ENCRYPTION_KEY= trong .env
```

Script chỉ cần `CREDENTIALS_ENCRYPTION_KEY` (và tùy chọn `CREDENTIALS_KEY_VERSION`). Mọi file sinh ra nằm trong `tmp/`, đã được git bỏ qua.

<details><summary>Chạy bằng Docker thay vì nvm</summary>

```bash
docker compose --profile app run --rm --no-deps install
docker compose --profile app run --rm --no-deps web node --env-file=.env scripts/zalo-probe.js qr
# các lệnh khác: thay "qr" bằng restore / groups / send ... / check ...
```
</details>

## 1. Checklist — chạy lần lượt và ghi kết quả

| # | Lệnh | Kỳ vọng | Ghi lại |
|---|---|---|---|
| 1 | `node -v` | `v20.18.1` | |
| 2 | `npm run zalo:probe -- qr` | Mở `tmp/qr.png`, quét bằng Zalo trên điện thoại, bấm xác nhận → `✔ Đăng nhập QR thành công: { ownId, displayName }` | Có lỗi gì không |
| 3 | `npm run zalo:probe -- restore` | `✔ Khôi phục phiên thành công` (đây là process mới) | Thời gian đăng nhập (ms) |
| 4 | `npm run zalo:probe -- groups --json` | Bảng nhóm `{ id, name, totalMember }`; file `tmp/groups.json` | Số nhóm, ID nhóm thử |
| 5 | `npm run zalo:probe -- send <ID_NHÓM_THỬ> --text "Tin thử nghiệm" --yes` | Tin xuất hiện trong nhóm; in `msgId` | Thời gian gửi (ms) |
| 6a | `npm run zalo:probe -- send 1234567890 --text "x" --yes` | Lỗi khi gửi vào nhóm không tồn tại | Dòng `{ name, code, message }` |
| 6b | Trên điện thoại: **Zalo → Cài đặt → Tài khoản và bảo mật → Thiết bị đăng nhập**, đăng xuất phiên Zalo Web, rồi chạy `restore` và `send …` | Lỗi phiên hết hạn | Dòng `{ name, code, message }` của cả 2 lệnh |
| 7 | Tạo `tmp/long.txt` gồm 2000 ký tự có emoji và xuống dòng → `npm run zalo:probe -- send <ID> --file tmp/long.txt --yes`. Thử thêm 4000 ký tự | Tin hiển thị đủ, đúng định dạng? Dài bao nhiêu thì bị từ chối? | Giới hạn thực tế |
| 8 | (Đăng nhập lại bằng `qr` nếu đã làm 6b) `npm run zalo:probe -- check --interval 5 --duration 30` | `#1..#7 ✔` | Số lần thành công / tổng |
| 9 | Trong lúc bước 8 đang chạy: mở Zalo Web (chat.zalo.me) trên trình duyệt và đăng nhập bằng **cùng tài khoản** | Phiên của script có bị đá ra không? | Có / Không |

Tạo file 2000 ký tự nhanh:
```bash
node -e "const s='Dòng thử 😀 tiếng Việt có dấu.\n'; require('fs').writeFileSync('tmp/long.txt', s.repeat(Math.ceil(2000/[...s].length)).slice(0, 2000))"
```

## 2. Gửi kết quả

Dán kết quả theo mẫu dưới đây (**không dán** nội dung `tmp/probe-credentials.enc`, cookie hay imei):

```
1. node: v20.18.1
2. qr: OK / lỗi ...
3. restore: OK, ... ms
4. groups: N nhóm
5. send: OK, ... ms
6a. sai nhóm: { name, code, message }
6b. hết phiên: restore → {...}; send → {...}
7. 2000 ký tự: OK/lỗi; 4000 ký tự: ...
8. check: x/7
9. mở Zalo Web: có/không bị đá
```

## 3. Dọn dẹp

Xong Phase 2, xóa `tmp/`. Nếu không dùng tiếp, đăng xuất phiên web của tài khoản phụ trong mục "Thiết bị đăng nhập".
