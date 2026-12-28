import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deviceDir, fakeDocument, fakeHost, loadCore, MAILBOX } from './helpers/s1host.js';

const mcpEditSource = readFileSync(
  fileURLToPath(new URL('../device/EditTasks/package/McpEdit.js', import.meta.url)),
  'utf8',
);

const plain = (v) => JSON.parse(JSON.stringify(v));

function makePartEvent({ name, start, end, notes = [] }) {
  return {
    name,
    startTime: { seconds: start, musical: start * 2 },
    endTime: { seconds: end, musical: end * 2 },
    isMuted: 0,
    createSequenceIterator: () => {
      let i = 0;
      return {
        done: () => i >= notes.length,
        next: () => notes[i++] || null,
      };
    },
  };
}

function setupPartBridge({
  tracks = [],
  tempo = 120,
  playing = false,
  loopEnabled = true,
  loopStart = 1,
  loopEnd = 5,
  positionSeconds = 3.5,
  insertShouldCreate = true,
  onInsert = null,
  onEditTask = null,
} = {}) {
  const doc = fakeDocument({ title: 'PartTest', tracks, tempo });
  const tp = doc.urls['://hostapp/DocumentManager/ActiveDocument/Environment/TransportPanel'];
  const p = (n) => tp.findParameter(n);
  p('start').setValue(playing ? 1 : 0);
  p('primaryTime').setValue(positionSeconds);
  p('loop').setValue(loopEnabled ? 1 : 0);
  p('loopStart').setValue(loopStart);
  p('loopEnd').setValue(loopEnd);

  const mainList = doc.urls['://hostapp/DocumentManager/ActiveDocument/TrackList'].mainTrackList;
  const trackParts = new Map();
  for (let i = 0; i < mainList.numTracks; i++) {
    const t = mainList.getTrack(i);
    if (!trackParts.has(t.name)) {
      const initial = [];
      const it = t.createIterator();
      let ev;
      while (it && (ev = it.next())) initial.push(ev);
      trackParts.set(t.name, initial);
    }
    const store = trackParts.get(t.name);
    t.createIterator = () => {
      let k = 0;
      return { done: () => k >= store.length, next: () => store[k++] || null };
    };
  }

  let selected = [];
  const origSelect = mainList.selectTrack.bind(mainList);
  const origUnselect = mainList.unselectAll.bind(mainList);
  mainList.selectTrack = (t, sel, append) => {
    origSelect(t, sel, append);
    if (!append) selected = [];
    if (sel !== false && !selected.includes(t)) selected.push(t);
    else if (sel === false) selected = selected.filter((x) => x !== t);
  };
  mainList.unselectAll = () => {
    origUnselect();
    selected = [];
  };

  let hostRef = null;
  const commands = [
    { category: 'Edit', name: 'Deselect All', enabled: true },
    { category: 'Edit', name: 'Select All on Tracks', enabled: true },
    {
      category: 'Transport',
      name: 'Toggle Loop',
      enabled: true,
      run: () => p('loop').setValue(p('loop').value ? 0 : 1),
    },
    {
      category: 'Instrument Parts',
      name: 'Insert Instrument Part',
      enabled: true,
      run: () => {
        const s = p('loopStart').value;
        const e = p('loopEnd').value;
        const cur = selected[0];
        if (onInsert) onInsert({ track: cur?.name, start: s, end: e, cursor: p('primaryTime').value });
        if (insertShouldCreate && cur) {
          const list = trackParts.get(cur.name) || [];
          list.push(makePartEvent({ name: `${cur.name} Part`, start: s, end: e, notes: [] }));
          trackParts.set(cur.name, list);
        }
      },
    },
    {
      category: 'Musical Functions',
      name: 'MCP Edit',
      enabled: true,
      run: () => {
        if (onEditTask) onEditTask(hostRef, trackParts);
      },
    },
  ];

  const host = fakeHost({ document: doc, commands });
  const { ctx } = loadCore({ host, config: { mailbox: MAILBOX } });
  const bridge = vm.runInContext('new Bridge(BridgeConfig, null)', ctx);
  hostRef = host;
  let seq = 0;
  const ask = (op, args = {}) => {
    host.client.write('request.json', { id: `p${++seq}`, op, args });
    bridge.tick('timer');
    return host.client.read('response.json');
  };

  return {
    ask,
    host,
    p,
    trackParts,
    transportFlags: () => ({
      pos: p('primaryTime').value,
      loop: !!p('loop').value,
      loopStart: p('loopStart').value,
      loopEnd: p('loopEnd').value,
    }),
  };
}

