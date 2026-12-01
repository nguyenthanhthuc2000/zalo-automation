// Logger tối giản: 1 dòng/sự kiện, luôn đi qua redact().

import { redact, redactString } from './redact.js';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
let threshold = LEVELS[process.env.LOG_LEVEL] ?? LEVELS.info;

export function setLogLevel(level) {
  if (LEVELS[level]) threshold = LEVELS[level];
}

function write(level, scope, message, meta) {
  if (LEVELS[level] < threshold) return;
  const line = {
    t: new Date().toISOString(),
    level,
    scope,
    msg: redactString(String(message)),
    ...(meta === undefined ? {} : { meta: redact(meta) }),
  };
  const out = level === 'error' || level === 'warn' ? process.stderr : process.stdout;
  out.write(`${JSON.stringify(line)}\n`);
}

/** @param {string} scope */
export function createLogger(scope) {
  return {
    debug: (m, meta) => write('debug', scope, m, meta),
    info: (m, meta) => write('info', scope, m, meta),
    warn: (m, meta) => write('warn', scope, m, meta),
    error: (m, meta) => write('error', scope, m, meta),
  };
}
