/**
 * @typedef {object} MessagingAdapter
 * @property {'mock'|'zca'} kind
 * @property {(h: object) => Promise<{credentials: object, uid: string, displayName: string|null}>} startQrLogin
 * @property {(credentials: object) => Promise<{uid: string, displayName: string|null}>} connectFromCredentials
 * @property {() => Promise<{zaloGroupId: string, name: string, totalMembers: number|null}[]>} listGroups
 * @property {(zaloGroupId: string, text: string) => Promise<{messageId: string}>} sendGroupText
 * @property {() => Promise<true>} checkSession
 * @property {() => Promise<void>} disconnect
 */

import { MockMessagingAdapter } from './MockMessagingAdapter.js';
import { ZcaMessagingAdapter } from './ZcaMessagingAdapter.js';

/**
 * Adapter cho KẾT NỐI (QR, phiên, đồng bộ nhóm) — theo ZALO_ADAPTER.
 * Việc GỬI có thêm khóa thứ 2: setting real_delivery_enabled (xem pickSender).
 */
export function createConnectionAdapter(cfg, log) {
  if (cfg.ZALO_ADAPTER === 'zca') {
    return new ZcaMessagingAdapter({ log, sendTimeoutMs: cfg.SEND_TIMEOUT_SECONDS * 1000 });
  }
  return new MockMessagingAdapter({ failureMode: cfg.MOCK_FAILURE_MODE, log });
}

/**
 * Chọn adapter dùng để GỬI: chỉ gửi thật khi ZALO_ADAPTER=zca VÀ real_delivery_enabled = true.
 * @param {MessagingAdapter} connection
 * @param {MockMessagingAdapter} mockSender
 * @param {{ real_delivery_enabled: boolean }} settings
 */
export function pickSender(connection, mockSender, settings) {
  if (connection.kind === 'zca' && settings.real_delivery_enabled === true) return connection;
  return mockSender;
}

export { MockMessagingAdapter, ZcaMessagingAdapter };