test('BridgeCore createPart creates an empty part on bar range, restores loop/cursor, and guards invalid calls', () => {
  const inserted = [];
  const env = setupPartBridge({
    tracks: [
      { name: 'Synth', mediaType: 'Music', events: [] },
      { name: 'Drums', mediaType: 'Audio', events: [] },
    ],
    tempo: 120, // 2s per 4/4 bar
    loopEnabled: true,
    loopStart: 1,
    loopEnd: 5,
    positionSeconds: 3.5,
    onInsert: (info) => inserted.push(info),
  });

  // Bar string + lengthBars: "5.1.1.0" = 8s, +4 bars = "9.1.1.0" = 16s at 120 BPM
  const res = env.ask('createPart', {
    track: 'Synth',
    start: '5.1.1.0',
    lengthBars: 4,
  });
  assert.equal(res.ok, true, res.error);
  const data = plain(res.result);
  assert.equal(data.created, true);
  assert.equal(data.partCountBefore, 0);
  assert.equal(data.partCountAfter, 1);
  assert.deepEqual(data.requested, { start: 8, end: 16 });
  assert.deepEqual(inserted[0], { track: 'Synth', start: 8, end: 16, cursor: 8 });
  assert.deepEqual(env.transportFlags(), { pos: 3.5, loop: true, loopStart: 1, loopEnd: 5 });

  // lengthBeats from numeric seconds
  const resBeats = env.ask('createPart', { track: 'Synth', start: 16, lengthBeats: 4 });
  assert.equal(resBeats.ok, true, resBeats.error);
  assert.deepEqual(plain(resBeats.result).requested, { start: 16, end: 18 });

  // Explicit end before start is rejected and restores cursor/loop
  const badRange = env.ask('createPart', { track: 'Synth', start: 10, end: 8 });
  assert.equal(badRange.ok, false);
  assert.match(badRange.error, /after start/);
  assert.deepEqual(env.transportFlags(), { pos: 3.5, loop: true, loopStart: 1, loopEnd: 5 });

  // Audio track rejected
  const badTrack = env.ask('createPart', { track: 'Drums', start: 0, lengthBars: 2 });
  assert.equal(badTrack.ok, false);
  assert.match(badTrack.error, /instrument track/);

  // Playing transport rejected
  const playingEnv = setupPartBridge({
    tracks: [{ name: 'Synth', mediaType: 'Music', events: [] }],
    playing: true,
  });
  const badPlay = playingEnv.ask('createPart', { track: 'Synth', start: 0, lengthBars: 2 });
  assert.equal(badPlay.ok, false);
  assert.match(badPlay.error, /stop playback first/);

  // Host fails to insert part -> restores loop/cursor and returns explicit error
  const failEnv = setupPartBridge({
    tracks: [{ name: 'Synth', mediaType: 'Music', events: [] }],
    insertShouldCreate: false,
    loopEnabled: false,
    loopStart: 2,
    loopEnd: 6,
    positionSeconds: 4.25,
  });
  const noPart = failEnv.ask('createPart', { track: 'Synth', start: 8, lengthBars: 4 });
  assert.equal(noPart.ok, false);
  assert.match(noPart.error, /did not create a new part/);
  assert.deepEqual(failEnv.transportFlags(), { pos: 4.25, loop: false, loopStart: 2, loopEnd: 6 });
});

