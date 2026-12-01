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
  for (const t of ['message_jobs', 'group_auto_messages', 'zalo_groups', 'audit_logs']) await db.query(`TRUNCATE TABLE ${t}`);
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
