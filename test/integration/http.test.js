// Test HTTP: auth, CSRF, header bảo mật, API cấu hình tin. Chạy app trên cổng ngẫu nhiên.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { testConfig, resetDatabase, seedConnectedAccount, seedGroup } from './helpers.js';
import { createApp } from '../../src/web/app.js';
import { createUser } from '../../src/repositories/usersRepo.js';
import { hashPassword } from '../../src/utils/password.js';
import { pngBuffer } from '../fixtures.js';

let server;
let base;
let db;
let sessionStore;
const PASSWORD = 'mat-khau-test-dai-123';

before(async () => {
  const cfg = testConfig();
  db = await resetDatabase(cfg);
  await createUser(db, { username: 'admin', passwordHash: await hashPassword(PASSWORD) });
  await seedConnectedAccount(db);
  const built = createApp({ cfg, db });
  sessionStore = built.sessionStore;
  server = http.createServer(built.app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((r) => server.close(r));
  await new Promise((r) => sessionStore.close(r));
  await db.end();
});

/** Client tối giản có cookie jar. */
function client() {
  const jar = new Map();
  const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const req = async function req(path, { method = 'GET', headers = {}, body, form } = {}) {
    const h = { cookie: cookieHeader(), ...headers };
    let payload;
    if (form) { h['content-type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(form).toString(); }
    if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + path, { method, headers: h, body: payload, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      jar.set(pair.slice(0, i), pair.slice(i + 1));
    }
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, json: () => JSON.parse(text) };
  };
  req.cookie = cookieHeader;
  return req;
}

const csrfFrom = (html) => /name="_csrf" value="([^"]+)"|name="csrf-token" content="([^"]+)"/.exec(html)?.slice(1).find(Boolean);

async function login(req, password = PASSWORD) {
  const page = await req('/login');
  return req('/login', { method: 'POST', form: { _csrf: csrfFrom(page.text), username: 'admin', password } });
}

test('chưa đăng nhập: trang → 302 /login, API → 401', async () => {
  const req = client();
  const page = await req('/');
  assert.equal(page.status, 302);
  assert.equal(page.headers.get('location'), '/login');
  assert.equal((await req('/api/status')).status, 401);
});

test('header bảo mật: CSP, không có x-powered-by', async () => {
  const res = await client()('/login');
  assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(res.headers.get('x-powered-by'), null);
});

test('đăng nhập sai → 401; đúng → 303 về /', async () => {
  const req = client();
  assert.equal((await login(req, 'sai-mat-khau-123456')).status, 401);
  const ok = await login(req);
  assert.equal(ok.status, 303);
  assert.equal((await req('/')).status, 200);
});

test('POST thiếu CSRF → 403', async () => {
  const req = client();
  await login(req);
  const res = await req('/api/groups/sync', { method: 'POST', body: {} });
  assert.equal(res.status, 403);
});

test('cấu hình tin: validate 422 tiếng Việt, lưu 200, version cũ → 409', async () => {
  const req = client();
  await login(req);
  const csrf = csrfFrom((await req('/')).text);
  const H = { 'x-csrf-token': csrf };
  const g = await seedGroup(db);

  const bad = await req(`/api/groups/${g.id}/auto-message`, { method: 'PUT', headers: H, body: { content: '   ', intervalMinutes: 5, startAt: 'x', enabled: true } });
  assert.equal(bad.status, 422);
  const fields = bad.json().error.fields;
  assert.match(fields.content, /trống/);
  assert.match(fields.intervalMinutes, /tối thiểu/);

  const body = { content: 'Xin chào', intervalMinutes: 60, startAt: '2030-01-01T08:00', enabled: true };
  const ok = await req(`/api/groups/${g.id}/auto-message`, { method: 'PUT', headers: H, body });
  assert.equal(ok.status, 200);
  assert.equal(ok.json().nextRunAt, '2030-01-01T01:00:00.000Z');

  const again = await req(`/api/groups/${g.id}/auto-message`, { method: 'PUT', headers: H, body: { ...body, version: 1 } });
  assert.equal(again.status, 200);
  const stale = await req(`/api/groups/${g.id}/auto-message`, { method: 'PUT', headers: H, body: { ...body, version: 1 } });
  assert.equal(stale.status, 409);
});

test('không lộ credential: HTML/JSON không chứa cookie/imei', async () => {
  await db.execute("UPDATE zalo_account SET credentials_ciphertext = 'zpw_sek_SECRET', credentials_iv = REPEAT('a', 12), credentials_tag = REPEAT('b', 16) WHERE id = 1");
  const req = client();
  await login(req);
  for (const path of ['/zalo', '/api/status', '/settings', '/']) {
    const res = await req(path);
    assert.ok(!res.text.includes('zpw_sek_SECRET'), path);
    assert.ok(!/"imei"|credentials_ciphertext/.test(res.text), path);
  }
});

test('upload ảnh: nhận PNG, từ chối file giả mạo; lưu cấu hình chỉ có ảnh; xem ảnh cần đăng nhập', async () => {
  const req = client();
  await login(req);
  const csrf = csrfFrom((await req('/')).text);
  const g = await seedGroup(db);

  const fd = new FormData();
  fd.append('files', new Blob([pngBuffer(320, 240)], { type: 'image/png' }), 'anh.png');
  const cookie = (await req('/api/status')).headers; // giữ jar
  void cookie;
  const up = await fetch(`${base}/api/attachments`, { method: 'POST', headers: { 'x-csrf-token': csrf, cookie: req.cookie() }, body: fd });
  assert.equal(up.status, 201);
  const { items } = await up.json();
  assert.equal(items[0].width, 320);

  const fake = new FormData();
  fake.append('files', new Blob([Buffer.from('not an image at all, just text'.padEnd(64))], { type: 'image/png' }), 'x.png');
  const bad = await fetch(`${base}/api/attachments`, { method: 'POST', headers: { 'x-csrf-token': csrf, cookie: req.cookie() }, body: fake });
  assert.equal(bad.status, 422);

  const save = await req(`/api/groups/${g.id}/auto-message`, {
    method: 'PUT', headers: { 'x-csrf-token': csrf },
    body: { content: '', intervalMinutes: 60, startAt: '2030-01-01T08:00', enabled: true, attachmentIds: [items[0].id] },
  });
  assert.equal(save.status, 200);
  const got = (await req(`/api/groups/${g.id}/auto-message`)).json();
  assert.equal(got.attachments.length, 1);

  const img = await req(items[0].url);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.equal((await client()(items[0].url)).status, 401);

  // Lịch sử: ảnh của lần gửi xem theo job, kể cả khi cấu hình đã bỏ ảnh
  const send = await req(`/api/groups/${g.id}/test-send`, { method: 'POST', headers: { 'x-csrf-token': csrf }, body: {} });
  assert.equal(send.status, 202);
  const { jobId } = send.json();
  await req(`/api/groups/${g.id}/auto-message`, {
    method: 'PUT', headers: { 'x-csrf-token': csrf },
    body: { content: 'chỉ chữ', intervalMinutes: 60, startAt: '2030-01-01T08:00', enabled: true, attachmentIds: [] },
  });
  const jobImg = await req(`/api/jobs/${jobId}/attachments/0`);
  assert.equal(jobImg.status, 200);
  assert.equal(jobImg.headers.get('content-type'), 'image/png');
  assert.equal((await req(`/api/jobs/${jobId}/attachments/1`)).status, 404);
  const hist = await req('/history');
  assert.ok(hist.text.includes(`/api/jobs/${jobId}/attachments/0`));
});
