// Adapter thật dùng zca-js 2.4.0. Chỉ dùng method đã xác minh (docs/ARCHITECTURE.md §5).
// Đây là file DUY NHẤT được import zca-js (ngoài scripts/zalo-probe.js).

import { setTimeout as sleep } from 'node:timers/promises';
import { Zalo, ThreadType, LoginQRCallbackEventType } from 'zca-js';
import {
  AuthExpiredError, DeliveryRejectedError, DeliveryUncertainError, NotConnectedError, TimeoutError, withTimeout,
} from './errors.js';
import { safeErrorMessage } from '../utils/redact.js';

const ZALO_OPTIONS = { selfListen: false, checkUpdate: false, logging: false };
const GROUP_INFO_BATCH = 50;
const MAX_QR_ATTEMPTS = 3;

const NETWORK_ERR = /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket|network|aborted/i;
// TODO(Phase 2): thay heuristic bằng mã lỗi thật thu được khi chạy docs/PHASE2_PROBE.md (bước 6b).
const AUTH_ERR = /đăng nhập|login|phiên|session|hết hạn|expired|cookie|unauthori[sz]ed|status code 40[13]/i;
const AMBIGUOUS_HTTP = /Request failed with status code 5\d\d|Failed to parse response data/i;

function isZaloApiError(err) {
  return err?.name === 'ZcaApiError' || err?.constructor?.name === 'ZaloApiError';
}

/**
 * Phân loại lỗi zca-js.
 * @param {unknown} err
 * @param {'send'|'session'|'read'} phase
 */
export function classifyZcaError(err, phase) {
  const message = safeErrorMessage(err, 300);
  const code = err?.code ?? null;
  if (err instanceof TimeoutError) {
    return phase === 'send' ? new DeliveryUncertainError(message, { cause: err, code: 'TIMEOUT' }) : err;
  }
  if (isZaloApiError(err)) {
    if (AUTH_ERR.test(err.message ?? '')) return new AuthExpiredError(message, { cause: err, code });
    if (phase === 'send') {
      if (AMBIGUOUS_HTTP.test(err.message ?? '')) return new DeliveryUncertainError(message, { cause: err, code });
      return new DeliveryRejectedError(message, { cause: err, code });
    }
    return err;
  }
  if (NETWORK_ERR.test(`${err?.message ?? ''} ${err?.code ?? ''} ${err?.cause?.code ?? ''}`)) {
    return phase === 'send' ? new DeliveryUncertainError(message, { cause: err, code: 'NETWORK' }) : err;
  }
  // Không rõ: với gửi tin thì coi là không chắc chắn (an toàn, không retry)
  return phase === 'send' ? new DeliveryUncertainError(message, { cause: err, code: 'UNKNOWN' }) : err;
}

export class ZcaMessagingAdapter {
  constructor({ log = null, sendTimeoutMs = 30_000 } = {}) {
    this.kind = 'zca';
    this.log = log;
    this.sendTimeoutMs = sendTimeoutMs;
    this.api = null;
  }

  /**
   * Đăng nhập QR (chỉ dùng ở web process). Trả credential để lưu mã hóa; KHÔNG giữ instance.
   * @param {{ onQr?: (dataUrl: string) => void, onScanned?: (info: {displayName: string}) => void,
   *           onExpired?: () => void, signal?: AbortSignal }} handlers
   */
  async startQrLogin({ onQr, onScanned, onExpired, signal } = {}) {
    let credentials = null;
    let lastActions = null;
    let attempts = 0;
    const abortListener = () => { try { lastActions?.abort(); } catch { /* bỏ qua */ } };
    signal?.addEventListener('abort', abortListener, { once: true });

    const callback = (event) => {
      lastActions = event.actions ?? lastActions;
      switch (event.type) {
        case LoginQRCallbackEventType.QRCodeGenerated:
          attempts += 1;
          onQr?.(`data:image/png;base64,${event.data.image}`);
          break;
        case LoginQRCallbackEventType.QRCodeScanned:
          onScanned?.({ displayName: event.data?.display_name ?? '' });
          break;
        case LoginQRCallbackEventType.QRCodeExpired:
          if (attempts < MAX_QR_ATTEMPTS && !signal?.aborted) { onExpired?.(); event.actions.retry(); } else event.actions.abort();
          break;
        case LoginQRCallbackEventType.QRCodeDeclined:
          event.actions.abort();
          break;
        case LoginQRCallbackEventType.GotLoginInfo:
          credentials = { cookie: event.data.cookie, imei: event.data.imei, userAgent: event.data.userAgent };
          break;
        default:
          break;
      }
    };

    try {
      if (signal?.aborted) throw new Error('Đã hủy');
      const api = await new Zalo(ZALO_OPTIONS).loginQR({}, callback);
      if (!credentials) throw new Error('Không nhận được thông tin đăng nhập từ Zalo');
      const uid = String(api.getOwnId());
      const displayName = await this.#fetchDisplayName(api);
      return { credentials, uid, displayName };
    } finally {
      signal?.removeEventListener('abort', abortListener);
    }
  }

