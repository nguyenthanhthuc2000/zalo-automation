#!/usr/bin/env node
// Phase 2 — kiểm chứng zca-js với tài khoản & nhóm THỬ NGHIỆM.
// Hướng dẫn: docs/PHASE2_PROBE.md
//
//   npm run zalo:probe -- qr
//   npm run zalo:probe -- restore
//   npm run zalo:probe -- groups [--json]
//   npm run zalo:probe -- send <groupId> --text "nội dung" --yes
//   npm run zalo:probe -- send <groupId> --file tmp/long.txt --yes
//   npm run zalo:probe -- check [--interval 5] [--duration 30]
//
// Script KHÔNG bao giờ in cookie / imei / userAgent.

import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { Zalo, ThreadType, LoginQRCallbackEventType } from 'zca-js';
import { parseKey, sealJson, openJson } from '../src/utils/crypto.js';
import { safeErrorMessage } from '../src/utils/redact.js';

const TMP_DIR = path.resolve('tmp');
const QR_PATH = path.join(TMP_DIR, 'qr.png');
const CREDS_PATH = path.join(TMP_DIR, 'probe-credentials.enc');
const ENVELOPE_CONTEXT = 'zalo_probe';
const MAX_QR_ATTEMPTS = 3;
const GROUP_INFO_BATCH = 50;
const ZALO_OPTIONS = { selfListen: false, checkUpdate: false, logging: false };

const USAGE = `Cách dùng: npm run zalo:probe -- <lệnh> [tùy chọn]
  qr                                   Đăng nhập bằng QR, lưu credential đã mã hóa
  restore                              Đăng nhập lại từ credential đã lưu (process mới)
  groups [--json]                      Liệt kê nhóm (--json: ghi thêm tmp/groups.json)
  send <groupId> --text "..." --yes    Gửi tin text vào nhóm (--file <path> thay cho --text)
  check [--interval 5] [--duration 30] Gọi fetchAccountInfo định kỳ (phút) để đo độ bền phiên`;

// ---------- tiện ích ----------

const vnTime = (d = new Date()) =>
  new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh', hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).format(d);

const log = (...args) => console.log(`[${vnTime()}]`, ...args);

function describeError(err) {
  return {
    name: err?.name ?? 'Error',
    code: err?.code ?? null,
    message: safeErrorMessage(err, 400),
  };
}

function fail(message, code = 1) {
  console.error(`✖ ${message}`);
  process.exit(code);
}

function loadKey() {
  try {
    return parseKey(process.env.CREDENTIALS_ENCRYPTION_KEY);
  } catch (e) {
    fail(`${e.message}\n  Tạo khóa: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"  rồi điền vào .env`);
  }
}

function keyVersion() {
  const v = Number.parseInt(process.env.CREDENTIALS_KEY_VERSION ?? '1', 10);
  return Number.isInteger(v) && v > 0 ? v : 1;
}

async function saveCredentials(creds) {
  await mkdir(TMP_DIR, { recursive: true });
  const sealed = sealJson(creds, loadKey(), { context: ENVELOPE_CONTEXT, keyVersion: keyVersion() });
  await writeFile(CREDS_PATH, sealed, { mode: 0o600 });
  await chmod(CREDS_PATH, 0o600);
}

async function loadCredentials() {
  if (!existsSync(CREDS_PATH)) fail(`Chưa có ${path.relative(process.cwd(), CREDS_PATH)} — chạy lệnh "qr" trước.`);
  const text = await readFile(CREDS_PATH, 'utf8');
  try {
    return openJson(text, loadKey(), { context: ENVELOPE_CONTEXT });
  } catch (e) {
    fail(`${e.message}. Có thể CREDENTIALS_ENCRYPTION_KEY đã đổi — chạy lại "qr".`);
  }
}

async function describeAccount(api) {
  const ownId = api.getOwnId();
  let displayName = null;
  try {
    const info = await api.fetchAccountInfo();
    displayName = info?.profile?.displayName ?? info?.profile?.zaloName ?? null;
  } catch (e) {
    log('⚠ fetchAccountInfo lỗi:', describeError(e));
  }
  return { ownId, displayName };
}

