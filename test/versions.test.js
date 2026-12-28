import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { latestMixdown, python } from '../src/audio.js';
import {
  mixdownVersions, saveMixdownVersion,
  normalizeVersionId,
  slugifyLabel,
  loadHistory,
  historyPathFor,
} from '../src/versions.js';

function makeWavBytes(freqHz = 220, durationSec = 0.25, amplitude = 0.35, sampleRate = 48000) {
  const numSamples = Math.floor(sampleRate * durationSec);
  const numChannels = 2;
  const blockAlign = numChannels * 2;
  const dataSize = numSamples * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * blockAlign, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const val = Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * amplitude;
    const sample = Math.max(-32767, Math.min(32767, Math.round(val * 32767)));
    const off = 44 + i * 4;
    buf.writeInt16LE(sample, off);
    buf.writeInt16LE(sample, off + 2);
  }
  return buf;
}

function makeFakeAnalysis(lufs = -14.2, truePeak = -1.1) {
  return {
    sampleRate: 48000,
    seconds: 12.5,
    loudness: { integratedLufs: lufs, lraLu: 5.0 },
    peaks: { truePeakDbtp: truePeak, crestFactorDb: 9.8, clippedSamples: 0 },
    stereo: { lowEnd: { correlation: 0.99 } },
    matchedSections: [
      {
        name: 'full',
        mix: { low120: { monoLossDb: 0.02, correlation: 0.99 } },
        events: { candidateCount: 3 },
      },
    ],
  };
}

test('normalizeVersionId and slugifyLabel handle Cyrillic and Windows forbidden characters', () => {
  assert.equal(normalizeVersionId('v1'), 'v1');
  assert.equal(normalizeVersionId('V003'), 'v3');
  assert.equal(normalizeVersionId('12'), 'v12');
  assert.equal(normalizeVersionId('bad'), null);

  assert.equal(
    slugifyLabel('  срез 120 Гц + CLA-2A / тест: "1"?  '),
    'срез-120-Гц-CLA-2A-тест-1',
  );
  assert.equal(slugifyLabel('***///'), '');
});

