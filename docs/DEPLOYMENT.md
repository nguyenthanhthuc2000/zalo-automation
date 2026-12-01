# DEPLOYMENT — VPS (Ubuntu 22.04/24.04 + Nginx + HTTPS + MySQL 8 + PM2)

> Production **không dùng Docker**: Node, MySQL, PM2, Nginx cài trực tiếp trên VPS. `docker-compose.yml` chỉ phục vụ môi trường local.
>
> Không deploy tự động. Làm thủ công theo các bước dưới đây sau khi Phase 8 đạt.

## 0. Yêu cầu
- VPS tối thiểu 1 vCPU / 1 GB RAM (khuyến nghị thêm 1 GB swap), domain trỏ A record về VPS.
- Nên đặt VPS ở Việt Nam hoặc gần Việt Nam để IP đăng nhập Zalo ổn định.

## 1. Chuẩn bị server
```bash
adduser --disabled-password zaloapp
apt update && apt install -y nginx mysql-server git ufw
ufw allow OpenSSH && ufw allow 'Nginx Full' && ufw enable      # KHÔNG mở 3000 / 3306
timedatectl set-timezone UTC                                    # server chạy UTC; app hiển thị giờ VN
```

## 2. Node.js 20.18.1 (user zaloapp)
```bash
su - zaloapp
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
source ~/.bashrc
nvm install 20.18.1 && nvm alias default 20.18.1
npm i -g pm2
```

## 3. MySQL
```sql
-- sudo mysql
CREATE DATABASE zalo_auto_sender CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER 'zalo_app'@'127.0.0.1' IDENTIFIED BY '<mật-khẩu-mạnh>';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES, DROP
  ON zalo_auto_sender.* TO 'zalo_app'@'127.0.0.1';
FLUSH PRIVILEGES;
```
Kiểm tra `bind-address = 127.0.0.1` trong `/etc/mysql/mysql.conf.d/mysqld.cnf`.

## 4. Mã nguồn & cấu hình
```bash
cd ~ && git clone https://github.com/nguyenthanhthuc2000/zalo-automation.git app && cd app
npm ci --omit=dev
cp .env.example .env && chmod 600 .env
# Điền .env: NODE_ENV=production, APP_BASE_URL=https://<domain>, TRUST_PROXY=1, DB_HOST=127.0.0.1,
# DB_ALLOW_PUBLIC_KEY_RETRIEVAL=1 (MySQL cùng máy),
# DB_*, SESSION_SECRET, CSRF_SECRET, CREDENTIALS_ENCRYPTION_KEY (tạo mới, KHÔNG dùng lại khóa local)
npm run migrate
npm run user:create
```

## 5. PM2
```bash
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup systemd -u zaloapp --hp /home/zaloapp   # chạy lệnh sudo mà PM2 in ra
pm2 install pm2-logrotate                          # xoay log
```
Worker luôn **1 instance**. Không dùng `pm2 scale` cho `zalo-worker`.

## 6. Nginx + HTTPS
`/etc/nginx/sites-available/zalo-auto-sender`:
```nginx
server {
    listen 80;
    server_name your-domain.com;
    location / { return 301 https://$host$request_uri; }
}
server {
    listen 443 ssl http2;
    server_name your-domain.com;
    # ssl_certificate ... do certbot thêm

    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    client_max_body_size 64k;

    location /socket.io/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 75s;
    }
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```
```bash
sudo ln -s /etc/nginx/sites-available/zalo-auto-sender /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo apt install -y certbot python3-certbot-nginx && sudo certbot --nginx -d your-domain.com
```
Có thể giới hạn truy cập dashboard theo IP (`allow`/`deny`) hoặc thêm basic auth của Nginx làm lớp bảo vệ thứ hai.

## 7. Kết nối Zalo trên production
1. Mở `https://<domain>` → đăng nhập → **Kết nối Zalo** → quét QR **ngay trên dashboard của VPS**. Không copy credential từ máy local lên, để IP đăng nhập trùng với IP gửi.
2. Đồng bộ nhóm → duyệt nhóm → cấu hình tin → gửi thử (mock).
3. Khi đã sẵn sàng: đặt `ZALO_ADAPTER=zca` trong `.env` → `pm2 reload ecosystem.config.cjs` → bật "Cho phép gửi thật" trong Cài đặt → gửi thử 1 nhóm.

## 8. Backup
```bash
# crontab -e (user zaloapp) — 02:30 hằng ngày, giữ 14 bản
30 2 * * * mysqldump --single-transaction -h127.0.0.1 -uzalo_app -p'<pw>' zalo_auto_sender | gzip > ~/backups/zas-$(date +\%F).sql.gz && find ~/backups -name 'zas-*.sql.gz' -mtime +14 -delete
```
Sao lưu thêm thư mục ảnh `~/app/storage/attachments` (vd `tar czf ~/backups/att-$(date +%F).tgz -C ~/app storage`).
Nên dùng `~/.my.cnf` (quyền 600) thay vì để mật khẩu trong crontab. Khóa `CREDENTIALS_ENCRYPTION_KEY` lưu riêng, không nằm cùng backup.

## 9. Cập nhật phiên bản
```bash
cd ~/app && git pull && npm ci --omit=dev && npm run migrate && pm2 reload ecosystem.config.cjs
```
Bật **Dừng khẩn cấp** trước khi cập nhật lớn; tắt sau khi kiểm tra xong.

## 10. Kiểm tra sau deploy
- `pm2 status`: cả 2 process `online`; `pm2 logs zalo-worker`: có heartbeat, không có credential trong log.
- Dashboard: badge Worker xanh; `curl -s https://<domain>/healthz` trả `{"ok":true}`.
- `ss -tlnp`: chỉ 22/80/443 mở ra ngoài; 3000 và 3306 chỉ ở 127.0.0.1.
