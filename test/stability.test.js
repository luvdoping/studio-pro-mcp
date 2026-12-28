import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, utimesSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  retryFsSync,
  retryFsAsync,
  atomicWrite,
  readJsonWithRetry,
  safeUnlinkSync,
} from '../src/storage.js';
import { withMailbox, call } from '../src/bridge.js';
import { clearKnobCache, clearKnobPlans, setPluginKnobs } from '../src/knobs.js';
import { resetMidiCache } from '../src/midi.js';

function fsErr(code) {
  const e = new Error(`mock ${code}`);
  e.code = code;
  return e;
}

test('retryFsSync and retryFsAsync recover from EPERM/EBUSY/EACCES and fail fast on ENOENT', async () => {
  const codes = ['EPERM', 'EBUSY', 'EACCES'];
  let idx = 0;
  const delays = [];
  const val = retryFsSync(
    () => {
      if (idx < codes.length) throw fsErr(codes[idx++]);
      return 'ok';
    },
    { retries: 4, baseDelayMs: 5, maxDelayMs: 20, sleep: (ms) => delays.push(ms) },
  );
  assert.equal(val, 'ok');
  assert.deepEqual(delays, [5, 10, 20]);

  assert.throws(
    () => retryFsSync(() => { throw fsErr('ENOENT'); }, { retries: 3, sleep: () => assert.fail('must not retry ENOENT') }),
    (err) => err.code === 'ENOENT',
  );

  let aIdx = 0;
  const aVal = await retryFsAsync(
    async () => {
      if (aIdx++ < 2) throw fsErr('EBUSY');
      return 42;
    },
    { retries: 3, baseDelayMs: 1, maxDelayMs: 5, sleep: async () => {} },
  );
  assert.equal(aVal, 42);
});

