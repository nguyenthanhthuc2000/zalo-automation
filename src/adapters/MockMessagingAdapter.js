// Adapter giả lập — mặc định. Không gọi mạng. Mô phỏng đủ 3 loại lỗi qua MOCK_FAILURE_MODE.

import { setTimeout as sleep } from 'node:timers/promises';
import { randomInt } from 'node:crypto';
import { AuthExpiredError, DeliveryRejectedError, DeliveryUncertainError, NotConnectedError } from './errors.js';

export const MOCK_GROUPS = Object.freeze([
  { zaloGroupId: '1000000000000000001', name: 'Nhóm thử nghiệm A', totalMembers: 12 },
  { zaloGroupId: '1000000000000000002', name: 'Nhóm thử nghiệm B', totalMembers: 48 },
  { zaloGroupId: '1000000000000000003', name: 'CLB Chạy bộ Sáng', totalMembers: 230 },
  { zaloGroupId: '1000000000000000004', name: 'Phụ huynh lớp 5A', totalMembers: 37 },
  { zaloGroupId: '1000000000000000005', name: 'Đội dự án Q1', totalMembers: 9 },
]);

/** QR giả dạng SVG (data URL) — chỉ để hiển thị trên UI ở chế độ mock. */
function fakeQrDataUrl() {
  const cells = [];
  for (let y = 0; y < 21; y += 1) {
    for (let x = 0; x < 21; x += 1) {
      const finder = (x < 7 && y < 7) || (x > 13 && y < 7) || (x < 7 && y > 13);
      const on = finder
        ? !(x % 20 === 1 || y % 20 === 1 || x === 5 || y === 5 || x === 15 || y === 15) || (x % 7 > 1 && x % 7 < 5 && y % 7 > 1 && y % 7 < 5)
        : randomInt(2) === 1;
      if (on) cells.push(`<rect x="${x}" y="${y}" width="1" height="1"/>`);
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 25 25" width="240" height="240"><rect x="-2" y="-2" width="25" height="25" fill="#fff"/><g fill="#0068FF">${cells.join('')}</g></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

export class MockMessagingAdapter {
  /**
   * @param {{ failureMode?: 'none'|'fail'|'timeout'|'auth_expired'|'random', log?: object, sendDelayMs?: [number, number], qrDelayMs?: number }} opts
   */
  constructor({ failureMode = 'none', log = null, sendDelayMs = [200, 800], qrDelayMs = 3000 } = {}) {
    this.kind = 'mock';
    this.failureMode = failureMode;
    this.log = log;
    this.sendDelayMs = sendDelayMs;
    this.qrDelayMs = qrDelayMs;
    this.connected = false;
    this.sent = [];
  }

  async startQrLogin({ onQr, onScanned, signal } = {}) {
    onQr?.(fakeQrDataUrl());
    await sleep(this.qrDelayMs, undefined, { signal });
    onScanned?.({ displayName: 'Tài khoản Mock' });
    await sleep(Math.ceil(this.qrDelayMs / 2), undefined, { signal });
    return { credentials: { mock: true, uid: 'mock-uid-0001' }, uid: 'mock-uid-0001', displayName: 'Tài khoản Mock' };
  }

  async connectFromCredentials(credentials) {
    if (!credentials?.mock) throw new AuthExpiredError('Credential không phải của chế độ mock');
    if (this.failureMode === 'auth_expired') throw new AuthExpiredError('[mock] Phiên hết hạn');
    this.connected = true;
    return { uid: credentials.uid, displayName: 'Tài khoản Mock' };
  }

  async listGroups() {
    this.#requireConnected();
    return MOCK_GROUPS.map((g) => ({ ...g }));
  }

  async sendGroupText(zaloGroupId, text, attachments = []) {
    const [min, max] = this.sendDelayMs;
    await sleep(max > min ? randomInt(min, max) : min);
    const mode = this.failureMode === 'random'
      ? ['none', 'none', 'none', 'fail', 'timeout'][randomInt(5)]
      : this.failureMode;
    if (mode === 'auth_expired') throw new AuthExpiredError('[mock] Phiên hết hạn');
    if (mode === 'fail') throw new DeliveryRejectedError('[mock] Zalo từ chối gửi', { code: 'MOCK_REJECTED' });
    if (mode === 'timeout') throw new DeliveryUncertainError('[mock] Hết thời gian chờ phản hồi', { code: 'MOCK_TIMEOUT' });
    const messageId = `mock-${Date.now()}-${randomInt(1000, 9999)}`;
    const refs = [{ msgId: messageId, cliMsgId: `cli-${messageId}` }];
    for (let i = 1; i < attachments.length; i += 1) refs.push({ msgId: `${messageId}-${i}`, cliMsgId: `cli-${messageId}-${i}` });
    this.sent.push({ zaloGroupId, text, attachments: attachments.length, messageId });
    this.log?.info('[mock] Đã "gửi" tin', { zaloGroupId, length: [...(text ?? '')].length, images: attachments.length, messageId });
    return { messageId, refs };
  }

  async resolveRefs(_zaloGroupId, refs) {
    return refs;
  }

  async recallGroupMessages(zaloGroupId, refs) {
    this.recalled = this.recalled ?? [];
    this.recalled.push({ zaloGroupId, refs });
    this.log?.info('[mock] Đã "thu hồi" tin', { zaloGroupId, count: refs.length });
    return { recalled: refs.length, total: refs.length, error: null };
  }

  async checkSession() {
    if (this.failureMode === 'auth_expired') throw new AuthExpiredError('[mock] Phiên hết hạn');
    return true;
  }

  async disconnect() {
    this.connected = false;
  }

  #requireConnected() {
    if (!this.connected) throw new NotConnectedError();
  }
}
