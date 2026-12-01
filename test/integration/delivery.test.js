import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { testConfig, resetDatabase, seedConnectedAccount, seedGroup, seedAutoMessage, setSettings, jobs } from './helpers.js';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrator.js';
import { getAllSettings } from '../../src/repositories/settingsRepo.js';
import { MockMessagingAdapter } from '../../src/adapters/MockMessagingAdapter.js';
import {
  recoverInterruptedJobs, checkBlocked, claimScheduledJob, claimManualJob, executeJob, gapRemainingMs,
} from '../../src/services/deliveryService.js';
import { insertManualJob } from '../../src/repositories/jobsRepo.js';
import { storeUpload, bindAttachments, snapshotForAutoMessage, cleanupOrphans } from '../../src/services/attachmentService.js';
import { rm, unlink } from 'node:fs/promises';
import path from 'node:path';
import { pngBuffer, jpegBuffer } from '../fixtures.js';

let cfg;
let db;
const runtime = { sessionReady: true };
const quiet = { info() {}, warn() {}, error() {} };

before(async () => {
  cfg = testConfig();
  db = await resetDatabase(cfg);
});
after(async () => { await db.end(); });

beforeEach(async () => {
  await db.query('SET FOREIGN_KEY_CHECKS = 0');
  for (const t of ['message_jobs', 'message_attachments', 'group_auto_messages', 'zalo_groups', 'audit_logs']) await db.query(`TRUNCATE TABLE ${t}`);
  await db.query('SET FOREIGN_KEY_CHECKS = 1');
  await setSettings(db, {
    emergency_stop: false, daily_cap: 200, late_grace_minutes: 5, failure_pause_threshold: 3, min_gap_seconds: 20,
    send_window: { enabled: false, start: '07:00', end: '21:00' },
  });
  await seedConnectedAccount(db);
  runtime.sessionReady = true;
});

const sender = (mode = 'none') => new MockMessagingAdapter({ failureMode: mode, sendDelayMs: [1, 2] });

test('I1: chạy migration lần 2 không làm gì', async () => {
  const p = createPool(cfg, { multipleStatements: true, connectionLimit: 1 });
  try {
    assert.deepEqual(await runMigrations(p), []);
  } finally { await p.end(); }
});

test('gửi theo lịch: claim → sent, next_run_at neo theo lưới', async () => {
  const g = await seedGroup(db);
  const startAt = new Date(Date.now() - 60_000);
  const gamId = await seedAutoMessage(db, g.id, { startAt, interval: 30 });
  const settings = await getAllSettings(db);
  const claimed = await claimScheduledJob(db, settings, { adapterKind: 'mock' });
  assert.equal(claimed.type, 'job');
  const status = await executeJob({ db, sender: sender(), runtime, settings, log: quiet }, claimed.job);
  assert.equal(status, 'sent');
  const [[gam]] = await db.query('SELECT next_run_at, last_sent_at FROM group_auto_messages WHERE id = ?', [gamId]);
  assert.equal(new Date(gam.next_run_at).getTime(), startAt.getTime() + 30 * 60_000);
  assert.ok(gam.last_sent_at);
});

test('I2: 2 worker claim song song → chỉ 1 job', async () => {
  const g = await seedGroup(db);
  await seedAutoMessage(db, g.id);
  const settings = await getAllSettings(db);
  const db2 = createPool(cfg);
  try {
    const [a, b] = await Promise.all([
      claimScheduledJob(db, settings, { adapterKind: 'mock' }),
      claimScheduledJob(db2, settings, { adapterKind: 'mock' }),
    ]);
    const got = [a, b].filter((x) => x?.type === 'job');
    assert.equal(got.length, 1);
    assert.equal((await jobs(db)).length, 1);
  } finally { await db2.end(); }
});

