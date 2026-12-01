/* global bootstrap */
// Lịch sử: xem nội dung, xác nhận job "không chắc chắn".
(() => {
  'use strict';
  document.addEventListener('DOMContentLoaded', () => {
    const { api, toast, showError } = window.ZAS;
    const contentModal = new bootstrap.Modal(document.getElementById('contentModal'));
    const reviewEl = document.getElementById('reviewModal');
    const reviewModal = new bootstrap.Modal(reviewEl);
    let reviewId = null;

    // Ảnh đã bị dọn khỏi máy chủ → hiện ô trống thay vì icon ảnh vỡ
    for (const img of document.querySelectorAll('.history-thumbs img')) {
      img.addEventListener('error', () => img.classList.add('img-missing'));
    }
    document.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.history-thumbs')) { e.preventDefault(); e.target.click(); }
    });

    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      if (btn.dataset.action === 'view') {
        const urls = (btn.dataset.images ?? '').split('|').filter((u) => u.startsWith('/api/jobs/'));
        const media = document.getElementById('contentMedia');
        media.className = `bubble-media${urls.length === 1 ? ' single' : ''}`;
        media.replaceChildren(...urls.map((u) => {
          const img = document.createElement('img');
          img.src = u;
          img.alt = '';
          img.addEventListener('error', () => img.classList.add('img-missing'));
          return img;
        }));
        document.getElementById('contentBody').textContent = btn.dataset.content ?? '';
        contentModal.show();
      } else if (btn.dataset.action === 'review') {
        reviewId = btn.dataset.id;
        reviewModal.show();
      }
    });

    for (const b of reviewEl.querySelectorAll('[data-outcome]')) {
      b.addEventListener('click', async () => {
        if (!reviewId) return;
        try {
          await api('POST', `/api/jobs/${reviewId}/review`, { outcome: b.dataset.outcome });
          reviewModal.hide();
          toast('Đã ghi nhận');
          setTimeout(() => window.location.reload(), 600);
        } catch (err) { showError(err); }
      });
    }
  });
})();
