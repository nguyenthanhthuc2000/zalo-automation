// PM2 ecosystem — web server và worker là 2 process độc lập.
// Dùng:  pm2 start ecosystem.config.cjs && pm2 save
// Biến môi trường được nạp từ .env qua cờ --env-file của Node 20.

const path = require('node:path');

const cwd = __dirname;
const envFile = path.join(cwd, '.env');

module.exports = {
  apps: [
    {
      name: 'zalo-web',
      script: 'src/server.js',
      cwd,
      node_args: `--env-file=${envFile}`,
      exec_mode: 'fork',
      instances: 1,
      autorestart: true,
      max_memory_restart: '300M',
      kill_timeout: 10000,
      time: true,
      env: { NODE_ENV: 'production' },
    },
    {
      name: 'zalo-worker',
      script: 'src/worker.js',
      cwd,
      node_args: `--env-file=${envFile}`,
      // BẮT BUỘC chỉ 1 instance: chỉ một process được giữ phiên Zalo.
      exec_mode: 'fork',
      instances: 1,
      autorestart: true,
      // Lỗi liên tục -> giãn thời gian khởi động lại, tránh dồn request lên Zalo
      exp_backoff_restart_delay: 2000,
      max_memory_restart: '300M',
      // Phải lớn hơn SHUTDOWN_GRACE_SECONDS để worker kịp tắt gọn
      kill_timeout: 30000,
      time: true,
      env: { NODE_ENV: 'production' },
    },
  ],
};