test('I3: trùng (group, kind, scheduled_for) → không tạo job thứ 2', async () => {
  const g = await seedGroup(db);
  const startAt = new Date(Date.now() - 60_000);
  const gamId = await seedAutoMessage(db, g.id, { startAt });
  await db.execute(
    `INSERT INTO message_jobs (auto_message_id, group_id, kind, scheduled_for, content_snapshot, status)
     VALUES (?, ?, 'scheduled', ?, 'x', 'sent')`,
    [gamId, g.id, startAt],
  );
  const r = await claimScheduledJob(db, await getAllSettings(db), { adapterKind: 'mock' });
  assert.equal(r.type, 'skipped');
  assert.equal(r.reason, 'duplicate');
  assert.equal((await jobs(db)).length, 1);
});

test('I4: job đang sending khi khởi động → uncertain', async () => {
  const g = await seedGroup(db);
  await db.execute(
    "INSERT INTO message_jobs (group_id, kind, scheduled_for, content_snapshot, status) VALUES (?, 'scheduled', UTC_TIMESTAMP(3), 'x', 'sending')",
    [g.id],
  );
  assert.equal(await recoverInterruptedJobs(db), 1);
  assert.equal((await jobs(db))[0].status, 'uncertain');
});

test('I5: timeout → uncertain, không retry', async () => {
  const g = await seedGroup(db);
  await seedAutoMessage(db, g.id);
  const settings = await getAllSettings(db);
  const { job } = await claimScheduledJob(db, settings, { adapterKind: 'mock' });
  assert.equal(await executeJob({ db, sender: sender('timeout'), runtime, settings, log: quiet }, job), 'uncertain');
  assert.equal(await claimScheduledJob(db, settings, { adapterKind: 'mock' }), null); // không có job mới
});

test('I6: lỗi 3 lần liên tiếp → tự tạm dừng nhóm', async () => {
  const g = await seedGroup(db);
  const gamId = await seedAutoMessage(db, g.id);
  const settings = await getAllSettings(db);
  for (let i = 0; i < 3; i += 1) {
    await db.execute('UPDATE group_auto_messages SET next_run_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE id = ?', [gamId]);
    const r = await claimScheduledJob(db, settings, { adapterKind: 'mock' });
    assert.equal(r.type, 'job');
    assert.equal(await executeJob({ db, sender: sender('fail'), runtime, settings, log: quiet }, r.job), 'failed');
  }
  const [[gam]] = await db.query('SELECT is_enabled, paused_reason, consecutive_failures FROM group_auto_messages WHERE id = ?', [gamId]);
  assert.equal(gam.is_enabled, 0);
  assert.equal(gam.paused_reason, 'too_many_failures');
  assert.equal(gam.consecutive_failures, 3);
});

test('I7: phiên hết hạn → account expired, chặn gửi tiếp', async () => {
  const g = await seedGroup(db);
  await seedAutoMessage(db, g.id);
  const settings = await getAllSettings(db);
  const { job } = await claimScheduledJob(db, settings, { adapterKind: 'mock' });
  assert.equal(await executeJob({ db, sender: sender('auth_expired'), runtime, settings, log: quiet }, job), 'failed');
  const [[acc]] = await db.query('SELECT status FROM zalo_account');
  assert.equal(acc.status, 'expired');
  assert.match(await checkBlocked(db, settings, runtime), /hết hạn/);
});

test('I8: dừng khẩn cấp → bị chặn; bật giữa chừng → job bị hủy trước khi gửi', async () => {
  const g = await seedGroup(db);
  await seedAutoMessage(db, g.id);
  const settings = await getAllSettings(db);
  const { job } = await claimScheduledJob(db, settings, { adapterKind: 'mock' });
  await setSettings(db, { emergency_stop: true });
  const s = sender();
  assert.equal(await executeJob({ db, sender: s, runtime, settings, log: quiet }, job), 'cancelled');
  assert.equal(s.sent.length, 0);
  assert.equal(await checkBlocked(db, await getAllSettings(db), runtime), 'Đang dừng khẩn cấp');
});

test('I9: đạt trần ngày → bị chặn', async () => {
  const g = await seedGroup(db);
  await setSettings(db, { daily_cap: 2 });
  for (let i = 0; i < 2; i += 1) {
    await db.execute(
      `INSERT INTO message_jobs (group_id, kind, scheduled_for, content_snapshot, status, started_at)
       VALUES (?, 'scheduled', UTC_TIMESTAMP(3) - INTERVAL ? SECOND, 'x', 'sent', UTC_TIMESTAMP(3))`,
      [g.id, i + 1],
    );
  }
  assert.match(await checkBlocked(db, await getAllSettings(db), runtime), /trần 2/);
});