test('BridgeCore editNotes supports standalone createPart and combined createPart + add without Select All on Tracks', () => {
  const editRequests = [];
  const env = setupPartBridge({
    tracks: [
      {
        name: 'Synth',
        mediaType: 'Music',
        events: [{ name: 'Old', start: 0, end: 2, notes: [{ pitch: 60, velocity: 0.8, start: 0, end: 0.5 }] }],
      },
    ],
    tempo: 120,
    onEditTask: (host) => {
      const req = JSON.parse(host.files.get(MAILBOX + 'edit-request.json').replace(/^\uFEFF/, ''));
      editRequests.push(req);
      host.files.set(
        MAILBOX + 'edit-result.json',
        JSON.stringify({
          id: req.id,
          applied: [{ op: 'add', notes: req.ops[0].notes.length }],
          errors: [],
          notesBefore: 0,
          regions: [{ notes: 0, offset: 0, via: 'assumed', write: 0, writeVia: 'measured' }],
        }) + '\n',
      );
    },
  });

  // 1. Standalone createPart (no ops)
  const standalone = env.ask('editNotes', {
    track: 'Synth',
    createPart: { start: '5.1.1.0', lengthBars: 4 },
  });
  assert.equal(standalone.ok, true, standalone.error);
  const sData = plain(standalone.result);
  assert.ok(sData.createdPart);
  assert.equal(editRequests.length, 0);
  assert.equal(sData.parts.length, 2);

  // 2. Combined createPart + add notes: must NOT run "Select All on Tracks" before MCP Edit
  env.host.executed.length = 0;
  const combined = env.ask('editNotes', {
    track: 'Synth',
    createPart: { start: '9.1.1.0', lengthBars: 2 },
    ops: [{ op: 'add', notes: [{ pitch: 62, beat: 16, length: 1, velocity: 100 }] }],
  });
  assert.equal(combined.ok, true, combined.error);
  assert.equal(editRequests.length, 1);
  assert.equal(editRequests[0].ops[0].op, 'add');
  const ranSelectAll = env.host.executed.some((e) => e.command === 'Edit/Select All on Tracks');
  assert.equal(ranSelectAll, false, 'keepPartSelection must not run Select All on Tracks over older parts');
  assert.ok(plain(combined.result).createdPart);
});

test('McpEdit.js adds notes cleanly to a 0-note empty activeRegion and reports context diagnostics when missing', () => {
  const files = new Map();
  const Host = {
    Url: (u) => ({ url: u }),
    IO: {
      File: (u) => ({ exists: () => files.has(u.url) }),
      openTextFile: (u) => {
        const lines = files.get(u.url).split('\n');
        let i = 0;
        return { readLine: () => lines[i++], close() {} };
      },
      createTextFile: (u) => {
        let buf = '';
        return { writeString: (s) => (buf += s), close: () => files.set(u.url, '\uFEFF' + buf) };
      },
    },
    Results: { kResultOk: 0, kResultFailed: 1 },
    Interfaces: { IEditTask: 'IEditTask' },
  };
  const ctx = vm.createContext({ Host, include_file: () => {}, McpEditConfig: { mailbox: MAILBOX } });
  vm.runInContext(mcpEditSource, ctx);
  const task = vm.runInContext('createMcpEdit()', ctx);

  const created = [];
  const emptyRegion = { id: 'empty-part' };
  const makeContext = (regionProp) => ({
    iterator: { done: () => true, next: () => null },
    ...regionProp,
    functions: {
      executeImmediately: false,
      createEvent: (type) => (type === 'Note' ? { pitch: 0, velocity: 0, startTime: { time: 0 }, endTime: { time: 0 } } : null),
      insertEvent: (reg, note) => {
        note.region = reg;
        created.push(note);
      },
      modifyPitch: (n, pitch) => { n.pitch = pitch; },
      modifyVelocity: (n, vel) => { n.velocity = vel; },
      resizeEvent: (n, len) => { n.endTime.time = n.startTime.time + len; },
      moveEvent: (n, t) => {
        const len = n.endTime.time - n.startTime.time;
        n.startTime.time = t;
        n.endTime.time = t + len;
      },
    },
  });

  files.set(
    MAILBOX + 'edit-request.json',
    JSON.stringify({
      id: 'empty1',
      parts: [{ startBeat: 16, count: 0, minBeat: null, shape: [] }],
      ops: [{ op: 'add', notes: [{ pitch: 62, beat: 16, length: 1, velocity: 96 }, { pitch: 65, beat: 16, length: 1, velocity: 96 }] }],
    }) + '\n',
  );
  task.performEdit(makeContext({ activeRegion: emptyRegion }));
  const okRes = JSON.parse(files.get(MAILBOX + 'edit-result.json').replace(/^\uFEFF/, ''));
  assert.deepEqual(okRes.errors, []);
  assert.deepEqual(okRes.applied, [{ op: 'add', notes: 2 }]);
  assert.equal(created.length, 2);
  assert.deepEqual(created.map((n) => n.pitch), [62, 65]);
  assert.equal(created[0].region, emptyRegion);

  // Alternate property context.region also resolves cleanly
  created.length = 0;
  files.set(
    MAILBOX + 'edit-request.json',
    JSON.stringify({
      id: 'empty2',
      parts: [{ startBeat: 8, count: 0, minBeat: null, shape: [] }],
      ops: [{ op: 'add', notes: [{ pitch: 69, beat: 8, length: 0.5 }] }],
    }) + '\n',
  );
  task.performEdit(makeContext({ region: emptyRegion }));
  const altRes = JSON.parse(files.get(MAILBOX + 'edit-result.json').replace(/^\uFEFF/, ''));
  assert.deepEqual(altRes.errors, []);
  assert.equal(created.length, 1);

  // Missing region yields explicit diagnostic keys
  files.set(
    MAILBOX + 'edit-request.json',
    JSON.stringify({
      id: 'empty3',
      ops: [{ op: 'add', notes: [{ pitch: 62, beat: 0, length: 1 }] }],
    }) + '\n',
  );
  task.performEdit(makeContext({ activeRegion: null }));
  const errRes = JSON.parse(files.get(MAILBOX + 'edit-result.json').replace(/^\uFEFF/, ''));
  assert.equal(errRes.errors.length, 1);
  assert.match(errRes.errors[0], /activeRegion=object/);
  assert.match(errRes.errors[0], /contextKeys=/);
});

