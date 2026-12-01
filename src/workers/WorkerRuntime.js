// Vòng đời worker: khôi phục phiên, tick gửi tin, xử lý lệnh, heartbeat, dọn dẹp, tắt gọn.

import os from 'node:os';
import cron from 'node-cron';
import { setTimeout as sleep } from 'node:timers/promises';
import { withTransaction } from '../db/pool.js';
import { createConnectionAdapter, pickSender, MockMessagingAdapter } from '../adapters/index.js';
import { AuthExpiredError } from '../adapters/errors.js';
import { DecryptError } from '../utils/crypto.js';
import { getAllSettings } from '../repositories/settingsRepo.js';
import { getAccountWithCredentials, setAccountStatus, touchChecked, clearCredentials } from '../repositories/zaloAccountRepo.js';
import { syncGroups } from '../repositories/groupsRepo.js';
import {
  setWorkerState, heartbeat, claimCommand, finishCommand, failStaleCommands,
} from '../repositories/workerRepo.js';
import { insertAudit } from '../repositories/auditRepo.js';
import { openCredentials } from '../services/credentials.js';
import {
  recoverInterruptedJobs, checkBlocked, gapRemainingMs, claimManualJob, claimScheduledJob, executeJob, cleanupOldData,
} from '../services/deliveryService.js';
import { safeErrorMessage } from '../utils/redact.js';
import { cleanupOrphans } from '../services/attachmentService.js';

const SESSION_CHECK_MS = 10 * 60_000;
const RECONNECT_RETRY_MS = 60_000;
const MAX_JOBS_PER_TICK = 50;

export class WorkerRuntime {
  /**
   * @param {{ cfg: object, db: import('mysql2/promise').Pool, log: object, connection?: object, mockSender?: object }} deps
   */
  constructor({ cfg, db, log, connection, mockSender }) {
    this.cfg = cfg;
    this.db = db;
    this.log = log;
    this.connection = connection ?? createConnectionAdapter(cfg, log);
    this.mockSender = mockSender ?? (this.connection instanceof MockMessagingAdapter
      ? this.connection
      : new MockMessagingAdapter({ failureMode: cfg.MOCK_FAILURE_MODE, log }));
    this.runtime = { sessionReady: false };
    this.stopping = false;
    this.ticking = null;
    this.tasks = [];
    this.timers = [];
    this.lastConnectAttempt = 0;
    this.lastBlocked = undefined;
    this.abort = new AbortController();
  }

  async start() {
    const { db } = this;
    await setWorkerState(db, {
      status: 'starting', pid: process.pid, hostname: os.hostname().slice(0, 255),
      started_at: new Date(), heartbeat_at: new Date(), adapter: this.connection.kind, message: null,
    });
    const recovered = await recoverInterruptedJobs(db);
    if (recovered) {
      this.log.warn(`Đã chuyển ${recovered} job đang gửi dở sang "không chắc chắn"`);
      await insertAudit(db, { action: 'worker.recovered', details: { recovered } });
    }
    await failStaleCommands(db);
    await this.connectSession();

    const every = this.cfg.WORKER_TICK_SECONDS;
    const expr = every === 60 ? '0 * * * * *' : `*/${every} * * * * *`;
    this.tasks.push(cron.schedule(expr, () => this.tick(), { noOverlap: true, name: 'tick' }));
    this.tasks.push(cron.schedule('0 3 * * *', () => this.cleanup(), { timezone: 'Asia/Ho_Chi_Minh', noOverlap: true, name: 'cleanup' }));
    this.timers.push(setInterval(() => this.beat(), this.cfg.WORKER_HEARTBEAT_SECONDS * 1000));
    this.timers.push(setInterval(() => this.checkSession(), SESSION_CHECK_MS));

    await setWorkerState(db, { status: 'running' });
    await this.beat();
    this.log.info('Worker đã chạy', { adapter: this.connection.kind, tickSeconds: every });
    this.tick();
  }

