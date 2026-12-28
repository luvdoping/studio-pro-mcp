import { readFileSync, writeFileSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';

export const RETRYABLE_FS_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

export function isRetryableFsError(err) {
  return Boolean(err && typeof err.code === 'string' && RETRYABLE_FS_CODES.has(err.code));
}

const waitBuf = new Int32Array(new SharedArrayBuffer(4));

export function sleepSync(ms) {
  if (!(ms > 0)) return;
  Atomics.wait(waitBuf, 0, 0, Math.ceil(ms));
}

export function retryFsSync(fn, { retries = 6, baseDelayMs = 15, maxDelayMs = 120, sleep = sleepSync } = {}) {
  let attempt = 0;
  for (;;) {
    try {
      return fn();
    } catch (err) {
      if (!isRetryableFsError(err) || attempt >= retries) throw err;
      const delay = Math.min(maxDelayMs, baseDelayMs * (2 ** attempt));
      attempt += 1;
      sleep(delay);
    }
  }
}

export async function retryFsAsync(
  fn,
  { retries = 6, baseDelayMs = 15, maxDelayMs = 120, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {},
) {
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (!isRetryableFsError(err) || attempt >= retries) throw err;
      const delay = Math.min(maxDelayMs, baseDelayMs * (2 ** attempt));
      attempt += 1;
      await sleep(delay);
    }
  }
}

export function safeRenameSync(src, dest, opts = {}) {
  return retryFsSync(() => renameSync(src, dest), opts);
}

export function safeUnlinkSync(file, { ignoreNotFound = true, ignoreErrors = false, ...retryOpts } = {}) {
  try {
    retryFsSync(() => unlinkSync(file), retryOpts);
    return true;
  } catch (err) {
    if (ignoreNotFound && err?.code === 'ENOENT') return false;
    if (ignoreErrors) return false;
    throw err;
  }
}

export function safeRmSync(file, { force = true, ignoreErrors = false, ...retryOpts } = {}) {
  try {
    retryFsSync(() => rmSync(file, { force }), retryOpts);
    return true;
  } catch (err) {
    if (ignoreErrors) return false;
    throw err;
  }
}

export function safe(s) {
  const name = String(s).normalize('NFC');
  const clean = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[ .]+$/, '').slice(0, 100);
  if (clean && name === clean && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean)) return clean;
  return '_' + clean + '-' + createHash('sha256').update(name).digest('hex').slice(0, 16);
}

export function atomicWrite(file, data, opts = {}) {
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    retryFsSync(() => writeFileSync(tmp, data, { flag: 'wx', flush: true }), opts);
    safeRenameSync(tmp, file, opts);
  } finally {
    safeRmSync(tmp, { force: true, ignoreErrors: true, ...opts });
  }
}

export function readJsonWithRetry(
  file,
  { retries = 4, baseDelayMs = 10, maxDelayMs = 40, sleep = sleepSync } = {},
) {
  let attempt = 0;
  for (;;) {
    try {
      // Studio One's createTextFile writes a UTF-8 BOM.
      const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
      return JSON.parse(raw);
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      const transient = isRetryableFsError(err) || err instanceof SyntaxError;
      if (!transient || attempt >= retries) return null;
      const delay = Math.min(maxDelayMs, baseDelayMs * (2 ** attempt));
      attempt += 1;
      sleep(delay);
    }
  }
}