test('latestMixdown saveVersion creates v1 -> v2, moves files, auto-compares, supports copy & compareTo', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 's1-wave5-versions-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const mixdownDir = join(root, 'Mixdown');
  mkdirSync(mixdownDir, { recursive: true });
  const songFile = join(root, 'MySong.song');
  const call = async (op) => {
    if (op === 'song') return { title: 'MySong', file: songFile };
    throw new Error(`Unexpected call: ${op}`);
  };

  // Export v1 (move mode frees default filename in Mixdown/)
  const exportPath = join(mixdownDir, 'MySong.wav');
  writeFileSync(exportPath, makeWavBytes(220, 0.25, 0.3));
  const t1 = new Date(2026, 11, 16, 12, 5, 0);
  const analyzeCalls = [];

  const r1 = await latestMixdown(
    call,
    {
      saveVersion: true,
      label: 'базовый микс',
      archiveMode: 'move',
    },
    {
      settleMs: 1,
      maxChecks: 2,
      now: () => t1.getTime(),
      nowDate: () => t1,
      doAnalyze: async (args) => {
        analyzeCalls.push(args);
        return makeFakeAnalysis(-16.0, -2.0);
      },
    },
  );

  assert.equal(r1.found, true);
  assert.equal(r1.sourceRemoved, true);
  assert.equal(existsSync(exportPath), false);
  assert.equal(r1.version.version, 'v1');
  assert.equal(r1.version.label, 'базовый микс');
  assert.equal(r1.fileName, 'v001_2026-12-16_12-05_базовый-микс.wav');
  assert.equal(existsSync(r1.file), true);
  assert.equal(r1.reference, null);
  assert.equal(analyzeCalls[0].file, exportPath);

  // Studio Pro can now export MySong.wav again cleanly without overwrite collision
  writeFileSync(exportPath, makeWavBytes(330, 0.25, 0.4));
  const t2 = new Date(2026, 11, 16, 12, 18, 0);

  const r2 = await latestMixdown(
    call,
    {
      saveVersion: true,
      note: 'срез 120 Гц + CLA-2A',
    },
    {
      settleMs: 1,
      maxChecks: 2,
      now: () => t2.getTime(),
      nowDate: () => t2,
      doAnalyze: async (args) => {
        analyzeCalls.push(args);
        return makeFakeAnalysis(-14.0, -1.0);
      },
    },
  );

  assert.equal(r2.version.version, 'v2');
  assert.equal(r2.sourceRemoved, true);
  assert.equal(existsSync(exportPath), false);
  assert.equal(r2.fileName, 'v002_2026-12-16_12-18_срез-120-Гц-CLA-2A.wav');
  assert.equal(r2.referenceVersion, 'v1');
  assert.equal(r2.referenceSource, 'previous_version');
  assert.equal(r2.reference, r1.file);
  assert.equal(analyzeCalls[1].reference, r1.file);

  // Copy mode preserves MySong.wav in Mixdown/ and explicit compareTo="v001" overrides previous version
  writeFileSync(exportPath, makeWavBytes(440, 0.25, 0.45));
  const t3 = new Date(2026, 11, 16, 12, 30, 0);

  const r3 = await latestMixdown(
    call,
    {
      saveVersion: true,
      label: 'финал тест',
      archiveMode: 'copy',
      compareTo: 'v001',
    },
    {
      settleMs: 1,
      maxChecks: 2,
      now: () => t3.getTime(),
      nowDate: () => t3,
      doAnalyze: async (args) => {
        analyzeCalls.push(args);
        return makeFakeAnalysis(-13.5, -0.8);
      },
    },
  );

  assert.equal(r3.version.version, 'v3');
  assert.equal(r3.sourceRemoved, false);
  assert.equal(existsSync(exportPath), true);
  assert.equal(r3.referenceVersion, 'v1');
  assert.equal(r3.referenceSource, 'version');
  assert.equal(r3.reference, r1.file);

  // Verify history.json contents
  const history = loadHistory(mixdownDir);
  assert.equal(history.song, 'MySong');
  assert.equal(history.versions.length, 3);
  assert.deepEqual(
    history.versions.map((v) => v.version),
    ['v1', 'v2', 'v3'],
  );
  assert.equal(history.versions[1].metrics.integratedLufs, -14.0);
  assert.equal(history.versions[1].metrics.sibilanceCandidates, 3);

  // Test audio_mixdown_versions list & compare
  const listRes = await mixdownVersions(call, { action: 'list' });
  assert.equal(listRes.count, 3);
  assert.equal(listRes.versions[0].exists, true);
  assert.equal(listRes.versions[1].label, 'срез 120 Гц + CLA-2A');

  const compareRes = await mixdownVersions(
    call,
    { action: 'compare', from: 'v1', to: 'v3', sections: [{ name: 'A', start: 0, end: 1 }] },
    {
      doAnalyze: async (args) => {
        assert.equal(args.file, r3.file);
        assert.equal(args.reference, r1.file);
        assert.equal(args.plot, false);
        assert.deepEqual(args.sections, [{ name: 'A', start: 0, end: 1 }]);
        return { comparison: { gainDb: -2.5 } };
      },
    },
  );
  assert.equal(compareRes.from.version, 'v1');
  assert.equal(compareRes.to.version, 'v3');
  assert.equal(compareRes.analysis.comparison.gainDb, -2.5);
});

