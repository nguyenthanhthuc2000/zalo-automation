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

    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      if (btn.dataset.action === 'view') {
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