  async beat() {
    try {
      await heartbeat(this.db, { message: this.lastBlocked ?? null, adapter: this.connection.kind });
    } catch (e) {
      this.log.error('Heartbeat lỗi', e);
    }
  }

  /** Khôi phục phiên Zalo từ credential đã mã hóa. */
  async connectSession() {
    this.lastConnectAttempt = Date.now();
    this.runtime.sessionReady = false;
    const row = await getAccountWithCredentials(this.db);
    if (!row?.credentials_ciphertext || !['connected', 'error'].includes(row.status)) return;
    let creds;
    try {
      creds = openCredentials(row, this.cfg);
    } catch (e) {
      const msg = e instanceof DecryptError
        ? 'Không giải mã được credential (CREDENTIALS_ENCRYPTION_KEY đã đổi?) — hãy quét QR lại'
        : safeErrorMessage(e);
      await setAccountStatus(this.db, 'error', { lastError: msg });
      this.log.error(msg);
      return;
    }
    // Phiên tạo ở chế độ mock không dùng được với Zalo thật (và ngược lại) → bỏ, yêu cầu quét QR lại
    if (Boolean(creds?.mock) !== (this.connection.kind === 'mock')) {
      await clearCredentials(this.db);
      await insertAudit(this.db, { action: 'zalo.session_mode_mismatch', details: { adapter: this.connection.kind } });
      this.log.warn(`Phiên đã lưu không thuộc chế độ ${this.connection.kind} — đã xóa, cần quét QR lại`);
      creds = null;
      return;
    }
    try {
      const info = await this.connection.connectFromCredentials(creds);
      this.runtime.sessionReady = true;
      await setAccountStatus(this.db, 'connected', { checked: true });
      this.log.info('Đã khôi phục phiên Zalo', { uid: info.uid });
    } catch (e) {
      const msg = safeErrorMessage(e);
      if (e instanceof AuthExpiredError) {
        await setAccountStatus(this.db, 'expired', { lastError: msg });
        await insertAudit(this.db, { action: 'zalo.expired', details: { message: msg } });
        this.log.warn('Phiên Zalo hết hạn khi khôi phục', { message: msg });
      } else {
        await setAccountStatus(this.db, 'connected', { lastError: `Tạm thời không kết nối được: ${msg}` });
        this.log.warn('Không khôi phục được phiên (sẽ thử lại)', { message: msg });
      }
    } finally {
      creds = null;
    }
  }

  async checkSession() {
    if (!this.runtime.sessionReady || this.stopping) return;
    try {
      await this.connection.checkSession();
      await touchChecked(this.db);
    } catch (e) {
      if (e instanceof AuthExpiredError) {
        this.runtime.sessionReady = false;
        await setAccountStatus(this.db, 'expired', { lastError: safeErrorMessage(e) });
        await insertAudit(this.db, { action: 'zalo.expired', details: { message: safeErrorMessage(e) } });
        this.log.warn('Kiểm tra phiên: hết hạn');
      } else {
        this.log.warn('Kiểm tra phiên lỗi tạm thời', { message: safeErrorMessage(e) });
      }
    }
  }

  tick() {
    if (this.stopping || this.ticking) return this.ticking;
    this.ticking = this.#tick()
      .catch((e) => this.log.error('Tick lỗi', e))
      .finally(() => { this.ticking = null; });
    return this.ticking;
  }

  async #tick() {
    const { db } = this;
    await setWorkerState(db, { last_tick_at: new Date() });
    await this.processCommands();

    // Phiên chưa sẵn sàng → thử kết nối lại định kỳ
    if (!this.runtime.sessionReady && Date.now() - this.lastConnectAttempt > RECONNECT_RETRY_MS) {
      await this.connectSession();
    }