function setupResizeBridge({
  tracks = [{ name: 'Synth', mediaType: 'Music', events: [] }],
  tempo = 98,
  secondsDisplay = false,
  insertBars = 1,
  allowResize = true,
} = {}) {
  const barSec = 240 / tempo;
  const doc = fakeDocument({ title: 'ResizeTest', tracks, tempo });
  const tp = doc.urls['://hostapp/DocumentManager/ActiveDocument/Environment/TransportPanel'];
  const p = (n) => tp.findParameter(n);
  p('start').setValue(0);
  p('primaryTime').setValue(2.5);
  p('loop').setValue(1);
  p('loopStart').setValue(0);
  p('loopEnd').setValue(barSec * 2);

  if (secondsDisplay) {
    const pt = p('primaryTime');
    Object.defineProperty(pt, 'string', {
      configurable: true,
      get: () => {
        const s = pt.value;
        const mins = Math.floor(s / 60);
        const rem = (s - mins * 60).toFixed(3).padStart(6, '0');
        return `00:${String(mins).padStart(2, '0')}:${rem}`;
      },
    });
  }

  const mainList = doc.urls['://hostapp/DocumentManager/ActiveDocument/TrackList'].mainTrackList;
  const trackParts = new Map();
  for (let i = 0; i < mainList.numTracks; i++) {
    const t = mainList.getTrack(i);
    trackParts.set(t.name, []);
    t.createIterator = () => {
      const store = trackParts.get(t.name);
      let k = 0;
      return { done: () => k >= store.length, next: () => store[k++] || null };
    };
  }

  let selectedTrack = null;
  let selectedParts = [];
  const origSelect = mainList.selectTrack.bind(mainList);
  const origUnselect = mainList.unselectAll.bind(mainList);
  mainList.selectTrack = (t, sel, append) => {
    origSelect(t, sel, append);
    selectedTrack = sel === false ? null : t;
  };
  mainList.unselectAll = () => {
    origUnselect();
    selectedTrack = null;
  };

  const commands = [
    { category: 'Edit', name: 'Deselect All', enabled: true, run: () => { selectedParts = []; } },
    {
      category: 'Edit',
      name: 'Select All on Tracks',
      enabled: true,
      run: () => {
        selectedParts = selectedTrack ? [...(trackParts.get(selectedTrack.name) || [])] : [];
      },
    },
    { category: 'Edit', name: 'Create Ranges on Tracks', enabled: true, run: () => {} },
    {
      category: 'Transport',
      name: 'Toggle Loop',
      enabled: true,
      run: () => p('loop').setValue(p('loop').value ? 0 : 1),
    },
    {
      category: 'Instrument Parts',
      name: 'Insert Instrument Part',
      enabled: true,
      run: () => {
        if (!selectedTrack) return;
        const s = p('loopStart').value;
        const ev = makePartEvent({ name: `${selectedTrack.name} Part`, start: s, end: s + barSec * insertBars, notes: [] });
        const list = trackParts.get(selectedTrack.name) || [];
        list.push(ev);
        trackParts.set(selectedTrack.name, list);
        selectedParts = [ev];
      },
    },
    {
      category: 'Edit',
      name: 'Duplicate',
      enabled: allowResize,
      run: () => {
        if (!allowResize || !selectedTrack || !selectedParts.length) return;
        const last = selectedParts[selectedParts.length - 1];
        const len = last.endTime.seconds - last.startTime.seconds;
        const ev = makePartEvent({ name: `${selectedTrack.name} Part`, start: last.endTime.seconds, end: last.endTime.seconds + len, notes: [] });
        trackParts.get(selectedTrack.name).push(ev);
        selectedParts = [ev];
      },
    },
    {
      category: 'Event',
      name: 'Merge Events',
      enabled: allowResize,
      run: () => {
        if (!allowResize || !selectedTrack || selectedParts.length < 2) return;
        const minS = Math.min(...selectedParts.map((x) => x.startTime.seconds));
        const maxE = Math.max(...selectedParts.map((x) => x.endTime.seconds));
        const merged = makePartEvent({ name: `${selectedTrack.name} Part`, start: minS, end: maxE, notes: [] });
        const rest = trackParts.get(selectedTrack.name).filter((x) => !selectedParts.includes(x));
        rest.push(merged);
        trackParts.set(selectedTrack.name, rest);
        selectedParts = [merged];
      },
    },
    {
      category: 'Event',
      name: 'Trim End to Cursor',
      enabled: allowResize,
      run: () => {
        if (!allowResize || !selectedParts.length) return;
        const c = p('primaryTime').value;
        const last = selectedParts[selectedParts.length - 1];
        last.endTime = { seconds: c, musical: c * 2 };
      },
    },
  ];

  const host = fakeHost({ document: doc, commands });
  const { ctx } = loadCore({ host, config: { mailbox: MAILBOX } });
  const bridge = vm.runInContext('new Bridge(BridgeConfig, null)', ctx);
  let seq = 0;
  const ask = (op, args = {}) => {
    host.client.write('request.json', { id: `r${++seq}`, op, args });
    bridge.tick('timer');
    return host.client.read('response.json');
  };
  return { ask, p, trackParts };
}

