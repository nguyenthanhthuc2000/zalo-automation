// ZcaMessagingAdapter với api giả (không gọi Zalo): kiểm tra gửi trả refs, tra cliMsgId, thu hồi, phân loại lỗi.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ZcaMessagingAdapter } from '../../src/adapters/ZcaMessagingAdapter.js';
import { DeliveryUncertainError, AuthExpiredError } from '../../src/adapters/errors.js';

function fakeApi(overrides = {}) {
  const calls = { undo: [], history: 0 };
  const api = {
    sendMessage: async () => ({ message: { msgId: 111 }, attachment: [{ msgId: 222 }] }),
    getCloudMessage: async (groupId, lastMsgId) => {
      calls.history += 1;
      // Trang 1: tin khác; trang 2: tin cần tìm → kiểm tra phân trang
      if (!lastMsgId) return { groupMsgs: [{ data: { msgId: '500', cliMsgId: '1' } }], hasMore: 1, lastMsgId: '500', isOld: 0 };
      return { groupMsgs: [{ data: { msgId: '111', cliMsgId: '9001' } }, { data: { msgId: '222', cliMsgId: '9002' } }], hasMore: 0, lastMsgId: '111', isOld: 0 };
    },
    undo: async (payload, threadId, type) => { calls.undo.push({ payload, threadId, type }); return { status: 0 }; },
    ...overrides,
  };
  return { api, calls };
}

function adapter(api) {
  const a = new ZcaMessagingAdapter({ sendTimeoutMs: 1000 });
  a.api = api;
  return a;
}

test('gửi: trả messageId + refs của mọi tin (chữ + ảnh)', async () => {
  const { api } = fakeApi();
  const r = await adapter(api).sendGroupText('g1', 'xin chào');
  assert.equal(r.messageId, '111');
  assert.deepEqual(r.refs, [{ msgId: '111' }, { msgId: '222' }]);
});

test('resolveRefs: tìm cliMsgId qua getCloudMessage (có phân trang)', async () => {
  const { api } = fakeApi();
  const refs = await adapter(api).resolveRefs('g1', [{ msgId: '111' }, { msgId: '333' }], { maxPages: 2, retryDelayMs: 0 });
  assert.deepEqual(refs, [{ msgId: '111', cliMsgId: '9001' }, { msgId: '333' }]);
});

test('resolveRefs: tin chưa lên cloud → thử lại sau một chút', async () => {
  let n = 0;
  const { api } = fakeApi({
    getCloudMessage: async () => (++n === 1
      ? { groupMsgs: [], hasMore: 0 }
      : { groupMsgs: [{ data: { msgId: '111', cliMsgId: '9001' } }], hasMore: 0 }),
  });
  const refs = await adapter(api).resolveRefs('g1', [{ msgId: '111' }], { retryDelayMs: 5 });
  assert.deepEqual(refs, [{ msgId: '111', cliMsgId: '9001' }]);
});

test('recall: lỗi đọc tin của nhóm được báo rõ (không nuốt lỗi)', async () => {
  const err = Object.assign(new Error('Endpoint không tồn tại'), { name: 'ZcaApiError', code: 404 });
  const { api } = fakeApi({ getCloudMessage: async () => { throw err; } });
  const r = await adapter(api).recallGroupMessages('g1', [{ msgId: '111' }]);
  assert.equal(r.recalled, 0);
  assert.match(r.error, /Không đọc được tin gần đây/);
});

test('recall: gọi undo cho từng tin với ThreadType.Group', async () => {
  const { api, calls } = fakeApi();
  const r = await adapter(api).recallGroupMessages('g1', [{ msgId: '111' }, { msgId: '222', cliMsgId: '9002' }]);
  assert.deepEqual(r, { recalled: 2, total: 2, error: null });
  assert.deepEqual(calls.undo.map((c) => c.payload), [{ msgId: '111', cliMsgId: '9001' }, { msgId: '222', cliMsgId: '9002' }]);
  assert.equal(calls.undo[0].threadId, 'g1');
  assert.equal(calls.undo[0].type, 1);
});

test('recall: không tìm thấy tin → báo lỗi, không gọi undo', async () => {
  const { api, calls } = fakeApi({ getCloudMessage: async () => ({ groupMsgs: [], hasMore: 0 }) });
  const r = await adapter(api).recallGroupMessages('g1', [{ msgId: '999' }]);
  assert.equal(r.recalled, 0);
  assert.match(r.error, /Không tìm thấy/);
  assert.equal(calls.undo.length, 0);
});

test('gửi nhiều ảnh lỗi rõ ràng → uncertain (có thể đã tới một phần)', async () => {
  const err = Object.assign(new Error('Tham số không hợp lệ'), { name: 'ZcaApiError', code: 114 });
  const { api } = fakeApi({ sendMessage: async () => { throw err; } });
  const att = { data: Buffer.alloc(1), filename: 'a.png', size: 1, width: 1, height: 1 };
  await assert.rejects(adapter(api).sendGroupText('g1', 'x', [att, att]), DeliveryUncertainError);
});

test('lỗi phiên khi thu hồi → AuthExpiredError', async () => {
  const err = Object.assign(new Error('Phiên đăng nhập hết hạn'), { name: 'ZcaApiError' });
  const { api } = fakeApi({ undo: async () => { throw err; } });
  await assert.rejects(adapter(api).recallGroupMessages('g1', [{ msgId: '111', cliMsgId: '1' }]), AuthExpiredError);
});
