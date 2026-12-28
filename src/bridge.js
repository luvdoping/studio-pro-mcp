// Client side of the file mailbox (see device/StudioOneMCP/BridgeComponent.js).
import { readFileSync, writeFileSync, statSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { mailboxDir } from './paths.js';
import { nudge as midiNudge } from './midi.js';
import { atomicWrite, isRetryableFsError, readJsonWithRetry, safeUnlinkSync } from './storage.js';

const RENUDGE_MS = 150;
const STALE_LOCK_MS = 5000;

const readJson = (p) => {
  try {
    // Studio One's createTextFile writes a UTF-8 BOM.
    return JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
};

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err?.code === 'ESRCH') return false;
    return true;
  }
}

function tryReclaimStaleLock(lock) {
  try {
    const st = statSync(lock);
    if (Date.now() - st.mtimeMs <= STALE_LOCK_MS) return false;
    const raw = readFileSync(lock, 'utf8').trim();
    if (!/^\d+$/.test(raw)) return false;
    const pid = Number(raw);
    if (!Number.isInteger(pid) || pid <= 0 || isPidAlive(pid)) return false;
    safeUnlinkSync(lock, { ignoreNotFound: true, ignoreErrors: true });
    return true;
  } catch {
    return false;
  }
}

// The bridge only runs when nudged, so status.json says whether it has loaded,
// not whether it is alive; call('ping') is the liveness check.
export function bridgeStatus(dir = mailboxDir) {
  const s = readJsonWithRetry(join(dir, 'status.json'));
  if (!s) return { loaded: false, reason: 'No status.json yet — is the MCP Bridge device added in Studio One (Studio One → Preferences / Options → External Devices)?' };
  if (s.closed) return { loaded: false, reason: 'Studio One closed the bridge (song or app closed).', ...s };
  return { loaded: true, ...s };
}

const context = new AsyncLocalStorage();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Exclusive creation is cross-process. Never steal a live lock during a slow bounce.
export async function withMailbox(fn, dir = mailboxDir) {
  if (context.getStore()) return fn();
  mkdirSync(dir, { recursive: true });
  const initial = bridgeStatus(dir);
  const lock = join(dir, 'client.lock');
  const deadline = Date.now() + 10000;
  let attempt = 0;
  for (;;) {
    try {
      writeFileSync(lock, String(process.pid), { flag: 'wx' });
      break;
    } catch (e) {
      const retryable = e.code === 'EEXIST' || isRetryableFsError(e);
      if (!retryable) throw e;
      if (e.code === 'EEXIST' && tryReclaimStaleLock(lock)) continue;
      if (Date.now() >= deadline) {
        throw new Error('Mailbox busy. Check owner PID in ' + lock + ' before clearing a stale lock.');
      }
      const waitMs = attempt === 0 ? 15 : attempt === 1 ? 25 : 40;
      attempt += 1;
      await sleep(waitMs);
    }
  }
  const state = {
    dir,
    ensuredDir: true,
    queue: Promise.resolve(),
    identity: initial.loaded && initial.protocol === 2 ? JSON.stringify([initial.session, initial.document]) : undefined,
  };
  try {
    return await context.run(state, fn);
  } finally {
    await state.queue;
    safeUnlinkSync(lock, { ignoreNotFound: true, ignoreErrors: false });
  }
}

const legacyReads = new Set(['ping', 'channels', 'song', 'tracks', 'inserts', 'sends', 'listCommands', 'meters', 'notes', 'plugins', 'pluginParams']);

// One request in flight at a time: the mailbox has a single slot.
export function call(op, args = {}, { timeoutMs = 5000, maxMs=0, staleMs=15000, session:expectedSession, document:expectedDocument, dir = mailboxDir, nudge = midiNudge } = {}) {
  const state = context.getStore();
  if (!state) return withMailbox(() => call(op, args, { timeoutMs, maxMs, staleMs, session:expectedSession, document:expectedDocument, dir, nudge }), dir);
  const run = async () => {
    const status = bridgeStatus(dir);
    if (!status.loaded) throw new Error(`Studio One bridge not loaded: ${status.reason}`);
    if (!state.ensuredDir || state.dir !== dir) {
      mkdirSync(dir, { recursive: true });
    }
    if (status.protocol !== 2 && !legacyReads.has(op) && !(op === 'command' && args.checkOnly === true)) {
      throw new Error('Update MCP Bridge to protocol 2 before editing');
    }
    const { session, document } = status;
    if ((expectedSession && expectedSession !== session) || (expectedDocument && expectedDocument !== document))
      throw new Error('Session or document changed, preview again');
    if (status.protocol === 2 && (!session || !document)) throw new Error('Incomplete bridge identity');
    if (status.protocol === 2 && !legacyReads.has(op) && (!Number.isFinite(status.heartbeat) || Math.abs(Date.now()-status.heartbeat) > 10000)) {
      throw new Error('Stale bridge heartbeat');
    }
    const identity = JSON.stringify([session, document]);
    state.identity ??= identity;
    if (identity !== state.identity) throw new Error('Session or document changed, operation stopped');
    const expires = Date.now() + Math.min(timeoutMs, 60000);
    const id = randomUUID();
    atomicWrite(join(dir, 'request.json'), JSON.stringify({ id, op, args, session, document, expires, expiresAt:expires }) + '\n');
    const started = Date.now();
    const deadline = started + timeoutMs;
    const hasSurfaceTimer = status.protocol === 2 && Number(status.clocks?.timer) > 0;
    const isDefaultNudge = nudge === midiNudge;
    let lastNudge = 0;
    let nudgeError = null;
    function rendering() {
      if (!maxMs || Date.now()-started >= maxMs) return false;
      const fresh = bridgeStatus(dir);
      return fresh.loaded && fresh.session === session && fresh.document === document &&
        Date.now() - fresh.heartbeat < staleMs;
    }
    while (Date.now() < deadline || rendering()) {
      const now = Date.now();
      const skipRenudge = hasSurfaceTimer && isDefaultNudge && nudgeError !== null;
      if (!skipRenudge && now - lastNudge >= RENUDGE_MS) {
        // Best-effort: on Studio Pro 8 the device's own surface timer polls the
        // mailbox, so a missing MIDI loopback is not fatal — the response still
        // arrives within the timer interval. The nudge only speeds older Studio
        // One versions (5/6) that have no script timer.
        try { nudge(); } catch (e) { nudgeError = e; }
        lastNudge = now;
      }
      await sleep(now - started < 120 ? 8 : 20);
      const res = readJson(join(dir, 'response.json'));
      if (res && res.id === id) {
        if ((status.protocol === 2 && res.document !== document) || ((status.protocol === 2 || status.scopedRequests) && res.session !== session)) {
          throw new Error('Unexpected response session/document');
        }
        if (!res.ok) throw new Error(`Studio One: ${res.error}`);
        return res.result;
      }
    }
    const err = new Error(
      `Studio One did not answer "${op}" within ${timeoutMs}ms. Is it running, with a song open and the MCP Bridge device added?` +
        (nudgeError ? ` (MIDI nudge unavailable — ${nudgeError.message} — relying on the device's surface timer.)` : ''),
    );
    err.code = "BRIDGE_TIMEOUT";
    throw err;
  };
  const p = state.queue.then(run, run);
  state.queue = p.catch(() => {});
  return p;
}