test('I10: nhóm chưa duyệt / đã rời → không được claim', async () => {
  const a = await seedGroup(db, { approved: false });
  const b = await seedGroup(db, { present: false });
  await seedAutoMessage(db, a.id);
  await seedAutoMessage(db, b.id);
  assert.equal(await claimScheduledJob(db, await getAllSettings(db), { adapterKind: 'mock' }), null);
});

test('I11: trễ quá late_grace → bỏ qua, nhảy tới mốc tương lai, không gửi bù', async () => {
  const g = await seedGroup(db);
  const startAt = new Date(Date.now() - 5 * 3600_000); // 5 giờ trước
  const gamId = await seedAutoMessage(db, g.id, { startAt, interval: 30 });
  const r = await claimScheduledJob(db, await getAllSettings(db), { adapterKind: 'mock' });
  assert.equal(r.type, 'skipped');
  assert.equal(r.reason, 'late');
  const [[gam]] = await db.query('SELECT next_run_at FROM group_auto_messages WHERE id = ?', [gamId]);
  assert.ok(new Date(gam.next_run_at) > new Date());
  assert.equal((await jobs(db)).length, 0);
});

test('khung giờ bật: mốc ngoài khung → bỏ qua', async () => {
  const g = await seedGroup(db);
  // Khung 1 phút đã qua trong ngày → mốc hiện tại chắc chắn ngoài khung
  const vnNow = new Date(Date.now() + 7 * 3600_000);
  const hh = String((vnNow.getUTCHours() + 12) % 24).padStart(2, '0');
  await setSettings(db, { send_window: { enabled: true, start: `${hh}:00`, end: `${hh}:01` } });
  await seedAutoMessage(db, g.id, { interval: 60 });
  const r = await claimScheduledJob(db, await getAllSettings(db), { adapterKind: 'mock' });
  assert.equal(r.type, 'skipped');
  assert.equal(r.reason, 'outside_window');
});

test('I12: gửi thử — gửi được; nhóm bị bỏ duyệt → failed', async () => {
  const g = await seedGroup(db);
  const gamId = await seedAutoMessage(db, g.id, { enabled: false });
  await insertManualJob(db, { autoMessageId: gamId, groupId: g.id, content: 'thử', userId: null });
  const r = await claimManualJob(db, { adapterKind: 'mock' });
  assert.equal(r.type, 'job');
  const settings = await getAllSettings(db);
  assert.equal(await executeJob({ db, sender: sender(), runtime, settings, log: quiet }, r.job), 'sent');

  await insertManualJob(db, { autoMessageId: gamId, groupId: g.id, content: 'thử 2', userId: null });
  await db.execute('UPDATE zalo_groups SET is_approved = 0 WHERE id = ?', [g.id]);
  assert.equal((await claimManualJob(db, { adapterKind: 'mock' })).type, 'rejected');
  const all = await jobs(db);
  assert.equal(all.at(-1).status, 'failed');
  assert.equal(all.at(-1).error_code, 'GROUP_NOT_ALLOWED');
});

test('khoảng cách tối thiểu giữa 2 lần gửi', async () => {
  const g = await seedGroup(db);
  await db.execute(
    "INSERT INTO message_jobs (group_id, kind, scheduled_for, content_snapshot, status, started_at) VALUES (?, 'scheduled', UTC_TIMESTAMP(3), 'x', 'sent', UTC_TIMESTAMP(3))",
    [g.id],
  );
  const wait = await gapRemainingMs(db, await getAllSettings(db));
  assert.ok(wait > 15_000 && wait <= 20_000, `wait=${wait}`);
});

test('chưa có phiên ở worker → bị chặn', async () => {
  runtime.sessionReady = false;
  assert.match(await checkBlocked(db, await getAllSettings(db), runtime), /chưa khôi phục/);
});

