/* global bootstrap */
// Trang Nhóm: danh sách, duyệt, đồng bộ, modal cấu hình tin, gửi thử.
(() => {
  'use strict';

  const PAUSED = {
    manual: 'Tạm dừng', auth_expired: 'Phiên hết hạn', group_unapproved: 'Nhóm bị bỏ duyệt',
    group_left: 'Không còn trong nhóm', too_many_failures: 'Dừng do lỗi liên tiếp',
  };

  document.addEventListener('DOMContentLoaded', () => {
    const { h, api, upload, toast, showError, setBusy, showFieldErrors, formatVN, relative, intervalText, onCommand, onJob } = window.ZAS;
    const minInterval = Number(document.getElementById('groupsConfig').dataset.minInterval) || 30;
    const body = document.getElementById('groupsBody');
    const search = document.getElementById('groupSearch');
    const filter = document.getElementById('groupFilter');
    const syncBtn = document.getElementById('syncBtn');

    // ---------- Danh sách ----------
    let loadSeq = 0;
    async function load() {
      const seq = ++loadSeq;
      const params = new URLSearchParams();
      if (search.value.trim()) params.set('q', search.value.trim());
      if (filter.value) params.set('approved', filter.value);
      try {
        const { items } = await api('GET', `/api/groups?${params}`);
        if (seq === loadSeq) render(items);
      } catch (err) { showError(err); }
    }

    function statusCell(g) {
      if (!g.gam_id) return h('span', { class: 'text-body-secondary small' }, 'Chưa cấu hình');
      const badge = g.is_enabled
        ? h('span', { class: 'state state-sent' }, `Đang gửi, mỗi ${intervalText(g.interval_minutes)}`)
        : h('span', { class: `state ${g.paused_reason === 'manual' ? 'state-cancelled' : 'state-uncertain'}` }, PAUSED[g.paused_reason] ?? 'Tạm dừng');
      const count = Number(g.attachment_count) || 0;
      const bubble = h('div', { class: 'bubble bubble-sm bubble-clamp d-flex gap-2 align-items-center', title: g.content },
        g.first_attachment_id ? h('img', { class: 'thumb-sm', src: `/api/attachments/${g.first_attachment_id}/file`, alt: '', loading: 'lazy' }) : null,
        h('div', { class: 'min-w-0' },
          g.content ? h('span', { class: 'clamp' }, g.content) : null,
          count ? h('div', { class: 'media-chip' }, h('i', { class: 'bi bi-image' }), `${count} ảnh`) : null));
      return h('div', { class: 'd-flex flex-column gap-2 align-items-start' }, badge, bubble);
    }

    function actionButtons(g) {
      const btns = [];
      const sendable = g.is_approved && g.is_present;
      if (!g.is_present) {
        btns.push(h('span', { class: 'badge text-bg-light border' }, 'Đã rời nhóm'));
      } else if (!g.is_approved) {
        btns.push(h('button', { class: 'btn btn-sm btn-outline-primary', onclick: () => approve(g, true) }, 'Duyệt nhóm'));
      }
      if (sendable) {
        btns.push(h('button', { class: 'btn btn-sm btn-primary', onclick: () => openModal(g) }, g.gam_id ? 'Sửa tin' : 'Soạn tin'));
        if (g.gam_id) {
          btns.push(g.is_enabled
            ? h('button', { class: 'btn btn-light btn-icon', title: 'Tạm dừng', 'aria-label': 'Tạm dừng', onclick: () => simple(g, 'pause', 'Đã tạm dừng') }, h('i', { class: 'bi bi-pause-fill' }))
            : h('button', { class: 'btn btn-light btn-icon', title: 'Tiếp tục', 'aria-label': 'Tiếp tục', onclick: () => simple(g, 'resume', 'Đã tiếp tục — mốc kế tiếp tính từ bây giờ') }, h('i', { class: 'bi bi-play-fill' })));
          btns.push(h('button', { class: 'btn btn-light btn-icon', title: 'Gửi thử ngay', 'aria-label': 'Gửi thử ngay', onclick: (e) => testSend(g, e.currentTarget) }, h('i', { class: 'bi bi-send' })));
        }
      }
      if (g.is_approved) {
        btns.push(h('div', { class: 'dropdown d-inline-block' },
          h('button', { class: 'btn btn-light btn-icon', 'data-bs-toggle': 'dropdown', 'aria-expanded': 'false', 'aria-label': 'Thêm' }, h('i', { class: 'bi bi-three-dots-vertical' })),
          h('ul', { class: 'dropdown-menu dropdown-menu-end' },
            h('li', {}, h('button', { class: 'dropdown-item text-danger', onclick: () => approve(g, false) }, h('i', { class: 'bi bi-x-circle' }), ' Bỏ duyệt')))));
      }
      return h('div', { class: 'd-inline-flex gap-1 flex-nowrap justify-content-end' }, btns);
    }

    function render(items) {
      document.getElementById('groupsLoading').classList.add('d-none');
      const empty = items.length === 0;
      document.getElementById('groupsEmpty').classList.toggle('d-none', !empty);
      document.getElementById('groupsTableWrap').classList.toggle('d-none', empty);
      body.replaceChildren(...items.map((g) => h('tr', { class: g.is_present ? '' : 'opacity-50' },
        h('td', {}, h('div', { class: 'd-flex align-items-center gap-2' },
          h('span', { class: 'group-avatar', 'aria-hidden': 'true' }, [...(g.name ?? '?').trim()][0]?.toUpperCase() ?? '?'),
          h('div', { class: 'min-w-0' },
            h('div', { class: 'group-name cell-truncate', title: g.name }, g.name),
            h('div', { class: 'group-meta text-nowrap' }, g.total_members != null ? `${g.total_members} thành viên` : `ID ${g.zalo_group_id}`)))),
        h('td', {}, g.is_approved
          ? h('span', { class: 'state state-sending' }, 'Đã duyệt')
          : h('span', { class: 'state state-cancelled' }, 'Chưa duyệt')),
        h('td', {}, statusCell(g)),
        h('td', { class: 'd-none d-lg-table-cell small text-nowrap' }, g.is_enabled && g.next_run_at
          ? h('span', { title: formatVN(g.next_run_at) }, formatVN(g.next_run_at), h('div', { class: 'text-body-secondary' }, relative(g.next_run_at)))
          : '—'),
        h('td', { class: 'text-end text-nowrap' }, actionButtons(g)))));
    }

    async function approve(g, approved) {
      if (!approved && !window.confirm(`Bỏ duyệt "${g.name}"? Tin tự động của nhóm sẽ bị tạm dừng.`)) return;
      try {
        await api('POST', `/api/groups/${g.id}/${approved ? 'approve' : 'unapprove'}`);
        toast(approved ? `Đã duyệt "${g.name}"` : `Đã bỏ duyệt "${g.name}"`, approved ? 'success' : 'warning');
        load();
      } catch (err) { showError(err); }
    }

    async function simple(g, action, okMsg) {
      try {
        await api('POST', `/api/groups/${g.id}/auto-message/${action}`);
        toast(okMsg);
        load();
      } catch (err) { showError(err); }
    }

    async function testSend(g, btn) {
      if (!window.confirm(`Gửi thử nội dung hiện tại vào "${g.name}" ngay bây giờ?`)) return;
      btn.disabled = true;
      try {
        const { jobId } = await api('POST', `/api/groups/${g.id}/test-send`);
        toast(`Đã xếp hàng gửi thử (job #${jobId}). Worker sẽ gửi trong giây lát.`, 'info');
      } catch (err) { showError(err); } finally { btn.disabled = false; }
    }

    syncBtn.addEventListener('click', async () => {
      syncBtn.disabled = true;
      try {
        await api('POST', '/api/groups/sync');
        toast('Đã gửi lệnh đồng bộ cho worker…', 'info');
      } catch (err) { showError(err); syncBtn.disabled = false; }
    });
    onCommand((c) => {
      if (c.type !== 'sync_groups') return;
      syncBtn.disabled = false;
      if (c.status === 'done') toast(`Đồng bộ xong: ${c.result?.total ?? 0} nhóm (mới ${c.result?.added ?? 0}, rời ${c.result?.missing ?? 0})`);
      else toast(`Đồng bộ lỗi: ${c.result?.error ?? ''}`, 'danger');
      load();
    });
    onJob((j) => {
      if (j.kind !== 'manual' || !['sent', 'failed', 'uncertain', 'cancelled'].includes(j.status)) return;
      const map = { sent: ['Gửi thử thành công', 'success'], failed: ['Gửi thử thất bại', 'danger'], uncertain: ['Gửi thử không chắc chắn — kiểm tra trên Zalo', 'warning'], cancelled: ['Gửi thử đã bị hủy', 'secondary'] };
      const [msg, type] = map[j.status];
      toast(`${msg}: ${j.groupName}`, type);
    });

    let searchTimer;
    search.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(load, 250); });
    filter.addEventListener('change', load);

    // ---------- Modal cấu hình ----------
    const modalEl = document.getElementById('gamModal');
    const modal = new bootstrap.Modal(modalEl);
    const form = document.getElementById('gamForm');
    const f = {
      content: document.getElementById('gamContent'),
      interval: document.getElementById('gamInterval'),
      start: document.getElementById('gamStart'),
      enabled: document.getElementById('gamEnabled'),
    };
    const count = document.getElementById('gamCount');
    const previewList = document.getElementById('gamPreview');
    const intervalHint = document.getElementById('gamIntervalHint');
    const deleteBtn = document.getElementById('gamDelete');
    let current = null; // { group, version }

    const bubbleText = document.getElementById('gamBubbleText');
    const bubbleMedia = document.getElementById('gamBubbleMedia');
    const attGrid = document.getElementById('gamAttachments');
    const attAdd = document.getElementById('gamAttAdd');
    const fileInput = document.getElementById('gamFiles');
    let atts = []; // { id, url, originalName }

    function renderAttachments() {
      attGrid.replaceChildren(...atts.map((a, i) => h('div', { class: 'att-item' },
        h('img', { src: a.url, alt: a.originalName }),
        h('button', { type: 'button', class: 'att-remove', title: 'Bỏ ảnh này', 'aria-label': `Bỏ ảnh ${a.originalName}`,
          onclick: () => { atts.splice(i, 1); renderAttachments(); } }, h('i', { class: 'bi bi-x' })))), attAdd);
      attAdd.classList.toggle('d-none', atts.length >= 5);
      bubbleMedia.className = `bubble-media${atts.length === 1 ? ' single' : ''}`;
      bubbleMedia.replaceChildren(...atts.map((a) => h('img', { src: a.url, alt: '' })));
      updateCount();
    }

    fileInput.addEventListener('change', async () => {
      const files = [...fileInput.files];
      fileInput.value = '';
      if (!files.length) return;
      const room = 5 - atts.length;
      if (files.length > room) toast(`Chỉ thêm được ${room} ảnh nữa (tối đa 5)`, 'warning');
      const fd = new FormData();
      for (const file of files.slice(0, room)) fd.append('files', file);
      attAdd.classList.add('opacity-50');
      try {
        const { items } = await upload('/api/attachments', fd);
        atts = atts.concat(items);
        renderAttachments();
      } catch (err) { showError(err); } finally { attAdd.classList.remove('opacity-50'); }
    });

    const updateCount = () => {
      const text = f.content.value.trim();
      bubbleText.textContent = text || (atts.length ? '' : 'Nội dung tin nhắn…');
      bubbleText.classList.toggle('text-body-secondary', !text);
      const n = [...text].length;
      count.textContent = n;
      count.parentElement.classList.toggle('text-danger', n > 2000);
    };
    f.content.addEventListener('input', updateCount);

    let previewTimer;
    async function refreshPreview() {
      intervalHint.textContent = f.interval.value ? `= ${intervalText(f.interval.value)} · tối thiểu ${minInterval} phút` : `Tối thiểu ${minInterval} phút`;
      if (!current || !f.interval.value || !f.start.value) return;
      try {
        const { runs, noSlot } = await api('POST', `/api/groups/${current.group.id}/auto-message/preview`, {
          intervalMinutes: f.interval.value, startAt: f.start.value,
        });
        previewList.replaceChildren(...(noSlot
          ? [h('li', { class: 'text-danger' }, 'Không có mốc nào nằm trong khung giờ gửi trong 7 ngày tới')]
          : runs.map((r) => h('li', {}, formatVN(r), h('span', { class: 'text-body-secondary' }, ` (${relative(r)})`)))));
      } catch (err) {
        previewList.replaceChildren(h('li', { class: 'text-danger' }, err.fields ? Object.values(err.fields)[0] : err.message));
      }
    }
    const schedulePreview = () => { clearTimeout(previewTimer); previewTimer = setTimeout(refreshPreview, 300); };
    f.interval.addEventListener('input', schedulePreview);
    f.start.addEventListener('change', schedulePreview);

    async function openModal(g) {
      current = { group: g, version: null };
      document.getElementById('gamModalLabel').textContent = `Tin tự động · ${g.name}`;
      document.getElementById('gamLoading').classList.remove('d-none');
      document.getElementById('gamFields').classList.add('d-none');
      showFieldErrors(form, {});
      modal.show();
      try {
        const data = await api('GET', `/api/groups/${g.id}/auto-message`);
        const gam = data.autoMessage;
        current.version = gam?.version ?? null;
        f.content.value = gam?.content ?? '';
        f.interval.value = gam?.intervalMinutes ?? data.defaults.intervalMinutes;
        f.interval.min = String(data.minIntervalMinutes);
        f.start.value = gam?.startAtLocal ?? data.defaults.startAtLocal;
        f.enabled.checked = gam ? gam.enabled : true;
        atts = (data.attachments ?? []).map((a) => ({ id: a.id, url: a.url, originalName: a.originalName }));
        renderAttachments();
        deleteBtn.classList.toggle('d-none', !gam);
        const info = document.getElementById('gamPausedInfo');
        if (gam && !gam.enabled && gam.pausedReason && gam.pausedReason !== 'manual') {
          info.textContent = `Đang tạm dừng: ${PAUSED[gam.pausedReason] ?? gam.pausedReason}. Bật lại để tiếp tục (mốc kế tiếp tính từ bây giờ).`;
          info.classList.remove('d-none');
        } else info.classList.add('d-none');
        updateCount();
        document.getElementById('gamLoading').classList.add('d-none');
        document.getElementById('gamFields').classList.remove('d-none');
        refreshPreview();
        f.content.focus();
      } catch (err) {
        showError(err);
        modal.hide();
      }
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!current) return;
      const saveBtn = document.getElementById('gamSave');
      setBusy(saveBtn, true);
      showFieldErrors(form, {});
      try {
        const res = await api('PUT', `/api/groups/${current.group.id}/auto-message`, {
          content: f.content.value,
          intervalMinutes: f.interval.value,
          startAt: f.start.value,
          enabled: f.enabled.checked,
          attachmentIds: atts.map((a) => a.id),
          ...(current.version ? { version: current.version } : {}),
        });
        modal.hide();
        toast(res.nextRunAt ? `Đã lưu. Lần gửi kế tiếp: ${formatVN(res.nextRunAt)}` : 'Đã lưu (đang tắt)');
        load();
      } catch (err) {
        if (err.fields) showFieldErrors(form, err.fields);
        showError(err);
      } finally { setBusy(saveBtn, false); }
    });

    deleteBtn.addEventListener('click', async () => {
      if (!current || !window.confirm('Xóa cấu hình tin của nhóm này? Lịch sử gửi vẫn được giữ.')) return;
      try {
        await api('DELETE', `/api/groups/${current.group.id}/auto-message`);
        modal.hide();
        toast('Đã xóa cấu hình', 'warning');
        load();
      } catch (err) { showError(err); }
    });

    load();
    setInterval(load, 60_000);
  });
})();
