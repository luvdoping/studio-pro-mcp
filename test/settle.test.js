// Studio Pro 8 timing (src/settle.js): edits that land just after the bridge
// answers are read until they show, and plug-in adds and undo wait before answering.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addTrack, trackState, addPlugin } from '../src/tracks.js';
import { until, undoRedo, sleep } from '../src/settle.js';

// A bridge whose edits apply one read late, like Studio Pro 8.
function lateBridge() {
  const tracks = [{ name: 'Vox', channel: 'Vox' }, { name: 'Bass', channel: 'Bass' }];
  const channels = [{ label: 'Vox', mute: 0 }, { label: 'Bass', mute: 0 }];
  const pending = [];
  const calls = [];
  const call = async (op, args) => {
    calls.push(op);
    const answer = (() => {
      switch (op) {
        case 'song': return { trackCount: tracks.length, selectedTracks: [] };
        case 'tracks': return tracks.filter((t) => !args.name || t.name.includes(args.name)).map((t) => ({ ...t }));
        case 'channels': return channels.map((c) => ({ ...c }));
        case 'addTrack':
          pending.push(() => tracks.push({ name: 'Track 3', channel: 'Track 3' }));
          return { added: [], trackCount: tracks.length };
        case 'trackState': {
          const c = channels.find((x) => x.label === args.track);
          pending.push(() => (c.mute = c.mute ? 0 : 1));
          return { track: args.track, action: args.action, channel: { ...c } };
        }
        default: throw new Error(`unexpected ${op}`);
      }
    })();
    if (op !== 'addTrack' && op !== 'trackState') while (pending.length) pending.shift()();
    return answer;
  };
  return { call, calls, tracks, channels };
}

test('addTrack reads until the new track is there', async () => {
  const b = lateBridge();
  assert.deepEqual(await addTrack(b.call, { type: 'audioMono' }), { added: ['Track 3'], trackCount: 3 });
});

test('trackState mute reports the channel after the toggle has landed', async () => {
  const b = lateBridge();
  const r = await trackState(b.call, { track: 'Bass', action: 'mute' });
  assert.equal(r.channel.mute, 1);
  assert.equal(b.channels[1].mute, 1);
});

// Keep timers under test control. Flush promise continuations without moving time.
const flush = () => new Promise(resolve => setImmediate(resolve));
function clock(t) {
  t.mock.timers.enable({apis:['Date','setTimeout'], now:1000});
  t.mock.method(performance, 'now', () => Date.now());
  return async ms => { t.mock.timers.tick(ms); await flush(); };
}

test('until gives up after the timeout and returns the last value', async t => {
  const advance = clock(t);
  let n = 0;
  const pending = until(async () => ++n, () => false, {timeoutMs:60, everyMs:10});
  await flush();
  for (let i=0; i<6; i++) await advance(10);
  assert.equal(await pending, 7);
  assert.equal(n, 7);
});

test('addPlugin waits before it reads the inserts back', async t => {
  const advance = clock(t);
  const calls = [];
  const call = async op => {
    calls.push(op);
    if (op === 'trackTask') return {results:[{added:'Pro EQ'}]};
    if (op === 'inserts') return [{channel:'Bass', inserts:[{slot:0, name:'Pro EQ'}]}];
    throw new Error('unexpected '+op);
  };
  const pending = addPlugin(call, {channel:'Bass', plugin:'Pro EQ'}, {settleMs:80});
  await flush();
  await advance(79);
  assert.deepEqual(calls, ['trackTask']);
  await advance(1);
  assert.equal((await pending).added, 'Pro EQ');
  assert.deepEqual(calls, ['trackTask','inserts']);
});

test('an early callback re-arms the remaining millisecond', async t => {
  const advance = clock(t);
  let done = false;
  const pending = sleep(80).then(() => { done = true; });
  // Simulate an OS timer firing after 79 ms of monotonic time.
  t.mock.method(performance, 'now', () => Date.now()-1);
  await advance(80);
  assert.equal(done, false);
  await advance(1);
  await pending;
  assert.equal(done, true);
});

test('undo waits after an undo that ran, not after a refused one', async t => {
  const advance = clock(t);
  let finished = false;
  const undo = done => undoRedo(async () => ({done}), 'undo', {}, {settleMs:60});
  const pending = undo(1).then(() => {finished = true;});
  await flush();
  await advance(59);
  assert.equal(finished,false);
  await advance(1);
  await pending;
  assert.equal(finished,true);
  assert.equal((await undo(0)).done,0);
});
