import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GROOVE_PRESET_NAMES,
  applyGrooveToNotes,
  applyGrooveToOps,
  beatsToMs,
  inferCreatePartBounds,
  msToBeats,
  resolveGrooveConfig,
} from '../src/groove.js';

const approx = (a, b, eps = 1e-4, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? 'approx'}: got ${a}, expected ${b} (±${eps})`);

test('msToBeats and beatsToMs convert accurately across BPM values', () => {
  for (const bpm of [88, 118, 120, 145]) {
    for (const ms of [0, 8, 15, 22.5, 500]) {
      const beats = msToBeats(ms, bpm);
      approx(beatsToMs(beats, bpm), ms, 1e-6, `roundtrip ${ms}ms @ ${bpm} BPM`);
    }
  }
  approx(msToBeats(500, 120), 1.0, 1e-6, '500ms at 120 BPM = 1 beat');
  approx(beatsToMs(0.25, 120), 125, 1e-6, '1/16 note at 120 BPM = 125ms');
  assert.ok(msToBeats(20, 145) > msToBeats(20, 88), 'higher BPM needs more beats for the same ms');
  assert.throws(() => msToBeats(10, 0), /Invalid BPM/);
});

test('swing shifts weak 8th and 16th subdivisions later and scales weak-beat velocity', () => {
  // 16th grid @ 118 BPM
  const n16 = [
    { pitch: 60, beat: 0.0, length: 0.2, velocity: 100 },
    { pitch: 62, beat: 0.25, length: 0.2, velocity: 100 }, // weak 16th
    { pitch: 64, beat: 0.5, length: 0.2, velocity: 100 }, // even 16th (strong)
    { pitch: 65, beat: 0.75, length: 0.2, velocity: 100 }, // weak 16th
  ];
  const r16 = applyGrooveToNotes(n16, { swingMs: 18, swingGrid: '16th', weakBeatVelScale: 0.8 }, { bpm: 118 });
  approx(beatsToMs(r16.notes[0].beat - 0.0, 118), 0, 0.05, 'downbeat unswung');
  approx(beatsToMs(r16.notes[1].beat - 0.25, 118), 18, 0.05, 'weak 16th shifted +18ms');
  approx(beatsToMs(r16.notes[2].beat - 0.5, 118), 0, 0.05, 'on-8th unswung on 16th grid');
  approx(beatsToMs(r16.notes[3].beat - 0.75, 118), 18, 0.05, 'weak 16th shifted +18ms');
  assert.equal(r16.notes[0].velocity, 100);
  assert.equal(r16.notes[1].velocity, 80);
  assert.equal(r16.notes[2].velocity, 100);
  assert.equal(r16.notes[3].velocity, 80);

  // 8th grid @ 120 BPM
  const n8 = [
    { pitch: 60, beat: 0.0, length: 0.4, velocity: 100 },
    { pitch: 62, beat: 0.5, length: 0.4, velocity: 100 }, // weak 8th
    { pitch: 64, beat: 1.0, length: 0.4, velocity: 100 },
    { pitch: 65, beat: 1.5, length: 0.4, velocity: 100 }, // weak 8th
  ];
  const r8 = applyGrooveToNotes(n8, { swingMs: 24, swingGrid: '8th', weakBeatVelScale: 0.85 }, { bpm: 120 });
  approx(beatsToMs(r8.notes[0].beat - 0.0, 120), 0, 0.05);
  approx(beatsToMs(r8.notes[1].beat - 0.5, 120), 24, 0.05);
  approx(beatsToMs(r8.notes[2].beat - 1.0, 120), 0, 0.05);
  approx(beatsToMs(r8.notes[3].beat - 1.5, 120), 24, 0.05);
  assert.equal(r8.notes[1].velocity, 85);
  assert.equal(r8.notes[3].velocity, 85);
});

test('layback pulls back backbeats/accents while live_drums keeps bar downbeat kick tight', () => {
  const hits = [
    { pitch: 36, beat: 0.0, length: 0.25, velocity: 118 }, // bar 1 kick
    { pitch: 38, beat: 1.0, length: 0.25, velocity: 110 }, // backbeat snare
    { pitch: 36, beat: 2.0, length: 0.25, velocity: 112 }, // accented beat 3 kick
    { pitch: 38, beat: 3.0, length: 0.25, velocity: 110 }, // backbeat snare
  ];
  const r = applyGrooveToNotes(hits, { preset: 'live_drums', swingMs: 0, timingJitterMs: 0, laybackMs: 18 }, { bpm: 120 });
  approx(beatsToMs(r.notes[0].beat - 0.0, 120), 0, 0.05, 'bar 1 kick stays locked');
  approx(beatsToMs(r.notes[1].beat - 1.0, 120), 18, 0.05, 'beat 2 snare laid back');
  approx(beatsToMs(r.notes[2].beat - 2.0, 120), 18, 0.05, 'accented beat 3 laid back');
  approx(beatsToMs(r.notes[3].beat - 3.0, 120), 18, 0.05, 'beat 4 snare laid back');
});

test('chord strum spreads simultaneous notes up, down, and alternate and releases tails cleanly', () => {
  const twoChords = [
    { pitch: 62, beat: 0.0, length: 2.0, velocity: 90 },
    { pitch: 65, beat: 0.0, length: 2.0, velocity: 90 },
    { pitch: 69, beat: 0.0, length: 2.0, velocity: 90 },
    { pitch: 60, beat: 2.0, length: 2.0, velocity: 90 },
    { pitch: 64, beat: 2.0, length: 2.0, velocity: 90 },
    { pitch: 67, beat: 2.0, length: 2.0, velocity: 90 },
  ];

  const up = applyGrooveToNotes(twoChords.slice(0, 3), { strumMs: 16, strumDir: 'up' }, { bpm: 120 });
  assert.equal(up.summary.chordsStrummed, 1);
  approx(beatsToMs(up.notes[0].beat, 120), 0, 0.05, 'lowest pitch first');
  approx(beatsToMs(up.notes[1].beat, 120), 8, 0.05, 'middle pitch +8ms');
  approx(beatsToMs(up.notes[2].beat, 120), 16, 0.05, 'highest pitch +16ms');
  // All chord notes finish together at beat 2.0
  for (const n of up.notes) approx(n.beat + n.length, 2.0, 1e-4, 'chord tail aligned');

  const down = applyGrooveToNotes(twoChords.slice(0, 3), { strumMs: 16, strumDir: 'down' }, { bpm: 120 });
  approx(beatsToMs(down.notes[2].beat, 120), 0, 0.05, 'highest pitch first on down strum');
  approx(beatsToMs(down.notes[1].beat, 120), 8, 0.05);
  approx(beatsToMs(down.notes[0].beat, 120), 16, 0.05, 'lowest pitch last on down strum');

  const alt = applyGrooveToNotes(twoChords, { strumMs: 14, strumDir: 'alternate' }, { bpm: 120 });
  assert.equal(alt.summary.chordsStrummed, 2);
  assert.ok(alt.notes[0].beat < alt.notes[2].beat, 'first chord strums up');
  assert.ok(alt.notes[5].beat < alt.notes[3].beat, 'second chord strums down');
});

test('deterministic seed produces repeatable feel while different seeds diverge', () => {
  const notes = [
    { pitch: 62, beat: 0.25, length: 0.25, velocity: 90 },
    { pitch: 65, beat: 0.5, length: 0.25, velocity: 92 },
    { pitch: 67, beat: 0.75, length: 0.25, velocity: 88 },
    { pitch: 69, beat: 1.0, length: 0.5, velocity: 100 },
  ];
  const a1 = applyGrooveToNotes(notes, { preset: 'melody_human', seed: 42 }, { bpm: 118 });
  const a2 = applyGrooveToNotes(notes, { preset: 'melody_human', seed: 42 }, { bpm: 118 });
  const b = applyGrooveToNotes(notes, { preset: 'melody_human', seed: 43 }, { bpm: 118 });
  assert.deepEqual(a1.notes, a2.notes);
  assert.deepEqual(a1.summary, a2.summary);
  assert.notDeepEqual(a1.notes, b.notes);
});

test('downbeats never shift negative, notes stay inside clip bounds, and same-pitch notes never overlap', () => {
  // Test many seeds to make sure bar downbeat never goes negative.
  for (let seed = 1; seed <= 25; seed++) {
    const r = applyGrooveToNotes(
      [{ pitch: 62, beat: 16.0, length: 1.0, velocity: 100 }],
      { timingJitterMs: 25, seed },
      { bpm: 120, beatsPerBar: 4, bounds: { startBeat: 16, endBeat: 24 } },
    );
    assert.ok(r.notes[0].beat >= 16.0, `downbeat drifted negative on seed ${seed}: ${r.notes[0].beat}`);
  }

  // Note near end of clip must be trimmed to stay <= bounds.endBeat.
  const clipped = applyGrooveToNotes(
    [{ pitch: 62, beat: 7.75, length: 0.25, velocity: 100 }],
    { swingMs: 30, swingGrid: '16th', laybackMs: 25, timingJitterMs: 10, seed: 7 },
    { bpm: 120, beatsPerBar: 4, bounds: { startBeat: 0, endBeat: 8 } },
  );
  assert.ok(clipped.notes[0].beat + clipped.notes[0].length <= 8.0 + 1e-6, 'note exceeded clip end');
  assert.ok(clipped.summary.clippedToBounds > 0);

  // Consecutive same-pitch notes keep gap and never overlap.
  const repeated = applyGrooveToNotes(
    [
      { pitch: 60, beat: 0.0, length: 0.25, velocity: 100 },
      { pitch: 60, beat: 0.25, length: 0.25, velocity: 90 },
      { pitch: 60, beat: 0.5, length: 0.25, velocity: 100 },
    ],
    { swingMs: -25, swingGrid: '16th', timingJitterMs: 8, lengthJitterPct: 25, seed: 11 },
    { bpm: 120, beatsPerBar: 4, bounds: { startBeat: 0, endBeat: 4 } },
  );
  assert.ok(repeated.notes[0].beat >= 0);
  assert.ok(repeated.notes[0].beat + repeated.notes[0].length <= repeated.notes[1].beat, 'note 0 overlapped note 1');
  assert.ok(repeated.notes[1].beat + repeated.notes[1].length <= repeated.notes[2].beat, 'note 1 overlapped note 2');

  // inferCreatePartBounds supports bars, seconds, end, lengthBars and lengthBeats.
  assert.deepEqual(inferCreatePartBounds({ start: '5.1.1.0', lengthBars: 4 }, 118, 4), { startBeat: 16, endBeat: 32 });
  assert.deepEqual(inferCreatePartBounds({ start: 8, lengthBeats: 6 }, 120, 4), { startBeat: 16, endBeat: 22 });
  assert.deepEqual(inferCreatePartBounds({ start: '1.1.1.0', end: '3.1.1.0' }, 120, 4), { startBeat: 0, endBeat: 8 });
});

test('all presets work, manual overrides win, preset off leaves notes untouched, and applyGrooveToOps keeps non-add ops intact', () => {
  const sample = [
    { pitch: 50, beat: 0.0, length: 0.5, velocity: 102 },
    { pitch: 53, beat: 0.0, length: 0.5, velocity: 96 },
    { pitch: 57, beat: 0.25, length: 0.25, velocity: 84 },
    { pitch: 62, beat: 0.5, length: 0.5, velocity: 92 },
  ];

  for (const name of GROOVE_PRESET_NAMES) {
    const res = applyGrooveToNotes(sample, { preset: name, seed: 100 }, { bpm: 118 });
    if (name === 'off') {
      assert.equal(res.summary.applied, false);
      assert.deepEqual(res.notes, sample);
    } else {
      assert.equal(res.summary.applied, true);
      assert.equal(res.summary.preset, name);
      assert.equal(res.summary.notesProcessed, sample.length);
      assert.equal(res.notes.length, sample.length);
    }
  }

  const overridden = resolveGrooveConfig({ preset: 'serum_pluck', swingMs: 22, strumDir: 'down' });
  assert.equal(overridden.swingMs, 22);
  assert.equal(overridden.strumDir, 'down');
  assert.equal(overridden.swingGrid, '16th');

  assert.throws(() => resolveGrooveConfig({ preset: 'unknown_preset' }), /Unknown groove preset/);
  assert.throws(() => resolveGrooveConfig({ swingMs: 120 }), /swingMs/);

  const ops = [
    { op: 'transpose', semitones: 2 },
    { op: 'add', notes: sample },
  ];
  const out = applyGrooveToOps(ops, { preset: 'serum_pluck', seed: 5 }, { bpm: 118, bounds: { startBeat: 0, endBeat: 4 } });
  assert.deepEqual(out.ops[0], { op: 'transpose', semitones: 2 });
  assert.equal(out.grooveApplied.applied, true);
  assert.equal(out.grooveApplied.preset, 'serum_pluck');
  assert.equal(out.grooveApplied.bpm, 118);
  assert.equal(out.grooveApplied.notesProcessed, 4);
  assert.ok(out.grooveApplied.chordsStrummed >= 1);
  assert.ok(Number.isFinite(out.grooveApplied.timingShiftMs.min));
  assert.ok(Number.isFinite(out.grooveApplied.timingShiftMs.max));
  assert.ok(out.grooveApplied.velocityRange.min >= 1 && out.grooveApplied.velocityRange.max <= 127);
});
