// Socket.IO: xác thực bằng session, phát trạng thái realtime bằng cách poll DB (docs/ARCHITECTURE.md §1).

import { Server } from 'socket.io';
import { getStatus } from '../services/adminService.js';
import { getPool } from '../db/pool.js';
import { jobsUpdatedSince } from '../repositories/jobsRepo.js';
import { commandsFinishedSince } from '../repositories/workerRepo.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('realtime');
const POLL_MS = 3000;
let io = null;
let timer = null;

export const getIo = () => io;

function allowedOrigins(cfg) {
  const base = new URL(cfg.APP_BASE_URL);
  const set = new Set([base.origin]);
  if (!cfg.isProduction) {
    for (const host of ['localhost', '127.0.0.1']) set.add(`${base.protocol}//${host}${base.port ? `:${base.port}` : ''}`);
  }
  return set;
}

/**
 * @param {import('node:http').Server} httpServer
 * @param {{ cfg: object, sessionMiddleware: Function }} deps
 */
export function attachRealtime(httpServer, { cfg, sessionMiddleware }) {
  const origins = allowedOrigins(cfg);
  io = new Server(httpServer, {
    serveClient: true,
    // Chặn cross-site WebSocket hijacking: chỉ nhận origin của chính app
    allowRequest: (req, cb) => {
      const origin = req.headers.origin;
      cb(null, !origin || origins.has(origin));
    },
  });
  io.engine.use(sessionMiddleware);
  io.use((socket, next) => {
    const user = socket.request.session?.user;
    if (!user) return next(new Error('unauthorized'));
    socket.data.userId = user.id;
    return next();
  });
  io.on('connection', async (socket) => {
    socket.join('admins');
    socket.join(`admin:${socket.data.userId}`);
    try {
      socket.emit('status:update', await getStatus());
    } catch (e) {
      log.warn('Không lấy được trạng thái', e);
    }
  });
  startBroadcaster();
  return io;
}

function startBroadcaster() {
  let lastStatus = '';
  let since = new Date(Date.now() - 1000);
  const seen = new Map(); // jobId → status đã phát
  let busy = false;

  timer = setInterval(async () => {
    if (busy || !io || io.engine.clientsCount === 0) return;
    busy = true;
    const pollStart = new Date();
    try {
      const status = await getStatus();
      const json = JSON.stringify({ ...status, worker: { ...status.worker, heartbeatAgeSec: undefined } });
      if (json !== lastStatus) {
        lastStatus = json;
        io.to('admins').emit('status:update', status);
      }
      const db = getPool();
      const checkFrom = new Date(since.getTime() - 2000);
      for (const j of await jobsUpdatedSince(db, checkFrom)) {
        if (seen.get(j.id) === j.status) continue;
        seen.set(j.id, j.status);
        io.to('admins').emit('job:updated', {
          id: j.id, groupId: j.group_id, groupName: j.group_name, status: j.status, kind: j.kind, finishedAt: j.finished_at,
        });
      }
      for (const c of await commandsFinishedSince(db, checkFrom)) {
        const key = `cmd:${c.id}`;
        if (seen.has(key)) continue;
        seen.set(key, c.status);
        io.to('admins').emit('command:done', { id: c.id, type: c.type, status: c.status, result: c.result });
      }
      if (seen.size > 2000) for (const k of [...seen.keys()].slice(0, 1000)) seen.delete(k);
      since = pollStart;
    } catch (e) {
      log.warn('Broadcaster lỗi', e);
    } finally {
      busy = false;
    }
  }, POLL_MS);
}

export async function closeRealtime() {
  if (timer) clearInterval(timer);
  timer = null;
  if (io) await new Promise((resolve) => io.close(() => resolve()));
  io = null;
}
