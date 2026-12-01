/* global bootstrap, io */
// Tiện ích dùng chung: gọi API (kèm CSRF), toast, dựng DOM an toàn, trạng thái realtime, dừng khẩn cấp.
(() => {
  'use strict';

  const csrf = document.querySelector('meta[name="csrf-token"]')?.content ?? '';
  const TZ = 'Asia/Ho_Chi_Minh';
  const fmt = new Intl.DateTimeFormat('vi-VN', {
    timeZone: TZ, hour12: false, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });

  const ZALO = {
    disconnected: ['Chưa kết nối', 'secondary'], connecting: ['Đang kết nối', 'info'], connected: ['Đã kết nối', 'success'],
    expired: ['Hết phiên', 'danger'], error: ['Lỗi', 'danger'],
  };

  /** Dựng phần tử DOM; chuỗi con luôn là textContent (chống XSS). */
  function h(tag, attrs = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs ?? {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  function formatVN(value) {
    if (!value) return '';
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? '' : fmt.format(d);
  }

  function relative(value) {
    const diff = new Date(value).getTime() - Date.now();
    const abs = Math.abs(diff);
    const min = Math.round(abs / 60000);
    let text;
    if (abs < 45000) text = 'vài giây';
    else if (min < 60) text = `${min} phút`;
    else if (min < 1440) text = `${Math.floor(min / 60)} giờ ${min % 60 ? `${min % 60} phút` : ''}`.trim();
    else text = `${Math.floor(min / 1440)} ngày`;
    return diff >= 0 ? `sau ${text}` : `${text} trước`;
  }

  function intervalText(m) {
    m = Number(m);
    if (!m) return '';
    if (m % 1440 === 0) return `${m / 1440} ngày`;
    if (m % 60 === 0) return `${m / 60} giờ`;
    if (m > 60) return `${Math.floor(m / 60)} giờ ${m % 60} phút`;
    return `${m} phút`;
  }

  class ApiError extends Error {
    constructor(status, body) {
      super(body?.error?.message ?? `Lỗi ${status}`);
      this.status = status;
      this.code = body?.error?.code;
      this.fields = body?.error?.fields;
    }
  }

  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), 'X-CSRF-Token': csrf },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch { /* không phải JSON */ }
    if (res.status === 401) {
      toast('Phiên đăng nhập đã hết. Đang chuyển tới trang đăng nhập…', 'warning');
      setTimeout(() => { window.location.href = '/login'; }, 1200);
    }
    if (!res.ok) throw new ApiError(res.status, data);
    return data;
  }

  /** Tải file lên (multipart) kèm CSRF. */
  async function upload(url, formData) {
    const res = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'X-CSRF-Token': csrf }, body: formData });
    let data = null;
    try { data = await res.json(); } catch { /* không phải JSON */ }
    if (!res.ok) throw new ApiError(res.status, data);
    return data;
  }

  function toast(message, type = 'success') {
    const icon = { success: 'bi-check-circle-fill', danger: 'bi-x-octagon-fill', warning: 'bi-exclamation-triangle-fill', info: 'bi-info-circle-fill' }[type] ?? 'bi-info-circle-fill';
    const el = h('div', { class: `toast align-items-center text-bg-${type}`, role: type === 'danger' ? 'alert' : 'status', 'aria-atomic': 'true' },
      h('div', { class: 'd-flex' },
        h('div', { class: 'toast-body' }, h('i', { class: `bi ${icon} me-2` }), message),
        h('button', { type: 'button', class: 'btn-close btn-close-white me-2 m-auto', 'data-bs-dismiss': 'toast', 'aria-label': 'Đóng' })));
    document.getElementById('toastContainer')?.append(el);
    const t = new bootstrap.Toast(el, { delay: type === 'danger' ? 7000 : 4000 });
    el.addEventListener('hidden.bs.toast', () => el.remove());
    t.show();
  }

  function showError(err) {
    toast(err?.message ?? 'Đã có lỗi xảy ra', err?.status === 429 || err?.status === 409 ? 'warning' : 'danger');
  }

  function setBusy(btn, busy) {
    if (!btn) return;
    btn.disabled = busy;
    btn.querySelector('.spinner-border')?.classList.toggle('d-none', !busy);
  }

  /** Gắn lỗi theo field vào [data-error="field"]. */
  function showFieldErrors(form, fields = {}) {
    for (const el of form.querySelectorAll('[data-error]')) el.textContent = fields[el.dataset.error] ?? '';
  }

  // ---------- Trạng thái realtime ----------
  const listeners = { status: [], job: [], command: [] };
  let lastStatus = null;

  const TONE = { success: 'ok', warning: 'warn', danger: 'bad', info: 'warn', secondary: '' };
  function setBadge(id, text, cls) {
    const el = document.getElementById(id);
    if (!el) return;
    el.dataset.tone = TONE[cls] ?? '';
    el.title = text;
    el.querySelector('span:last-child').textContent = text;
  }

  function renderStatus(s) {
    lastStatus = s;
    const [zt, zc] = ZALO[s.zalo.status] ?? [s.zalo.status, 'secondary'];
    setBadge('zaloBadge', `Zalo ${zt.toLowerCase()}`, zc);
    setBadge('workerBadge', s.worker.online ? (s.worker.message ? s.worker.message : 'Worker đang chạy') : 'Worker mất tín hiệu',
      s.worker.online ? (s.worker.message ? 'warning' : 'success') : 'danger');
    const mb = document.getElementById('mockBadge');
    if (mb) {
      mb.dataset.tone = s.realDelivery ? 'live' : 'sim';
      mb.querySelector('span:last-child').textContent = s.realDelivery ? 'Đang gửi thật' : 'Gửi giả lập';
      mb.title = s.realDelivery ? 'Tin đang được gửi thật lên Zalo' : 'Tin đang gửi giả lập, chưa gửi lên Zalo. Bật trong Cài đặt → Gửi thật';
    }
    document.getElementById('emergencyBanner')?.classList.toggle('d-none', !s.emergencyStop);
    const btn = document.getElementById('emergencyBtn');
    if (btn) {
      btn.dataset.enabled = String(s.emergencyStop);
      btn.className = `btn btn-sm ${s.emergencyStop ? 'btn-danger' : 'btn-outline-danger'}`;
      btn.querySelector('span').textContent = s.emergencyStop ? 'Tiếp tục gửi' : 'Dừng khẩn cấp';
    }
    listeners.status.forEach((fn) => fn(s));
  }

  function connectSocket() {
    if (typeof io !== 'function') return;
    const socket = io({ transports: ['websocket', 'polling'] });
    socket.on('status:update', renderStatus);
    socket.on('job:updated', (j) => listeners.job.forEach((fn) => fn(j)));
    socket.on('command:done', (c) => listeners.command.forEach((fn) => fn(c)));
    socket.on('connect_error', () => setBadge('workerBadge', 'Mất kết nối realtime', 'secondary'));
    window.ZAS.socket = socket;
  }

  // ---------- Dừng khẩn cấp ----------
  function initEmergency() {
    const btn = document.getElementById('emergencyBtn');
    const modalEl = document.getElementById('emergencyModal');
    if (!btn || !modalEl) return;
    const modal = new bootstrap.Modal(modalEl);
    const form = document.getElementById('emergencyForm');
    const input = document.getElementById('emergencyConfirm');
    btn.addEventListener('click', () => {
      const on = btn.dataset.enabled === 'true';
      for (const el of modalEl.querySelectorAll('[data-when]')) el.classList.toggle('d-none', el.dataset.when !== (on ? 'on' : 'off'));
      input.value = '';
      input.classList.remove('is-invalid');
      modal.show();
    });
    modalEl.addEventListener('shown.bs.modal', () => { if (btn.dataset.enabled !== 'true') input.focus(); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const turnOn = btn.dataset.enabled !== 'true';
      if (turnOn && input.value.trim() !== 'DUNG') { input.classList.add('is-invalid'); return; }
      try {
        await api('POST', '/api/emergency-stop', { enabled: turnOn, confirm: input.value.trim() });
        modal.hide();
        toast(turnOn ? 'Đã bật dừng khẩn cấp' : 'Đã tắt dừng khẩn cấp — lịch được tính lại từ bây giờ', turnOn ? 'warning' : 'success');
        renderStatus(await api('GET', '/api/status'));
      } catch (err) { showError(err); }
    });
  }

  function initRelativeTimes() {
    const update = () => {
      for (const el of document.querySelectorAll('[data-relative]')) {
        el.title = formatVN(el.dataset.relative);
        el.textContent = relative(el.dataset.relative);
      }
    };
    update();
    setInterval(update, 30000);
  }

  window.ZAS = {
    h, api, upload, toast, showError, setBusy, showFieldErrors, formatVN, relative, intervalText, ApiError,
    onStatus: (fn) => { listeners.status.push(fn); if (lastStatus) fn(lastStatus); },
    onJob: (fn) => listeners.job.push(fn),
    onCommand: (fn) => listeners.command.push(fn),
    get status() { return lastStatus; },
  };

  document.addEventListener('DOMContentLoaded', () => {
    connectSocket();
    initEmergency();
    initRelativeTimes();
    for (const bar of document.querySelectorAll('.progress-bar[data-pct]')) bar.style.width = `${bar.dataset.pct}%`;
  });
})();