test('atomicWrite writes cleanly and leaves zero .tmp files on success or failure', () => {
  const dir = mkdtempSync(join(tmpdir(), 's1-atomic-'));
  try {
    const target = join(dir, 'state.json');
    atomicWrite(target, '{"ok":true}\n');
    assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), { ok: true });
    assert.deepEqual(readdirSync(dir), ['state.json']);

    // Writing to a path whose target is an existing directory fails on renameSync
    // and must clean up its temporary file.
    const badDir = join(dir, 'subdir');
    atomicWrite(join(dir, 'dummy.json'), '1');
    // Force failure by passing a non-existent parent dir
    assert.throws(() => atomicWrite(join(dir, 'missing-parent', 'x.json'), 'data'));
    assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith('.tmp')), []);
    assert.equal(existsSync(badDir), false);
    assert.equal(safeUnlinkSync(join(dir, 'never-existed.json')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readJsonWithRetry strips BOM and retries transient SyntaxError', () => {
  const dir = mkdtempSync(join(tmpdir(), 's1-json-'));
  try {
    const file = join(dir, 'status.json');
    assert.equal(readJsonWithRetry(join(dir, 'missing.json')), null);

    writeFileSync(file, '\uFEFF{"protocol":2,"ok":true}\n');
    assert.deepEqual(readJsonWithRetry(file), { protocol: 2, ok: true });

    // Half-written JSON that resolves cleanly on the next read
    writeFileSync(file, '{"protocol":2,"ok":');
    let checks = 0;
    const parsed = readJsonWithRetry(file, {
      retries: 3,
      baseDelayMs: 1,
      sleep: () => {
        checks += 1;
        if (checks === 2) writeFileSync(file, '\uFEFF{"protocol":2,"ok":true}');
      },
    });
    assert.deepEqual(parsed, { protocol: 2, ok: true });
    assert.equal(checks, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('withMailbox reclaims dead-PID stale lock and never steals live-PID lock', async () => {
  const dir = mkdtempSync(join(tmpdir(), 's1-lock-'));
  try {
    const lock = join(dir, 'client.lock');
    const oldDate = new Date(Date.now() - 10000);

    // Dead PID (very high unlikely PID)
    writeFileSync(lock, '99999999');
    utimesSync(lock, oldDate, oldDate);
    let ran = false;
    await withMailbox(async () => { ran = true; }, dir);
    assert.equal(ran, true);
    assert.equal(existsSync(lock), false);

    // Live PID (our own PID) with old mtime must NOT be stolen
    writeFileSync(lock, String(process.pid));
    utimesSync(lock, oldDate, oldDate);
    let entered = false;
    const waiter = withMailbox(async () => {
      entered = true;
    }, dir);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(entered, false, 'live-PID lock must not be stolen');
    safeUnlinkSync(lock);
    await waiter;
    assert.equal(entered, true, 'waiter runs cleanly once lock is released');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('bridge call uses adaptive fast polling and does not leave request .tmp files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 's1-fast-'));
  const status = { protocol: 2, session: 's1', document: 'd1', heartbeat: Date.now(), clocks: { timer: 10 } };
  writeFileSync(join(dir, 'status.json'), '\uFEFF' + JSON.stringify(status));
  const timer = setInterval(() => {
    try {
      const req = JSON.parse(readFileSync(join(dir, 'request.json'), 'utf8'));
      writeFileSync(join(dir, 'response.json'), JSON.stringify({
        id: req.id, session: 's1', document: 'd1', ok: true, result: { pong: true },
      }));
    } catch {
      // waiting for request
    }
  }, 5);
  try {
    resetMidiCache();
    const res = await call('ping', {}, { dir, nudge: () => {} });
    assert.deepEqual(res, { pong: true });
    assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith('.tmp')), []);
  } finally {
    clearInterval(timer);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('setPluginKnobs reuses cache on preview and does targeted drift check on confirm', async () => {
  clearKnobCache();
  clearKnobPlans();

  const pages = [
    Array.from({ length: 64 }, (_, i) => ({
      knob: i, title: `P1_${i}`, value: 1000 + i, raw: 1000 + i, normalized: 0.2, min: 0, max: 10000, discrete: false, text: String(1000 + i),
    })),
    Array.from({ length: 64 }, (_, i) => ({
      knob: i, title: i === 5 ? 'TargetKnob' : `P2_${i}`, value: 5000, raw: 5000, normalized: 0.5, min: 0, max: 10000, discrete: false, text: '50.0',
    })),
    Array.from({ length: 64 }, (_, i) => ({
      knob: i, title: `P3_${i}`, value: 2000 + i, raw: 2000 + i, normalized: 0.3, min: 0, max: 10000, discrete: false, text: String(2000 + i),
    })),
  ];

  const pageCalls = [];
  let focusCalls = 0;
  const callMock = async (op, args = {}) => {
    if (op === 'inserts') return [{ channel: 'LEAD', inserts: [{ slot: 0, name: 'BigSynth' }] }];
    if (op === 'song') return { transport: { playing: false, recording: false } };
    if (op === 'knobFocus') {
      focusCalls += 1;
      return {
        hasGenericMapping: true,
        isFocus: true,
        method: 'selectClient',
        focusDevice: { name: 'BigSynth', fullName: 'BigSynth - LEAD' },
        beforeFocus: { name: 'BigSynth' },
        paging: { isAuto: true, mode: 2, pageNumber: 1, pageCount: 3 },
      };
    }
    if (op === 'knobPage') {
      const pg = args.page || 1;
      pageCalls.push(pg);
      return {
        isFocus: true,
        knobCount: 64,
        focusDevice: { name: 'BigSynth', fullName: 'BigSynth - LEAD' },
        paging: { isAuto: true, mode: 2, pageNumber: pg, pageCount: 3 },
        items: pages[pg - 1],
      };
    }
    if (op === 'knobSet') {
      const item = pages[args.page - 1][args.knob];
      item.value = args.raw;
      item.raw = args.raw;
      item.text = `${(args.raw / 100).toFixed(1)}`;
      return { page: args.page, knob: args.knob, title: item.title, writeMethod: 'alias.setValue', after: { raw: item.raw, normalized: item.raw / 10000, text: item.text } };
    }
    throw new Error(`unexpected op: ${op}`);
  };

  const deps = { settleMs: 1, statusFn: () => ({ session: 'ss1', document: 'dd1' }) };

  // 1st preview populates cache (scans all 3 pages)
  const prev1 = await setPluginKnobs(callMock, { channel: 'LEAD', slot: 0, preview: true, param: 'TargetKnob', raw: 6000 }, deps);
  assert.equal(pageCalls.length, 3);

  // 2nd preview hits cache and refreshes ONLY page 2!
  pageCalls.length = 0;
  const prev2 = await setPluginKnobs(callMock, { channel: 'LEAD', slot: 0, preview: true, param: 'TargetKnob', raw: 6000 }, deps);
  assert.deepEqual(pageCalls, [2]);

  // confirm focuses ONCE and checks ONLY page 2 (no full 3-page re-scan)
  pageCalls.length = 0;
  focusCalls = 0;
  const res = await setPluginKnobs(callMock, { channel: 'LEAD', slot: 0, preview: false, confirm: true, planId: prev2.planId, param: 'TargetKnob', raw: 6000 }, deps);
  assert.equal(focusCalls, 1);
  assert.deepEqual(pageCalls, [2, 2]); // 1 drift check + 1 post-write verify, never pages 1 or 3
  assert.equal(res.applied[0].after.raw, 6000);
  assert.ok(prev1.planId);
});