test('chu kỳ 1 phút: DB chấp nhận, gửi theo lịch, mốc kế = +1 phút', async () => {
  const g = await seedGroup(db);
  const startAt = new Date(Date.now() - 30_000);
  const gamId = await seedAutoMessage(db, g.id, { startAt, interval: 1 });
  const settings = await getAllSettings(db);
  const r = await claimScheduledJob(db, settings, { adapterKind: 'mock' });
  assert.equal(r.type, 'job');
  const [[gam]] = await db.query('SELECT next_run_at FROM group_auto_messages WHERE id = ?', [gamId]);
  assert.equal(new Date(gam.next_run_at).getTime(), startAt.getTime() + 60_000);
  await assert.rejects(db.execute('UPDATE group_auto_messages SET interval_minutes = 0 WHERE id = ?', [gamId]));
});

test('ảnh đính kèm: gắn vào cấu hình → snapshot trong job → mock nhận đủ ảnh', async () => {
  const g = await seedGroup(db);
  const gamId = await seedAutoMessage(db, g.id, { content: 'Kèm ảnh' });
  const a1 = await storeUpload(db, cfg, { buffer: pngBuffer(), originalname: 'a.png' }, null);
  const a2 = await storeUpload(db, cfg, { buffer: jpegBuffer(), originalname: 'b.jpg' }, null);
  await bindAttachments(db, gamId, [a2.id, a1.id], null);
  const snap = await snapshotForAutoMessage(db, gamId);
  assert.deepEqual(snap.map((s) => s.originalName), ['b.jpg', 'a.png']);

  const settings = await getAllSettings(db);
  const { job } = await claimScheduledJob(db, settings, { adapterKind: 'mock' });
  const s = sender();
  assert.equal(await executeJob({ db, sender: s, runtime, settings, log: quiet, cfg }, job), 'sent');
  assert.equal(s.sent[0].attachments, 2);
  const [[row]] = await db.query('SELECT JSON_LENGTH(attachments_snapshot) AS n FROM message_jobs WHERE id = ?', [job.id]);
  assert.equal(row.n, 2);
});

test('ảnh đính kèm bị mất file → job failed ATTACHMENT_MISSING, không gửi', async () => {
  const g = await seedGroup(db);
  const gamId = await seedAutoMessage(db, g.id);
  const a = await storeUpload(db, cfg, { buffer: pngBuffer(), originalname: 'x.png' }, null);
  await bindAttachments(db, gamId, [a.id], null);
  const [[att]] = await db.query('SELECT stored_name FROM message_attachments WHERE id = ?', [a.id]);
  await unlink(path.join(cfg.ATTACHMENTS_DIR, att.stored_name));
  const settings = await getAllSettings(db);
  const { job } = await claimScheduledJob(db, settings, { adapterKind: 'mock' });
  const s = sender();
  assert.equal(await executeJob({ db, sender: s, runtime, settings, log: quiet, cfg }, job), 'failed');
  assert.equal(s.sent.length, 0);
  assert.equal((await jobs(db)).at(-1).error_code, 'ATTACHMENT_MISSING');
});

test('bindAttachments: từ chối ảnh của người khác, >5 ảnh; gỡ ảnh cũ', async () => {
  const g = await seedGroup(db);
  const gamId = await seedAutoMessage(db, g.id);
  await db.execute("INSERT INTO users (username, password_hash) VALUES ('u1','x'), ('u2','x')");
  const [[u1]] = await db.query("SELECT id FROM users WHERE username='u1'");
  const [[u2]] = await db.query("SELECT id FROM users WHERE username='u2'");
  const mine = await storeUpload(db, cfg, { buffer: pngBuffer(), originalname: 'm.png' }, u1.id);
  const other = await storeUpload(db, cfg, { buffer: pngBuffer(), originalname: 'o.png' }, u2.id);
  await assert.rejects(bindAttachments(db, gamId, [other.id], u1.id), /không hợp lệ/);
  await assert.rejects(bindAttachments(db, gamId, [1, 2, 3, 4, 5, 6], u1.id), /Tối đa 5/);
  await bindAttachments(db, gamId, [mine.id], u1.id);
  await bindAttachments(db, gamId, [], u1.id);
  const [[r]] = await db.query('SELECT auto_message_id FROM message_attachments WHERE id = ?', [mine.id]);
  assert.equal(r.auto_message_id, null);
  await db.execute('DELETE FROM users');
});

