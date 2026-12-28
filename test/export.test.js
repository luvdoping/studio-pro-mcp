import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportMixdown } from '../src/export.js';

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'export-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fakeWavHeader(bytes = 64) {
  const b = Buffer.alloc(bytes);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(bytes - 8, 4);
  b.write('WAVE', 8, 'ascii');
  return b;
}

test('exportMixdown archives existing WAV preserving mtime, exports new WAV and runs latestMixdown comparePrevious', async (t) => {
  const dir = temp(t);
  const songFile = join(dir, 'Tune', 'Tune.song');
  const mixDir = join(dir, 'Tune', 'Mixdown');
  mkdirSync(mixDir, { recursive: true });
  writeFileSync(songFile, '');

  const existing = join(mixDir, 'Tune.wav');
  writeFileSync(existing, fakeWavHeader(64));
  const oldTime = new Date('2026-12-16T07:00:00Z');
  utimesSync(existing, oldTime, oldTime);

  const seenAnalyze = [];
  const call = async () => ({
    title: 'Tune',
    file: songFile,
    transport: { playing: false, recording: false },
  });

  const res = await exportMixdown(
    call,
    { comparePrevious: true },
    {
      platform: 'win32',
      now: () => new Date(2026, 11, 16, 11, 40, 5),
      settleMs: 1,
      runHelper: async ({ mixdownDir }) => {
        // Existing Tune.wav was already archived before helper ran
        assert.equal(existsSync(join(mixdownDir, 'Tune.wav')), false);
        const out = join(mixdownDir, 'Tune.wav');
        writeFileSync(out, fakeWavHeader(128));
        return { ok: true, dialogTitle: 'Экспорт микса', durationMs: 420, detectedFile: out };
      },
      doLatestMixdown: async (_c, opts) => {
        // Delegate to real latestMixdown with mocked doAnalyze
        const { latestMixdown } = await import('../src/audio.js');
        return latestMixdown(_c, opts, {
          settleMs: 1,
          doAnalyze: async (a) => {
            seenAnalyze.push(a);
            return { ok: true };
          },
        });
      },
    },
  );

  assert.equal(res.exported, true);
  assert.equal(res.archivedFiles.length, 1);
  assert.equal(existsSync(res.archivedFiles[0].to), true);
  assert.equal(res.fileName, 'Tune.wav');
  assert.equal(res.referenceSource, 'previous_mixdown');
  assert.equal(res.reference, res.archivedFiles[0].to);
  assert.equal(seenAnalyze[0].file, join(mixDir, 'Tune.wav'));
  assert.equal(seenAnalyze[0].reference, res.archivedFiles[0].to);
});

test('exportMixdown with analyze=false returns exported WAV metadata directly', async (t) => {
  const dir = temp(t);
  const songFile = join(dir, 'Demo', 'Demo.song');
  mkdirSync(join(dir, 'Demo'), { recursive: true });
  writeFileSync(songFile, '');

  const call = async () => ({
    title: 'Demo',
    file: songFile,
    transport: { playing: false, recording: false },
  });

  let analyzeCalled = false;
  const res = await exportMixdown(
    call,
    { analyze: false },
    {
      platform: 'win32',
      settleMs: 1,
      runHelper: async ({ mixdownDir }) => {
        const out = join(mixdownDir, 'Demo.wav');
        writeFileSync(out, fakeWavHeader(96));
        return { ok: true, durationMs: 250, detectedFile: out };
      },
      doLatestMixdown: async () => {
        analyzeCalled = true;
        return {};
      },
    },
  );

  assert.equal(analyzeCalled, false);
  assert.equal(res.exported, true);
  assert.equal(res.sizeBytes, 96);
  assert.equal(res.fileName, 'Demo.wav');
});

test('exportMixdown refuses playing transport, recording transport, and unsaved song before helper or archiving', async (t) => {
  const dir = temp(t);
  const songFile = join(dir, 'S', 'S.song');
  const mixDir = join(dir, 'S', 'Mixdown');
  mkdirSync(mixDir, { recursive: true });
  writeFileSync(songFile, '');
  const existing = join(mixDir, 'S.wav');
  writeFileSync(existing, fakeWavHeader());

  let helperCalls = 0;
  const deps = {
    platform: 'win32',
    runHelper: async () => {
      helperCalls++;
      return { ok: true };
    },
  };

  await assert.rejects(
    exportMixdown(async () => ({ title: 'S', file: songFile, transport: { playing: true, recording: false } }), {}, deps),
    /Stop transport/,
  );
  await assert.rejects(
    exportMixdown(async () => ({ title: 'S', file: songFile, transport: { playing: false, recording: true } }), {}, deps),
    /Stop transport/,
  );
  await assert.rejects(
    exportMixdown(async () => ({ title: 'S', transport: { playing: false, recording: false } }), {}, deps),
    /Save the song/,
  );
  assert.equal(helperCalls, 0);
  assert.equal(existsSync(existing), true);
});