test('saveVersion guarantees zero file loss on analysis error, missing compareTo, or history write failure', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 's1-wave5-rollback-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const mixdownDir = join(root, 'Mixdown');
  mkdirSync(mixdownDir, { recursive: true });
  const wavPath = join(mixdownDir, 'Track.wav');
  writeFileSync(wavPath, makeWavBytes(220, 0.2, 0.3));
  const call = async () => ({ title: 'Track', file: join(root, 'Track.song') });

  // 1. Missing compareTo fails before analyzing or archiving
  await assert.rejects(
    latestMixdown(
      call,
      { saveVersion: true, compareTo: 'v99' },
      {
        settleMs: 1,
        maxChecks: 2,
        doAnalyze: async () => {
          throw new Error('should not have run doAnalyze');
        },
      },
    ),
    /v99/,
  );
  assert.equal(existsSync(wavPath), true);
  assert.equal(existsSync(historyPathFor(mixdownDir)), false);

  // 2. Analysis error leaves original WAV intact in Mixdown/
  await assert.rejects(
    latestMixdown(
      call,
      { saveVersion: true, label: 'broken' },
      {
        settleMs: 1,
        maxChecks: 2,
        doAnalyze: async () => {
          throw new Error('analyzer crashed');
        },
      },
    ),
    /analyzer crashed/,
  );
  assert.equal(existsSync(wavPath), true);
  assert.equal(existsSync(historyPathFor(mixdownDir)), false);

  // 3. History write failure rolls back copied file and leaves source WAV untouched
  const tErr = new Date(2026, 11, 16, 14, 0, 0);
  await assert.rejects(
    latestMixdown(
      call,
      { saveVersion: true, label: 'rollback test' },
      {
        settleMs: 1,
        maxChecks: 2,
        now: () => tErr.getTime(),
        nowDate: () => tErr,
        doAnalyze: async () => makeFakeAnalysis(-15.0, -1.5),
        doSaveVersion: async (opts) => {
          const { saveMixdownVersion } = await import('../src/versions.js');
          return saveMixdownVersion(opts, {
            nowDate: () => tErr,
            writeHistory: () => {
              throw new Error('disk full');
            },
          });
        },
      },
    ),
    /disk full/,
  );
  assert.equal(existsSync(wavPath), true);
  assert.equal(
    existsSync(join(mixdownDir, 'versions', 'v001_2026-12-16_14-00_rollback-test.wav')),
    false,
  );
  assert.equal(existsSync(historyPathFor(mixdownDir)), false);
});

test('latestMixdown saveVersion + mixdownVersions real Python analyze.py end-to-end', { skip: !existsSync(python) }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 's1-wave5-e2e-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const mixdownDir = join(root, 'Mixdown');
  mkdirSync(mixdownDir, { recursive: true });
  const songFile = join(root, 'Live.song');
  const call = async () => ({ title: 'Live', file: songFile });
  const exportFile = join(mixdownDir, 'Live.wav');

  writeFileSync(exportFile, makeWavBytes(220, 0.5, 0.25));
  utimesSync(exportFile, new Date(Date.now() - 10000), new Date(Date.now() - 10000));
  const v1 = await latestMixdown(
    call,
    { saveVersion: true, label: 'версия один' },
    { settleMs: 5, maxChecks: 3 },
  );
  assert.equal(v1.version.version, 'v1');
  assert.equal(existsSync(exportFile), false);
  assert.equal(typeof v1.analysis.loudness.integratedLufs, 'number');

  writeFileSync(exportFile, makeWavBytes(440, 0.5, 0.4));
  const v2 = await latestMixdown(
    call,
    { saveVersion: true, label: 'версия два' },
    { settleMs: 5, maxChecks: 3 },
  );
  assert.equal(v2.version.version, 'v2');
  assert.equal(v2.referenceVersion, 'v1');
  assert.ok(v2.analysis.comparison);
  assert.equal(existsSync(exportFile), false);

  const cmp = await mixdownVersions(call, { action: 'compare', from: 'v1', to: 'v2' });
  assert.equal(cmp.from.fileName, basename(v1.file));
  assert.equal(cmp.to.fileName, basename(v2.file));
  assert.ok(cmp.analysis.comparison);
});

test('a replaced export survives move even when the file size is unchanged',t=>{
  const mixdownDir=mkdtempSync(join(tmpdir(),'archive-'));
  t.after(()=>rmSync(mixdownDir,{recursive:true,force:true}));
  const sourceFile=join(mixdownDir,'demo.wav');
  writeFileSync(sourceFile,'first');
  assert.throws(()=>saveMixdownVersion({mixdownDir,sourceFile,archiveMode:'move'},{
    writeHistory:()=>{writeFileSync(sourceFile,'later');utimesSync(sourceFile,1,1);}
  }),/Kept both/);
  assert.equal(readFileSync(sourceFile,'utf8'),'later');
});
