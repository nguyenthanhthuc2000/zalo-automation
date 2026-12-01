#!/usr/bin/env node
// npm run user:create — tạo (hoặc đặt lại mật khẩu) tài khoản admin.
//   npm run user:create                       (hỏi tương tác, mật khẩu nhập ẩn)
//   npm run user:create -- --username admin   (chỉ hỏi mật khẩu)
//   npm run user:create -- --username admin --reset   (đặt lại mật khẩu)

import readline from 'node:readline';
import { parseArgs } from 'node:util';
import { loadDbConfig } from '../src/config/index.js';
import { createPool } from '../src/db/pool.js';
import { findUserByUsername, createUser, updatePassword } from '../src/repositories/usersRepo.js';
import { insertAudit } from '../src/repositories/auditRepo.js';
import { hashPassword, MIN_PASSWORD_LENGTH } from '../src/utils/password.js';

const { values } = parseArgs({
  options: { username: { type: 'string' }, reset: { type: 'boolean', default: false } },
});

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      rl._writeToOutput = (s) => {
        if (s.includes(question)) rl.output.write(s);
        else if (s === '\r\n' || s === '\n') rl.output.write(s);
        else rl.output.write('*');
      };
    }
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer);
    });
  });
}

const username = (values.username ?? (await ask('Tên đăng nhập: '))).trim();
if (!/^[a-zA-Z0-9_.-]{3,50}$/.test(username)) {
  console.error('✖ Tên đăng nhập 3–50 ký tự, chỉ gồm chữ, số, _ . -');
  process.exit(1);
}

const password = process.env.ADMIN_PASSWORD ?? (await ask(`Mật khẩu (≥ ${MIN_PASSWORD_LENGTH} ký tự): `, { hidden: true }));
if (!process.env.ADMIN_PASSWORD) {
  const again = await ask('Nhập lại mật khẩu: ', { hidden: true });
  if (again !== password) {
    console.error('✖ Mật khẩu nhập lại không khớp');
    process.exit(1);
  }
}

const pool = createPool(loadDbConfig(), { connectionLimit: 1 });
try {
  const passwordHash = await hashPassword(password);
  const existing = await findUserByUsername(pool, username);
  if (existing && !values.reset) {
    console.error(`✖ "${username}" đã tồn tại. Thêm --reset để đặt lại mật khẩu.`);
    process.exitCode = 1;
  } else if (existing) {
    await updatePassword(pool, existing.id, passwordHash);
    await insertAudit(pool, { userId: existing.id, action: 'user.password_reset', details: { via: 'cli' } });
    console.log(`✔ Đã đặt lại mật khẩu cho "${username}".`);
  } else {
    const id = await createUser(pool, { username, passwordHash, displayName: username });
    await insertAudit(pool, { userId: id, action: 'user.create', details: { via: 'cli' } });
    console.log(`✔ Đã tạo admin "${username}".`);
  }
} catch (e) {
  console.error('✖', e.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
