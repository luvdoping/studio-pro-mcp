import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { python } from '../src/audio.js';
import { vocalAnalyze, resolveTrackAudio } from '../src/vocal.js';

const SR = 44100;
const dsp = { skip: !existsSync(python) && 'run npm run build:audio' };

function writeWavFloat32(filePath, samples, sampleRate = SR) {
  const numSamples = samples.length;
  const dataBytes = numSamples * 4;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); // PCM fmt chunk size
  buf.writeUInt16LE(3, 20); // IEEE float
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(32, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < numSamples; i++) {
    buf.writeFloatLE(samples[i], 44 + i * 4);
  }
  writeFileSync(filePath, buf);
}

function addHarmonicTone(buf, startSec, durSec, freqHz, amp = 0.25, sr = SR) {
  const s0 = Math.round(startSec * sr);
  const n = Math.round(durSec * sr);
  const fade = Math.min(Math.round(0.015 * sr), Math.floor(n / 4));
  for (let i = 0; i < n && s0 + i < buf.length; i++) {
    const t = i / sr;
    let env = 1;
    if (i < fade) env = i / fade;
    else if (i > n - fade) env = (n - i) / fade;
    const val =
      0.55 * Math.sin(2 * Math.PI * freqHz * t) +
      0.28 * Math.sin(2 * Math.PI * freqHz * 2 * t) +
      0.14 * Math.sin(2 * Math.PI * freqHz * 3 * t) +
      0.08 * Math.sin(2 * Math.PI * freqHz * 4 * t);
    buf[s0 + i] += amp * env * val;
  }
}

function makeSeededRand(seed = 1337) {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return (s / 0x100000000) * 2 - 1;
  };
}

function applyResonator(buf, freqHz, q = 6, gainDb = 11, sr = SR) {
  // Simple biquad peaking EQ in JS so test has zero external deps
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * freqHz) / sr;
  const alpha = Math.sin(w0) / (2 * q);
  const b0 = 1 + alpha * A;
  const b1 = -2 * Math.cos(w0);
  const b2 = 1 - alpha * A;
  const a0 = 1 + alpha / A;
  const a1 = -2 * Math.cos(w0);
  const a2 = 1 - alpha / A;
  const out = new Float32Array(buf.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < buf.length; i++) {
    const x0 = buf[i];
    const y0 = (b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    out[i] = y0;
    x2 = x1; x1 = x0; y2 = y1; y1 = y0;
  }
  return out;
}

const dummyCall = async () => {
  throw new Error('should not call live bridge in offline WAV mode');
};

