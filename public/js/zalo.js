// Trang kết nối Zalo: QR qua Socket.IO.
(() => {
  'use strict';

  document.addEventListener('DOMContentLoaded', () => {
    const { api, toast, showError } = window.ZAS;
    const card = document.getElementById('qrCard');
    const loading = document.getElementById('qrLoading');
    const box = document.getElementById('qrBox');
    const img = document.getElementById('qrImage');
    const hint = document.getElementById('qrHint');
    const connectBtn = document.getElementById('connectBtn');

    const resetQr = () => {
      card.classList.add('d-none');
      box.classList.add('d-none');
      loading.classList.remove('d-none');
      img.removeAttribute('src');
      connectBtn.disabled = false;
    };

    const bindSocket = () => {
      const socket = window.ZAS.socket;
      if (!socket || socket.__zaloBound) return;
      socket.__zaloBound = true;
      socket.on('qr:generated', ({ image }) => {
        if (typeof image !== 'string' || !/^data:image\/(png|svg\+xml);base64,/.test(image)) return;
        img.src = image;
        loading.classList.add('d-none');
        box.classList.remove('d-none');
        hint.textContent = 'Mở app Zalo trên điện thoại → biểu tượng QR → quét mã này';
      });
      socket.on('qr:scanned', ({ displayName }) => {
        hint.textContent = `Đã quét bởi "${displayName ?? ''}" — hãy bấm XÁC NHẬN trên điện thoại`;
      });
      socket.on('qr:expired', () => toast('Mã QR hết hạn, đang tạo mã mới…', 'info'));
      socket.on('qr:success', ({ displayName }) => {
        toast(`Đã kết nối Zalo: ${displayName ?? ''}`, 'success');
        setTimeout(() => window.location.reload(), 1200);
      });
      socket.on('qr:error', ({ message }) => { toast(message ?? 'Không đăng nhập được', 'danger'); resetQr(); });
      socket.on('qr:cancelled', () => { toast('Đã hủy quét QR', 'info'); resetQr(); });
    };

    connectBtn?.addEventListener('click', async () => {
      bindSocket();
      connectBtn.disabled = true;
      card.classList.remove('d-none');
      try {
        await api('POST', '/api/zalo/connect');
      } catch (err) {
        showError(err);
        resetQr();
      }
    });

    document.getElementById('cancelQrBtn')?.addEventListener('click', async () => {
      try { await api('POST', '/api/zalo/connect/cancel'); } catch (err) { showError(err); }
      resetQr();
    });

    document.getElementById('disconnectBtn')?.addEventListener('click', async () => {
      if (!window.confirm('Ngắt kết nối Zalo? Mọi lịch gửi sẽ không chạy cho tới khi kết nối lại.')) return;
      try {
        await api('POST', '/api/zalo/disconnect');
        toast('Đã ngắt kết nối', 'success');
        setTimeout(() => window.location.reload(), 800);
      } catch (err) { showError(err); }
    });

    // Socket có thể khởi tạo sau DOMContentLoaded của app.js
    setTimeout(bindSocket, 0);
  });
})();
