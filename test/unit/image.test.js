import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspectImage } from '../../src/utils/image.js';
import { parseAutoMessage } from '../../src/validators.js';
import { pngBuffer, jpegBuffer, webpVp8xBuffer } from '../fixtures.js';

test('nhận diện PNG / JPEG / WebP và đọc kích thước', () => {
  assert.deepEqual(inspectImage(pngBuffer(640, 480)), { ext: 'png', mime: 'image/png', width: 640, height: 480 });
  assert.deepEqual(inspectImage(jpegBuffer(800, 600)), { ext: 'jpg', mime: 'image/jpeg', width: 800, height: 600 });
  assert.deepEqual(inspectImage(webpVp8xBuffer(1024, 768)), { ext: 'webp', mime: 'image/webp', width: 1024, height: 768 });
});

test('từ chối file không phải ảnh, ảnh hỏng, ảnh quá lớn', () => {
  assert.equal(inspectImage(Buffer.from('<?php echo 1; ?>'.padEnd(64, ' '))), null);
  assert.equal(inspectImage(Buffer.from('GIF89a'.padEnd(64, '\0'))), null);
  assert.equal(inspectImage(pngBuffer(0, 10)), null);
  assert.equal(inspectImage(pngBuffer(20000, 10)), null);
  assert.equal(inspectImage(jpegBuffer(800, 600).subarray(0, 20)), null);
  assert.equal(inspectImage(null), null);
});

test('chu kỳ 1 phút hợp lệ khi tối thiểu = 1; nội dung trống cần có ảnh', () => {
  const ok = parseAutoMessage({ content: '', intervalMinutes: 1, startAt: '2030-01-01T08:00', enabled: true, attachmentIds: [3] }, { minIntervalMinutes: 1 });
  assert.equal(ok.intervalMinutes, 1);
  assert.deepEqual(ok.attachmentIds, [3]);
  assert.throws(
    () => parseAutoMessage({ content: '  ', intervalMinutes: 1, startAt: '2030-01-01T08:00', enabled: true }, { minIntervalMinutes: 1 }),
    (e) => /ít nhất 1 ảnh/.test(e.fields.content),
  );
  assert.throws(
    () => parseAutoMessage({ content: 'x', intervalMinutes: 0, startAt: '2030-01-01T08:00', enabled: true }, { minIntervalMinutes: 1 }),
    (e) => /tối thiểu 1 phút/.test(e.fields.intervalMinutes),
  );
  assert.throws(
    () => parseAutoMessage({ content: 'x', intervalMinutes: 5, startAt: '2030-01-01T08:00', enabled: true, attachmentIds: [1, 2, 3, 4, 5, 6] }, { minIntervalMinutes: 1 }),
    (e) => /Tối đa 5/.test(e.fields.attachmentIds),
  );
});