test('vocal_analyze pitch: detects sustained +35 cents sharp note in D minor', dsp, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'va-pitch-'));
  try {
    const buf = new Float32Array(SR * 4);
    addHarmonicTone(buf, 0.2, 0.8, 293.66, 0.25); // D4 exact
    addHarmonicTone(buf, 1.2, 0.8, 349.23, 0.25); // F4 exact
    const sharpA4 = 440.0 * Math.pow(2, 35 / 1200);
    addHarmonicTone(buf, 2.2, 0.8, sharpA4, 0.25); // A4 +35 cents
    addHarmonicTone(buf, 3.2, 0.6, 293.66, 0.25); // D4 exact
    const wav = join(dir, 'pitch.wav');
    writeWavFloat32(wav, buf);

    const res = await vocalAnalyze(dummyCall, { file: wav, key: 'Dm', checks: ['pitch'] });
    assert.equal(res.pitch.keyUsed, 'D Minor');
    assert.ok(res.pitch.problemNoteCount >= 1);
    const hit = res.pitch.problemNotes.find((n) => n.start >= 2.0 && n.start <= 2.4);
    assert.ok(hit, `expected sharp note near 2.2s, got ${JSON.stringify(res.pitch.problemNotes)}`);
    assert.equal(hit.direction, 'sharp');
    assert.ok(Math.abs(hit.centsOff - 35) <= 6, `expected ~+35c, got ${hit.centsOff}c`);
    assert.ok(Array.isArray(res.recommendations) && res.recommendations.length >= 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('vocal_analyze dynamics: flags +9 dB jump and -9 dB drop with timestamps', dsp, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'va-dyn-'));
  try {
    const buf = new Float32Array(SR * 6);
    addHarmonicTone(buf, 0.2, 0.7, 293.66, 0.12);
    addHarmonicTone(buf, 1.3, 0.7, 329.63, 0.12);
    addHarmonicTone(buf, 2.4, 0.7, 349.23, 0.12 * Math.pow(10, 9 / 20)); // +9 dB jump
    addHarmonicTone(buf, 3.5, 0.7, 293.66, 0.12 * Math.pow(10, -9 / 20)); // -9 dB drop
    addHarmonicTone(buf, 4.6, 0.7, 261.63, 0.12);
    const wav = join(dir, 'dyn.wav');
    writeWavFloat32(wav, buf);

    const res = await vocalAnalyze(dummyCall, { file: wav, checks: ['dynamics'] });
    assert.ok(res.dynamics.crestFactorDb > 0);
    assert.ok(res.dynamics.lraDb > 5);
    const jump = res.dynamics.events.find((e) => e.type === 'jump' && e.start >= 2.1 && e.start <= 2.6);
    const drop = res.dynamics.events.find((e) => e.type === 'drop' && e.start >= 3.2 && e.start <= 3.7);
    assert.ok(jump, `expected jump near 2.4s, got ${JSON.stringify(res.dynamics.events)}`);
    assert.ok(drop, `expected drop near 3.5s, got ${JSON.stringify(res.dynamics.events)}`);
    assert.ok(jump.deltaDb > 6);
    assert.ok(drop.deltaDb < -6);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('vocal_analyze resonances: detects persistent narrowband peak at 800 Hz', dsp, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'va-res-'));
  try {
    const rand = makeSeededRand(42);
    const n = SR * 3;
    const raw = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      raw[i] = 0.08 * rand() + 0.12 * Math.sin(2 * Math.PI * 220 * t);
    }
    const resBuf = applyResonator(raw, 800, 6.0, 12.0, SR);
    const wav = join(dir, 'res.wav');
    writeWavFloat32(wav, resBuf);

    const res = await vocalAnalyze(dummyCall, { file: wav, checks: ['resonances'] });
    const hit = res.resonances.peaks.find((p) => p.zone === 'nasal_box' && Math.abs(p.freqHz - 800) <= 50);
    assert.ok(hit, `expected 800 Hz resonance, got ${JSON.stringify(res.resonances.peaks)}`);
    assert.ok(hit.excessDb >= 4.5);
    assert.ok(hit.presencePct > 20);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('vocal_analyze sibilance: detects 7 kHz burst at exact timestamp', dsp, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'va-sib-'));
  try {
    const buf = new Float32Array(SR * 3);
    addHarmonicTone(buf, 0.2, 2.4, 260, 0.18);
    // Add crisp 7000 Hz sibilance burst from 1.20s to 1.32s
    const s0 = Math.round(1.20 * SR);
    const len = Math.round(0.12 * SR);
    for (let i = 0; i < len; i++) {
      const env = Math.sin((Math.PI * i) / len);
      buf[s0 + i] += 0.28 * env * Math.sin(2 * Math.PI * 7000 * (i / SR));
    }
    const wav = join(dir, 'sib.wav');
    writeWavFloat32(wav, buf);

    const res = await vocalAnalyze(dummyCall, { file: wav, checks: ['sibilance'] });
    assert.ok(res.sibilance.count >= 1);
    const hit = res.sibilance.events.find((e) => e.start >= 1.15 && e.start <= 1.28);
    assert.ok(hit, `expected sibilance near 1.20s, got ${JSON.stringify(res.sibilance.events)}`);
    assert.ok(hit.peakFreqHz >= 6200 && hit.peakFreqHz <= 7800, `got peakFreqHz=${hit.peakFreqHz}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('vocal_analyze plosives: detects sharp 70 Hz air hit', dsp, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'va-plo-'));
  try {
    const buf = new Float32Array(SR * 3);
    addHarmonicTone(buf, 0.3, 0.7, 300, 0.15);
    addHarmonicTone(buf, 1.6, 0.9, 300, 0.15);
    // Sharp 70 Hz plosive hit at 1.20s
    const s0 = Math.round(1.20 * SR);
    const len = Math.round(0.08 * SR);
    for (let i = 0; i < len; i++) {
      const t = i / SR;
      const env = Math.sin(Math.min(1, i / (0.01 * SR)) * (Math.PI / 2)) * Math.exp(-t * 28);
      buf[s0 + i] += 0.55 * env * Math.sin(2 * Math.PI * 70 * t);
    }
    const wav = join(dir, 'plo.wav');
    writeWavFloat32(wav, buf);

    const res = await vocalAnalyze(dummyCall, { file: wav, checks: ['plosives'] });
    assert.ok(res.plosives.count >= 1);
    const hit = res.plosives.events.find((e) => e.start >= 1.12 && e.start <= 1.26);
    assert.ok(hit, `expected plosive near 1.20s, got ${JSON.stringify(res.plosives.events)}`);
    assert.ok(hit.peakFreqHz < 140, `got peakFreqHz=${hit.peakFreqHz}`);
    assert.ok(hit.excessDb > 6);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('vocal_analyze breaths: detects unvoiced noise breath before voiced phrase', dsp, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'va-br-'));
  try {
    const buf = new Float32Array(SR * 3);
    const rand = makeSeededRand(99);
    // Quiet broadband breath noise from 0.50s to 0.78s (~-16 dB below vocal)
    const b0 = Math.round(0.50 * SR);
    const bn = Math.round(0.28 * SR);
    for (let i = 0; i < bn; i++) {
      const env = Math.sin((Math.PI * i) / bn);
      buf[b0 + i] += 0.055 * env * rand();
    }
    // Highpass the breath slightly using a simple 1-pole diff so it has realistic air spectrum
    for (let i = b0 + bn - 1; i > b0; i--) {
      buf[i] = buf[i] - 0.5 * buf[i - 1];
    }
    addHarmonicTone(buf, 0.90, 1.5, 293.66, 0.25); // voiced phrase immediately after breath
    const wav = join(dir, 'breath.wav');
    writeWavFloat32(wav, buf);

    const res = await vocalAnalyze(dummyCall, { file: wav, checks: ['breaths'] });
    assert.ok(res.breaths.count >= 1, `expected breath, got ${JSON.stringify(res.breaths)}`);
    const hit = res.breaths.events.find((e) => e.start >= 0.42 && e.start <= 0.65);
    assert.ok(hit, `expected breath near 0.50s, got ${JSON.stringify(res.breaths.events)}`);
    assert.equal(hit.beforePhrase, true);
    assert.ok(hit.relToVocalDb >= -26 && hit.relToVocalDb <= -6, `got relToVocalDb=${hit.relToVocalDb}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('vocal_analyze alignment: measures +32 ms late and -28 ms early doubles accurately', dsp, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'va-aln-'));
  try {
    const dur = 5;
    const lead = new Float32Array(SR * dur);
    const lateDbl = new Float32Array(SR * dur);
    const earlyDbl = new Float32Array(SR * dur);
    // Rhythmic syllable bursts with varied spacing for crisp cross-correlation
    const onsets = [0.40, 0.72, 1.15, 1.48, 1.95, 2.30, 2.82, 3.12, 3.60, 3.98, 4.35];
    const shiftLate = Math.round(0.032 * SR);
    const shiftEarly = Math.round(-0.028 * SR);
    for (let k = 0; k < onsets.length; k++) {
      const f = 260 + (k % 4) * 55;
      addHarmonicTone(lead, onsets[k], 0.16, f, 0.25);
      // Slight pitch detune on double to mimic real sung double
      addHarmonicTone(lateDbl, onsets[k] + shiftLate / SR, 0.16, f * 1.004, 0.23);
      addHarmonicTone(earlyDbl, onsets[k] + shiftEarly / SR, 0.16, f * 0.996, 0.23);
    }

    const leadWav = join(dir, 'lead.wav');
    const lateWav = join(dir, 'double_late.wav');
    const earlyWav = join(dir, 'double_early.wav');
    writeWavFloat32(leadWav, lead);
    writeWavFloat32(lateWav, lateDbl);
    writeWavFloat32(earlyWav, earlyDbl);

    // Passing doubles auto-enables "alignment" even when omitted from checks
    const res = await vocalAnalyze(dummyCall, {
      file: leadWav,
      doubles: [lateWav, earlyWav],
      checks: ['dynamics'],
    });
    assert.ok(res.checks.includes('alignment'));
    const dLate = res.alignment.doubles[0];
    const dEarly = res.alignment.doubles[1];
    assert.equal(dLate.direction, 'late');
    assert.ok(Math.abs(dLate.medianOffsetMs - 32) <= 3, `expected +32 ms, got ${dLate.medianOffsetMs}`);
    assert.ok(dLate.outOfSyncCount > 0);
    assert.equal(dEarly.direction, 'early');
    assert.ok(Math.abs(dEarly.medianOffsetMs + 28) <= 3, `expected -28 ms, got ${dEarly.medianOffsetMs}`);
    assert.ok(dEarly.outOfSyncCount > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('vocal_analyze wrapper validation and read-only track audio resolution', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'va-wrap-'));
  try {
    const wav = join(dir, 'vox.wav');
    const songFile = join(dir, 'demo.song');
    const buf = new Float32Array(SR * 2);
    addHarmonicTone(buf, 0.2, 1.2, 330, 0.2);
    writeWavFloat32(wav, buf);
    writeFileSync(songFile, 'placeholder');

    await assert.rejects(vocalAnalyze(dummyCall, {}), /strictly one/);
    await assert.rejects(vocalAnalyze(dummyCall, { file: wav, track: 'Lead' }), /strictly one/);

    const resolved = await resolveTrackAudio(
      async () => ({ file: songFile, title: 'demo' }),
      'Lead Vox',
      {
        read: () => ({
          tracks: [
            { name: 'Lead Vox', events: [{ file: wav, muted: false }] },
            { name: 'Muted', events: [{ file: wav, muted: true }] },
          ],
        }),
      },
    );
    assert.equal(resolved.file, wav);
    assert.equal(resolved.track, 'Lead Vox');

    if (!existsSync(python)) return t.diagnostic('Python check requires npm run build:audio');
    // Also verify python script exits cleanly when passed a valid JSON payload
    const stdout = execFileSync(python, [
      join(process.cwd(), 'audio', 'vocal_analyze.py'),
      JSON.stringify({ file: wav, checks: ['dynamics'] }),
    ], { encoding: 'utf8' });
    const parsed = JSON.parse(stdout);
    assert.ok(parsed.dynamics);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