async function restoreApi() {
  const creds = await loadCredentials();
  const started = Date.now();
  try {
    const api = await new Zalo(ZALO_OPTIONS).login(creds);
    log(`Đăng nhập lại từ credential đã lưu (${Date.now() - started} ms)`);
    return api;
  } catch (e) {
    console.error('✖ Không đăng nhập lại được:', describeError(e));
    console.error('  → Phiên có thể đã hết hạn hoặc bị hủy. Chạy lại "qr".');
    process.exit(2);
  }
}

// ---------- lệnh ----------

async function cmdQr() {
  loadKey(); // kiểm tra khóa TRƯỚC khi quét, tránh quét xong mới báo thiếu khóa
  await mkdir(TMP_DIR, { recursive: true });
  let attempts = 0;
  let credentialsSaved = false;

  const callback = (event) => {
    switch (event.type) {
      case LoginQRCallbackEventType.QRCodeGenerated:
        attempts += 1;
        event.actions.saveToFile(QR_PATH)
          .then(() => log(`QR (lần ${attempts}/${MAX_QR_ATTEMPTS}) đã lưu tại ${path.relative(process.cwd(), QR_PATH)} — mở file và quét bằng app Zalo trên điện thoại. QR hết hạn sau ~100 giây.`))
          .catch((e) => log('✖ Không lưu được QR:', describeError(e)));
        break;
      case LoginQRCallbackEventType.QRCodeScanned:
        log(`Đã quét bởi "${event.data?.display_name ?? '?'}" — hãy bấm XÁC NHẬN trên điện thoại.`);
        break;
      case LoginQRCallbackEventType.QRCodeExpired:
        if (attempts < MAX_QR_ATTEMPTS) {
          log('QR hết hạn, tạo QR mới…');
          event.actions.retry();
        } else {
          log('QR hết hạn quá số lần cho phép, dừng.');
          event.actions.abort();
        }
        break;
      case LoginQRCallbackEventType.QRCodeDeclined:
        log('Đăng nhập bị TỪ CHỐI trên điện thoại, dừng.');
        event.actions.abort();
        break;
      case LoginQRCallbackEventType.GotLoginInfo:
        // Lưu ngay (đã mã hóa). Không in ra màn hình.
        saveCredentials({
          cookie: event.data.cookie,
          imei: event.data.imei,
          userAgent: event.data.userAgent,
        })
          .then(() => {
            credentialsSaved = true;
            log(`Credential đã mã hóa và lưu tại ${path.relative(process.cwd(), CREDS_PATH)} (quyền 600).`);
          })
          .catch((e) => log('✖ Không lưu được credential:', describeError(e)));
        break;
      default:
        break;
    }
  };

  let api;
  try {
    api = await new Zalo(ZALO_OPTIONS).loginQR({ qrPath: QR_PATH }, callback);
  } catch (e) {
    fail(`Đăng nhập QR thất bại: ${JSON.stringify(describeError(e))}`, 2);
  }
  // Chờ lưu credential xong (callback chạy bất đồng bộ)
  for (let i = 0; i < 20 && !credentialsSaved; i += 1) await sleep(100);
  if (!credentialsSaved) fail('Đăng nhập được nhưng chưa lưu được credential.', 2);

  const account = await describeAccount(api);
  log('✔ Đăng nhập QR thành công:', account);
  log('Bước tiếp theo: npm run zalo:probe -- restore');
}

async function cmdRestore() {
  const api = await restoreApi();
  log('✔ Khôi phục phiên thành công:', await describeAccount(api));
}