    for (let i = 0; i < MAX_JOBS_PER_TICK && !this.stopping; i += 1) {
      const settings = await getAllSettings(db);
      const blocked = await checkBlocked(db, settings, this.runtime);
      if (blocked !== this.lastBlocked) {
        this.lastBlocked = blocked;
        await this.beat();
      }
      if (blocked) return;

      const wait = await gapRemainingMs(db, settings);
      if (wait > 0) {
        // Chờ trong phạm vi 1 tick; quá thì để tick sau
        if (wait > this.cfg.WORKER_TICK_SECONDS * 1000) return;
        try { await sleep(wait, undefined, { signal: this.abort.signal }); } catch { return; }
        continue;
      }

      const sender = pickSender(this.connection, this.mockSender, settings);
      const adapterKind = sender.kind;
      const manual = await claimManualJob(db, { adapterKind });
      let claimed = manual?.type === 'job' ? manual : null;
      if (!claimed) {
        if (manual?.type === 'rejected') continue;
        const scheduled = await claimScheduledJob(db, settings, { adapterKind, now: new Date() });
        if (!scheduled) return; // không còn gì đến hạn
        if (scheduled.type === 'skipped') {
          this.log.info('Bỏ qua mốc', { autoMessageId: scheduled.autoMessageId, reason: scheduled.reason });
          continue;
        }
        claimed = scheduled;
      }
      this.inFlight = executeJob({ db, sender, runtime: this.runtime, settings, log: this.log, cfg: this.cfg }, claimed.job);
      try { await this.inFlight; } finally { this.inFlight = null; }
    }
  }

  async processCommands() {
    for (;;) {
      if (this.stopping) return;
      const cmd = await withTransaction((conn) => claimCommand(conn), this.db);
      if (!cmd) return;
      let status = 'done';
      let result = null;
      try {
        result = await this.runCommand(cmd);
      } catch (e) {
        status = 'failed';
        result = { error: safeErrorMessage(e, 300) };
        this.log.warn(`Lệnh ${cmd.type} lỗi`, result);
      }
      await finishCommand(this.db, cmd.id, status, result);
    }
  }

  async runCommand(cmd) {
    switch (cmd.type) {
      case 'reload_session':
        await this.connection.disconnect();
        await this.connectSession();
        return { sessionReady: this.runtime.sessionReady };
      case 'disconnect':
        await this.connection.disconnect();
        this.runtime.sessionReady = false;
        return { ok: true };
      case 'sync_groups': {
        if (!this.runtime.sessionReady) throw new Error('Worker chưa có phiên Zalo');
        const groups = await this.connection.listGroups();
        const summary = await withTransaction((conn) => syncGroups(conn, groups), this.db);
        await insertAudit(this.db, { action: 'group.sync', details: { total: groups.length, ...summary } });
        return { total: groups.length, ...summary };
      }
      default:
        throw new Error(`Lệnh không hỗ trợ: ${cmd.type}`);
    }
  }

  async cleanup() {
    try {
      const settings = await getAllSettings(this.db);
      const r = await cleanupOldData(this.db, settings.history_retention_days);
      const att = await cleanupOrphans(this.db, this.cfg);
      this.log.info('Dọn dữ liệu cũ', { ...r, attachments: att });
    } catch (e) {
      this.log.error('Dọn dữ liệu lỗi', e);
    }
  }

  /** Tắt gọn: ngừng nhận việc mới, chờ lần gửi đang dở. */
  async stop() {
    if (this.stopping) return;
    this.stopping = true;
    this.log.info('Worker đang dừng…');
    for (const t of this.tasks) t.stop();
    for (const t of this.timers) clearInterval(t);
    await setWorkerState(this.db, { status: 'stopping' }).catch(() => {});
    this.abort.abort();
    const grace = this.cfg.SHUTDOWN_GRACE_SECONDS * 1000;
    if (this.ticking) {
      await Promise.race([this.ticking, sleep(grace)]);
    }
    await this.connection.disconnect().catch(() => {});
    await setWorkerState(this.db, { status: 'stopped', message: null }).catch(() => {});
    this.log.info('Worker đã dừng');
  }
}