test('BridgeCore createPart extends 1-bar host inserts to 4 bars via Duplicate+Merge and verifies actual end', () => {
  const env = setupResizeBridge({ tempo: 98, secondsDisplay: true, insertBars: 1, allowResize: true });
  const barSec = 240 / 98;
  // Bar 13 ("13.1.1.0") at 98 BPM = 12 * 240/98 = 29.388s; +4 bars = 39.184s
  const res = env.ask('createPart', { track: 'Synth', start: '13.1.1.0', lengthBars: 4 });
  assert.equal(res.ok, true, res.error);
  const data = plain(res.result);
  assert.equal(data.verifiedLength, true);
  assert.deepEqual(data.resizeSteps, ['duplicate', 'duplicate', 'duplicate', 'merge']);
  assert.ok(Math.abs(data.actual.start - 12 * barSec) < 0.01);
  assert.ok(Math.abs(data.actual.end - 16 * barSec) < 0.01);
  assert.ok(Math.abs(data.endDeltaSec) < 0.01);
  assert.equal(data.partCountAfter, 1);
  assert.equal(env.p('primaryTime').value, 2.5);
});

test('BridgeCore createPart handles fractional lengths (6 beats, 2 beats) via Trim End to Cursor', () => {
  const env = setupResizeBridge({ tempo: 120, insertBars: 1, allowResize: true });
  // 6 beats at 120 BPM = 3s (1.5 bars): 1-bar (2s) -> duplicate (4s) -> merge -> trimEnd (3s)
  const res6 = env.ask('createPart', { track: 'Synth', start: 0, lengthBeats: 6 });
  assert.equal(res6.ok, true, res6.error);
  const d6 = plain(res6.result);
  assert.equal(d6.verifiedLength, true);
  assert.deepEqual(d6.resizeSteps, ['duplicate', 'merge', 'trimEnd']);
  assert.equal(d6.actual.end, 3);

  // 2 beats at 120 BPM = 1s (0.5 bars): 1-bar (2s) -> trimEnd (1s)
  const res2 = env.ask('createPart', { track: 'Synth', start: 8, lengthBeats: 2 });
  assert.equal(res2.ok, true, res2.error);
  const d2 = plain(res2.result);
  assert.equal(d2.verifiedLength, true);
  assert.deepEqual(d2.resizeSteps, ['trimEnd']);
  assert.equal(d2.actual.end, 9);
});

test('BridgeCore createPart fails explicitly when host cannot match requested part end', () => {
  const env = setupResizeBridge({ tempo: 98, insertBars: 1, allowResize: false });
  const res = env.ask('createPart', { track: 'Synth', start: 0, lengthBars: 4 });
  assert.equal(res.ok, false);
  assert.match(res.error, /createPart length mismatch/);
  assert.equal(env.p('primaryTime').value, 2.5);
});
