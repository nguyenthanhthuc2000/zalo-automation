// Tổng quan: cập nhật thẻ trạng thái realtime; tải lại khi có job mới.
(() => {
  'use strict';
  const ZALO = { disconnected: 'Chưa kết nối', connecting: 'Đang kết nối', connected: 'Đã kết nối', expired: 'Hết phiên', error: 'Lỗi' };
  let reloadTimer = null;

  document.addEventListener('DOMContentLoaded', () => {
    const { onStatus, onJob } = window.ZAS;
    onStatus((s) => {
      const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
      set('cardZalo', ZALO[s.zalo.status] ?? s.zalo.status);
      set('cardZaloSub', s.zalo.displayName ?? '—');
      set('cardWorker', s.worker.online ? 'Đang chạy' : 'Mất tín hiệu');
      set('cardWorkerSub', s.worker.message ?? (s.realDelivery ? 'Gửi thật' : 'Gửi giả lập (mock)'));
      set('cardSent', s.sentToday);
      set('cardCap', s.dailyCap);
      const bar = document.getElementById('cardSentBar');
      if (bar) bar.style.width = `${Math.min(100, Math.round((100 * s.sentToday) / Math.max(1, s.dailyCap)))}%`;
    });
    // Có job hoàn tất → làm mới danh sách (gom nhiều sự kiện thành 1 lần tải)
    onJob((j) => {
      if (['sending', 'pending'].includes(j.status)) return;
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => window.location.reload(), 1500);
    });
  });
})();