test('exportMixdown surfaces dialog_not_found, unexpected_dialog with screenshot, timeout, and missing WAV errors', async (t) => {
  const dir = temp(t);
  const songFile = join(dir, 'E', 'E.song');
  mkdirSync(join(dir, 'E'), { recursive: true });
  writeFileSync(songFile, '');
  const call = async () => ({ title: 'E', file: songFile, transport: { playing: false, recording: false } });

  await assert.rejects(
    exportMixdown(call, {}, {
      platform: 'win32',
      sleep: async () => {},
      runHelper: async () => ({ ok: false, reason: 'dialog_not_found', error: 'Export Mixdown dialog did not open' }),
    }),
    /dialog_not_found/,
  );

  let commandOpened = false;
  const fallbackCall = async (op, args) => {
    if (op === 'song') return { title: 'E', file: songFile, transport: { playing: false, recording: false } };
    if (op === 'command' && args.category === 'Session' && args.name === 'Export Mixdown') {
      commandOpened = true;
      return { executed: true };
    }
    throw new Error(op);
  };
  const fallbackRes = await exportMixdown(fallbackCall, { analyze: false }, {
    platform: 'win32',
    sleep: async () => {},
    settleMs: 1,
    runHelper: async ({ mixdownDir, waitForDialogOnly }) => {
      if (!waitForDialogOnly) return { ok: false, reason: 'dialog_not_found', error: 'Ctrl+E ignored' };
      const out = join(mixdownDir, 'E.wav');
      writeFileSync(out, fakeWavHeader(80));
      return { ok: true, dialogTitle: 'Экспорт микса', durationMs: 300, detectedFile: out };
    },
  });
  assert.equal(commandOpened, true);
  assert.equal(fallbackRes.triggerMethod, 'command_fallback');
  assert.equal(fallbackRes.fileName, 'E.wav');

  await assert.rejects(
    exportMixdown(call, {}, {
      platform: 'win32',
      runHelper: async () => ({
        ok: false,
        reason: 'unexpected_dialog',
        dialogTitle: 'Предупреждение',
        screenshot: 'C:/captures/export-unexpected.png',
        error: 'Unexpected dialog opened',
      }),
    }),
    /unexpected_dialog.*Предупреждение.*export-unexpected\.png/,
  );

  await assert.rejects(
    exportMixdown(call, {}, {
      platform: 'win32',
      runHelper: async () => ({ ok: false, reason: 'timeout', error: 'Export did not complete within 10s' }),
    }),
    /timeout/,
  );

  await assert.rejects(
    exportMixdown(call, {}, {
      platform: 'win32',
      runHelper: async () => ({ ok: true, durationMs: 100, detectedFile: null }),
    }),
    /no new WAV file appeared/,
  );
});

test('versioned exports use the detected file and previous archive, never a newer unrelated WAV',async t=>{
  const dir=temp(t),mix=join(dir,'Mixdown'),file=join(dir,'Song.song');
  mkdirSync(mix);writeFileSync(file,'');
  const unrelated=join(mix,'reference.wav');
  writeFileSync(unrelated,fakeWavHeader());
  const future=new Date(Date.now()+100000);
  utimesSync(unrelated,future,future);
  let count=0;
  const run=()=>exportMixdown(async()=>({file,title:'Song',transport:{playing:false}}),{saveVersion:true},{
    platform:'win32',settleMs:1,
    runHelper:async()=>{
      const detectedFile=join(mix,'Song.wav');
      writeFileSync(detectedFile,fakeWavHeader(128+(++count)));
      return {ok:true,detectedFile};
    },
    doLatestMixdown:async(c,a)=>(await import('../src/audio.js')).latestMixdown(c,a,{
      settleMs:1,doAnalyze:async()=>({loudness:{integratedLufs:-16+count}})
    })
  });
  const a=await run(),b=await run();
  assert.ok(existsSync(unrelated));
  assert.equal(a.reference,null);
  assert.equal(b.reference,a.file);
  assert.equal(b.version.version,'v2');
  assert.equal(b.mixReview.delta.integratedLufs,1);
});

test('rack review permits only silent scans and distinguishes unavailable settings',async()=>{
  const {auditRack}=await import('../src/mix-review.js');
  const r=await auditRack(async op=>{
    assert.equal(op,'inserts');
    return [{inserts:Array.from({length:5},(_,slot)=>({slot,name:'P'}))}];
  },{channel:'Vox'},async(c,a)=>{
    assert.equal(a.allowEditorFallback,false);
    if(a.slot===1) throw Error('unsupported');
    return {plugin:'P',params:[{title:'Gain',text:'-3 dB'}]};
  });
  assert.equal(r.items[0].params[0].text,'-3 dB');
  assert.equal(r.items[1].coverage,'unavailable');
  assert.equal(r.nextSlot,4);
});