test('dọn ảnh mồ côi quá 1 ngày', async () => {
  const a = await storeUpload(db, cfg, { buffer: pngBuffer(), originalname: 'old.png' }, null);
  await db.execute('UPDATE message_attachments SET created_at = UTC_TIMESTAMP(3) - INTERVAL 2 DAY WHERE id = ?', [a.id]);
  const r = await cleanupOrphans(db, cfg);
  assert.equal(r.rows, 1);
  await rm(cfg.ATTACHMENTS_DIR, { recursive: true, force: true });
});

async function sendDue(gamId, s, settings) {
  await db.execute('UPDATE group_auto_messages SET next_run_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE id = ?', [gamId]);
  const r = await claimScheduledJob(db, settings, { adapterKind: 'mock' });
  assert.equal(r.type, 'job');
  return { id: r.job.id, status: await executeJob({ db, sender: s, runtime, settings, log: quiet, cfg }, r.job) };
}

test('thu hồi tin trước: gửi tin mới thành công → tin cũ được thu hồi; tin mới giữ nguyên', async () => {
  const g = await seedGroup(db);
  const gamId = await seedAutoMessage(db, g.id, { recall: true });
  const settings = await getAllSettings(db);
  const s = sender();
  const first = await sendDue(gamId, s, settings);
  assert.equal(s.recalled, undefined); // lần đầu chưa có gì để thu hồi
  const second = await sendDue(gamId, s, settings);
  assert.equal(second.status, 'sent');
  const [[a]] = await db.query('SELECT recall_status, JSON_LENGTH(zalo_msg_refs) AS n FROM message_jobs WHERE id = ?', [first.id]);
  const [[b]] = await db.query('SELECT recall_status FROM message_jobs WHERE id = ?', [second.id]);
  assert.equal(a.recall_status, 'recalled');
  assert.equal(a.n, 1);
  assert.equal(b.recall_status, null);
  assert.equal(s.recalled.length, 1);
  const third = await sendDue(gamId, s, settings);
  const [[b2]] = await db.query('SELECT recall_status FROM message_jobs WHERE id = ?', [second.id]);
  assert.equal(b2.recall_status, 'recalled');
  assert.equal(third.status, 'sent');
});

test('thu hồi tắt → không thu hồi; gửi mới thất bại → tin cũ giữ nguyên', async () => {
  const g = await seedGroup(db);
  const gamId = await seedAutoMessage(db, g.id, { recall: false });
  const settings = await getAllSettings(db);
  const s = sender();
  const first = await sendDue(gamId, s, settings);
  await sendDue(gamId, s, settings);
  const [[a]] = await db.query('SELECT recall_status FROM message_jobs WHERE id = ?', [first.id]);
  assert.equal(a.recall_status, null);

  await db.execute('UPDATE group_auto_messages SET recall_previous = 1 WHERE id = ?', [gamId]);
  const failing = sender('fail');
  failing.recallGroupMessages = async () => { throw new Error('không được gọi'); };
  await sendDue(gamId, failing, settings);
  const [[last]] = await db.query("SELECT COUNT(*) AS n FROM message_jobs WHERE group_id = ? AND recall_status IS NOT NULL", [g.id]);
  assert.equal(last.n, 0);
});

test('thu hồi lỗi → ghi recall_status failed, tin mới vẫn sent', async () => {
  const g = await seedGroup(db);
  const gamId = await seedAutoMessage(db, g.id, { recall: true });
  const settings = await getAllSettings(db);
  const s = sender();
  const first = await sendDue(gamId, s, settings);
  s.recallGroupMessages = async () => ({ recalled: 0, total: 1, error: 'Không tìm thấy tin trong lịch sử nhóm' });
  const second = await sendDue(gamId, s, settings);
  assert.equal(second.status, 'sent');
  const [[a]] = await db.query('SELECT recall_status, recall_error FROM message_jobs WHERE id = ?', [first.id]);
  assert.equal(a.recall_status, 'failed');
  assert.match(a.recall_error, /lịch sử nhóm/);
});