  async connectFromCredentials(credentials) {
    try {
      const api = await new Zalo(ZALO_OPTIONS).login(credentials);
      this.api = api;
      return { uid: String(api.getOwnId()), displayName: await this.#fetchDisplayName(api) };
    } catch (e) {
      this.api = null;
      if (isZaloApiError(e)) throw new AuthExpiredError(safeErrorMessage(e, 300), { cause: e, code: e.code ?? null });
      throw classifyZcaError(e, 'session');
    }
  }

  async listGroups() {
    const api = this.#requireApi();
    let all;
    try {
      all = await api.getAllGroups();
    } catch (e) {
      throw classifyZcaError(e, 'read');
    }
    const ids = Object.keys(all?.gridVerMap ?? {});
    const groups = [];
    for (let i = 0; i < ids.length; i += GROUP_INFO_BATCH) {
      const batch = ids.slice(i, i + GROUP_INFO_BATCH);
      let info;
      try {
        info = await api.getGroupInfo(batch);
      } catch (e) {
        throw classifyZcaError(e, 'read');
      }
      for (const id of batch) {
        const g = info?.gridInfoMap?.[id];
        groups.push({ zaloGroupId: id, name: g?.name ?? '(không rõ tên)', totalMembers: g?.totalMember ?? null });
      }
      if (i + GROUP_INFO_BATCH < ids.length) await sleep(1000);
    }
    return groups;
  }

  /**
   * Gửi text (và ảnh) vào nhóm.
   * zca-js: 1 ảnh + chữ → chữ làm chú thích (1 lần gửi). Nhiều ảnh → nhiều lần gửi
   * (chữ gửi riêng trước) nên nếu lỗi giữa chừng thì KHÔNG chắc phần nào đã tới → coi là uncertain.
   * @param {{ data: Buffer, filename: string, size: number, width: number, height: number }[]} attachments
   */
  async sendGroupText(zaloGroupId, text, attachments = []) {
    const api = this.#requireApi();
    const message = attachments.length
      ? {
        msg: text ?? '',
        attachments: attachments.map((a) => ({
          data: a.data, filename: a.filename, metadata: { totalSize: a.size, width: a.width, height: a.height },
        })),
      }
      : text;
    const multiPart = attachments.length > 1;
    // Upload nhiều ảnh mất thời gian hơn → nới timeout
    const timeout = this.sendTimeoutMs + attachments.length * 15_000;
    try {
      const res = await withTimeout(api.sendMessage(message, zaloGroupId, ThreadType.Group), timeout);
      const refs = [res?.message, ...(res?.attachment ?? [])]
        .filter((m) => m?.msgId != null)
        .map((m) => ({ msgId: String(m.msgId) }));
      if (!refs.length) throw new DeliveryUncertainError('Zalo không trả msgId', { code: 'NO_MSG_ID' });
      return { messageId: refs[0].msgId, refs };
    } catch (e) {
      if (e instanceof DeliveryUncertainError) throw e;
      const classified = classifyZcaError(e, 'send');
      if (multiPart && classified instanceof DeliveryRejectedError) {
        throw new DeliveryUncertainError(`Lỗi khi gửi nhiều ảnh, có thể một phần đã tới nhóm: ${classified.message}`, { cause: e, code: 'PARTIAL' });
      }
      throw classified;
    }
  }

  /**
   * Tìm cliMsgId (cần cho thu hồi) của các msgId trong tin gần đây của nhóm.
   * zca-js không trả cliMsgId khi gửi. Dùng getCloudMessage (getGroupChatHistory đã bị Zalo gỡ).
   * @returns {Promise<{ found: Map<string, string>, error: string|null }>}
   */
  async #findCliMsgIds(zaloGroupId, msgIds, maxPages) {
    const api = this.#requireApi();
    const want = new Set(msgIds.map(String));
    const found = new Map();
    let error = null;
    try {
      let page = await withTimeout(api.getCloudMessage(zaloGroupId), 15_000);
      for (let n = 1; ; n += 1) {
        for (const m of page?.groupMsgs ?? []) {
          const id = String(m.data?.msgId ?? '');
          if (want.has(id) && m.data?.cliMsgId != null) found.set(id, String(m.data.cliMsgId));
        }
        if (found.size === want.size || !page?.hasMore || n >= maxPages) break;
        const next = await withTimeout(api.getCloudMessage(zaloGroupId, page.lastMsgId, { isOld: page.isOld }), 15_000);
        if (!next?.groupMsgs?.length && (next?.isFiltered || next?.lastMsgId === page.lastMsgId)) break;
        page = next;
      }
    } catch (e) {
      if (e?.code !== -69) error = `Không đọc được tin gần đây của nhóm: ${safeErrorMessage(e, 200)}`;
      const c = classifyZcaError(e, 'session');
      if (c instanceof AuthExpiredError) throw c;
    }
    return { found, error };
  }

