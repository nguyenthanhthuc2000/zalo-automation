// Cài đặt: lưu giới hạn, bật/tắt gửi thật.
(() => {
  'use strict';
  document.addEventListener('DOMContentLoaded', () => {
    const { api, toast, showError, setBusy, showFieldErrors } = window.ZAS;
    const form = document.getElementById('settingsForm');
    const swEnabled = document.getElementById('swEnabled');
    const windowFields = document.getElementById('windowFields');
    const syncWindow = () => windowFields.classList.toggle('opacity-50', !swEnabled.checked);
    swEnabled.addEventListener('change', syncWindow);
    syncWindow();

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button[type="submit"]');
      const val = (name) => form.elements.namedItem(name).value;
      setBusy(btn, true);
      showFieldErrors(form, {});
      try {
        const res = await api('PUT', '/api/settings', {
          send_window: { enabled: swEnabled.checked, start: val('send_window.start'), end: val('send_window.end') },
          min_interval_minutes: val('min_interval_minutes'),
          min_gap_seconds: val('min_gap_seconds'),
          daily_cap: val('daily_cap'),
          late_grace_minutes: val('late_grace_minutes'),
          failure_pause_threshold: val('failure_pause_threshold'),
          history_retention_days: val('history_retention_days'),
        });
        let msg = 'Đã lưu cài đặt';
        if (res.recompute) msg += ` — đã tính lại lịch ${res.recompute.updated} nhóm${res.recompute.paused ? `, tạm dừng ${res.recompute.paused} nhóm không còn mốc hợp lệ` : ''}`;
        toast(msg);
      } catch (err) {
        if (err.fields) {
          const flat = {};
          for (const [k, v] of Object.entries(err.fields)) flat[k.split('.')[0]] = v;
          showFieldErrors(form, flat);
        }
        showError(err);
      } finally { setBusy(btn, false); }
    });

    document.getElementById('realOnForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const confirmText = document.getElementById('realConfirm').value.trim();
      try {
        await api('POST', '/api/settings/real-delivery', { enabled: true, confirm: confirmText });
        toast('ĐÃ BẬT GỬI THẬT', 'warning');
        setTimeout(() => window.location.reload(), 800);
      } catch (err) { showError(err); }
    });
    document.getElementById('realOffBtn')?.addEventListener('click', async () => {
      try {
        await api('POST', '/api/settings/real-delivery', { enabled: false });
        toast('Đã tắt gửi thật — quay về giả lập');
        setTimeout(() => window.location.reload(), 800);
      } catch (err) { showError(err); }
    });
  });
})();