async function cmdGroups({ json }) {
  const api = await restoreApi();
  const all = await api.getAllGroups();
  const ids = Object.keys(all?.gridVerMap ?? {});
  log(`getAllGroups: ${ids.length} nhóm`);

  const groups = [];
  for (let i = 0; i < ids.length; i += GROUP_INFO_BATCH) {
    const batch = ids.slice(i, i + GROUP_INFO_BATCH);
    try {
      const info = await api.getGroupInfo(batch);
      for (const id of batch) {
        const g = info?.gridInfoMap?.[id];
        groups.push({ id, name: g?.name ?? '(không rõ)', totalMember: g?.totalMember ?? null });
      }
    } catch (e) {
      log(`⚠ getGroupInfo lô ${i / GROUP_INFO_BATCH + 1} lỗi:`, describeError(e));
      for (const id of batch) groups.push({ id, name: '(lỗi)', totalMember: null });
    }
    if (i + GROUP_INFO_BATCH < ids.length) await sleep(1000);
  }

  groups.sort((a, b) => a.name.localeCompare(b.name, 'vi'));
  console.table(groups);
  if (json) {
    const out = path.join(TMP_DIR, 'groups.json');
    await writeFile(out, JSON.stringify(groups, null, 2));
    log(`Đã ghi ${path.relative(process.cwd(), out)}`);
  }
}

async function cmdSend(groupId, { text, file, yes }) {
  if (!groupId || !/^\d+$/.test(groupId)) fail('Thiếu hoặc sai <groupId> (chỉ gồm chữ số). Lấy từ lệnh "groups".');
  if (!text && !file) fail('Cần --text "..." hoặc --file <path>.');
  const content = file ? await readFile(file, 'utf8') : text;
  if (!content.trim()) fail('Nội dung rỗng.');
  if (!yes) fail('Đây là gửi THẬT. Thêm --yes để xác nhận.');

  const chars = [...content].length;
  log(`Chuẩn bị gửi ${chars} ký tự (${Buffer.byteLength(content)} byte) vào nhóm ${groupId}`);
  if (chars > 2000) log('⚠ Dài hơn giới hạn 2000 ký tự dự kiến của app — đang thử giới hạn thực tế.');

  const api = await restoreApi();
  const started = Date.now();
  try {
    const res = await api.sendMessage(content, groupId, ThreadType.Group);
    log(`✔ Gửi thành công sau ${Date.now() - started} ms. msgId =`, res?.message?.msgId ?? null);
  } catch (e) {
    console.error(`✖ Gửi thất bại sau ${Date.now() - started} ms:`, describeError(e));
    console.error('  → Dán dòng lỗi trên (name/code/message) vào báo cáo Phase 2.');
    process.exit(3);
  }
}

async function cmdCheck({ interval, duration }) {
  const everyMin = Number(interval);
  const totalMin = Number(duration);
  if (!(everyMin > 0) || !(totalMin > 0)) fail('--interval và --duration phải là số phút > 0');

  const api = await restoreApi();
  const rounds = Math.max(1, Math.floor(totalMin / everyMin) + 1);
  log(`Kiểm tra phiên ${rounds} lần, mỗi ${everyMin} phút. Ctrl+C để dừng.`);
  let okCount = 0;
  for (let i = 1; i <= rounds; i += 1) {
    const started = Date.now();
    try {
      const info = await api.fetchAccountInfo();
      okCount += 1;
      log(`#${i} ✔ phiên còn hiệu lực (${Date.now() - started} ms) — ${info?.profile?.displayName ?? ''}`);
    } catch (e) {
      log(`#${i} ✖ lỗi:`, describeError(e));
    }
    if (i < rounds) await sleep(everyMin * 60_000);
  }
  log(`Kết quả: ${okCount}/${rounds} lần thành công.`);
}

// ---------- main ----------

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      text: { type: 'string' },
      file: { type: 'string' },
      yes: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      interval: { type: 'string', default: '5' },
      duration: { type: 'string', default: '30' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const [command, arg1] = positionals;
  if (values.help || !command) {
    console.log(USAGE);
    return;
  }

  switch (command) {
    case 'qr': await cmdQr(); break;
    case 'restore': await cmdRestore(); break;
    case 'groups': await cmdGroups(values); break;
    case 'send': await cmdSend(arg1, values); break;
    case 'check': await cmdCheck(values); break;
    default: console.log(USAGE); process.exit(1);
  }
}

process.on('unhandledRejection', (e) => {
  console.error('✖ Lỗi không xử lý:', describeError(e));
  process.exit(1);
});

main()
  .then(() => process.exit(0)) // zca-js có thể giữ kết nối mở; thoát chủ động
  .catch((e) => fail(JSON.stringify(describeError(e))));