  /**
   * Bổ sung cliMsgId cho refs (best-effort). Gọi ngay sau khi gửi; tin vừa gửi có thể cần vài giây
   * mới xuất hiện trên cloud nên thử lại 1 lần.
   * @param {{ msgId: string, cliMsgId?: string }[]} refs
   */
  async resolveRefs(zaloGroupId, refs, { maxPages = 1, retryDelayMs = 2000 } = {}) {
    if (refs.every((r) => r.cliMsgId)) return refs;
    const apply = (found) => refs.map((r) => (r.cliMsgId || !found.has(String(r.msgId)) ? r : { ...r, cliMsgId: found.get(String(r.msgId)) }));
    let { found } = await this.#findCliMsgIds(zaloGroupId, refs.map((r) => r.msgId), maxPages);
    let out = apply(found);
    if (retryDelayMs > 0 && out.some((r) => !r.cliMsgId)) {
      await sleep(retryDelayMs);
      ({ found } = await this.#findCliMsgIds(zaloGroupId, refs.map((r) => r.msgId), maxPages));
      out = apply(found);
    }
    return out;
  }

  /**
   * Thu hồi các tin (của chính tài khoản) trong nhóm.
   * @returns {Promise<{ recalled: number, total: number, error: string|null }>}
   */
  async recallGroupMessages(zaloGroupId, refs) {
    const api = this.#requireApi();
    let resolved = refs;
    let error = null;
    if (refs.some((r) => !r.cliMsgId)) {
      const { found, error: findErr } = await this.#findCliMsgIds(zaloGroupId, refs.map((r) => r.msgId), 4);
      resolved = refs.map((r) => (r.cliMsgId || !found.has(String(r.msgId)) ? r : { ...r, cliMsgId: found.get(String(r.msgId)) }));
      error = findErr;
    }
    let recalled = 0;
    for (const r of resolved) {
      if (!r.cliMsgId) { error = error ?? 'Không tìm thấy tin trong 200 tin gần nhất của nhóm'; continue; }
      try {
        await withTimeout(api.undo({ msgId: r.msgId, cliMsgId: r.cliMsgId }, zaloGroupId, ThreadType.Group), 15_000);
        recalled += 1;
      } catch (e) {
        const c = classifyZcaError(e, 'session');
        if (c instanceof AuthExpiredError) throw c;
        error = `Zalo từ chối thu hồi: ${safeErrorMessage(e, 250)}${e?.code != null ? ` (mã ${e.code})` : ''}`;
      }
    }
    return { recalled, total: resolved.length, error };
  }

  async checkSession() {
    const api = this.#requireApi();
    try {
      await withTimeout(api.fetchAccountInfo(), 20_000);
      return true;
    } catch (e) {
      throw classifyZcaError(e, 'session');
    }
  }

  async disconnect() {
    this.api = null;
  }

  async #fetchDisplayName(api) {
    try {
      const info = await api.fetchAccountInfo();
      return info?.profile?.displayName || info?.profile?.zaloName || null;
    } catch {
      return null;
    }
  }

  #requireApi() {
    if (!this.api) throw new NotConnectedError();
    return this.api;
  }
}
