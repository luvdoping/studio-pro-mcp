import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { dataDir } from './paths.js';
import { atomicWrite, isRetryableFsError, retryFsSync, safeUnlinkSync } from './storage.js';

export const inspectorDir = join(dataDir, 'inspector');
const protocol = 1;
function read(path) {
  try {
    if (statSync(path).size > 65536) return null;
    return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}
function current(r, ttl) {
  const age = Date.now() - r?.timeMs;
  return r?.protocol === protocol && r.resident === true && typeof r.session === 'string' &&
    r.session.length > 0 && Number.isSafeInteger(r.timeMs) && age >= -250 && age <= ttl &&
    Array.isArray(r.instances) && r.instances.length <= 16;
}
export function heartbeat(dir = inspectorDir) {
  const hb = read(join(dir, 'heartbeat.json'));
  return current(hb, 5000) ? hb : null;
}

// One slot shared by concurrent Node clients. Expired locks from a crashed
// process can be reclaimed after the request deadline.
async function lease(path, id) {
  const deadline = Date.now() + 4800;
  let attempt = 0;
  while (Date.now() < deadline) {
    try {
      writeFileSync(path, id, { flag: 'wx' });
      return;
    } catch (e) {
      if (e.code !== 'EEXIST' && !isRetryableFsError(e)) throw e;
      if (e.code === 'EEXIST') {
        try {
          if (Date.now() - statSync(path).mtimeMs > 4000) {
            safeUnlinkSync(path, { ignoreNotFound: true, ignoreErrors: true });
          }
        } catch (err) {
          if (err.code !== 'ENOENT' && !isRetryableFsError(err)) throw err;
        }
      }
      const waitMs = attempt === 0 ? 15 : attempt === 1 ? 25 : 35;
      attempt += 1;
      await delay(waitMs);
    }
  }
  throw Error('Inspector mailbox busy');
}

export async function exchange(op = 'snapshot', args = {}, dir = inspectorDir) {
  const id = randomUUID();
  const lock = join(dir, 'client.lock');
  await lease(lock, id);
  try {
    const hb = heartbeat(dir);
    if (!hb) throw Error('Inspector heartbeat stale or missing');
    const expires = Date.now() + 2400;
    const message = { protocol, id, session: hb.session, expires, op, args };
    const raw = JSON.stringify(message);
    if (Buffer.byteLength(raw) > 32768) throw Error('Inspector request too large');
    atomicWrite(join(dir, 'request.json'), raw);
    const started = Date.now();
    while (Date.now() < expires) {
      const r = read(join(dir, 'response.json'));
      if (r?.id === id && r.session === hb.session && current(r, 2400)) {
        if (r.error) throw Error('Inspector: ' + r.error);
        if (heartbeat(dir)?.session !== hb.session) throw Error('Inspector session changed');
        return { ...r, transport: 'file' };
      }
      await delay(Date.now() - started < 120 ? 10 : 25);
    }
    throw Error('No matching inspector response. Check McpAudioAnalyzer --resident');
  } finally {
    try {
      const owner = retryFsSync(() => readFileSync(lock, 'utf8'), { retries: 3, baseDelayMs: 10, maxDelayMs: 40 });
      if (owner === id) safeUnlinkSync(lock, { ignoreNotFound: true, ignoreErrors: false });
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
}
