// Hearing the mix (macOS 14.2+): audio/bin/s1tap records what Studio One plays
// through a Core Audio process tap (nothing installed, the output device left
// alone), and audio/analyze.py measures a recording. Build both with
// `npm run build:audio`.
import {armedCapture} from './recorder.js';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataDir } from './paths.js';
import { bounce } from './bounce.js';
import { mixReview } from './mix-review.js';
import { loadHistory, resolveVersionEntry, resolveVersionFilePath, saveMixdownVersion } from './versions.js';

const isWin = process.platform === 'win32';
const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'audio');
export const tapBin = join(root, 'bin', 's1tap'); // macOS process tap
export const winCapture = join(root, 'capture_win.py'); // Windows WASAPI loopback
// The venv's interpreter lives under Scripts\python.exe on Windows, bin/python elsewhere.
export const python = join(root, '.venv', isWin ? 'Scripts' : 'bin', isWin ? 'python.exe' : 'python');
export const analyzer = join(root, 'analyze.py');
export const capturesDir = join(dataDir, 'captures');

// Both helpers print one JSON object; an error comes back as {"error"} with a non-zero exit.
export function runJson(cmd, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      const parse = (s) => {
        try {
          return JSON.parse(s);
        } catch {
          return null;
        }
      };
      const out = parse(stdout) || parse(stderr.trim().split('\n').pop() || '');
      if (out && out.error) return reject(new Error(out.error));
      if (err) return reject(new Error(`${cmd.split(/[\\/]/).pop()} failed: ${(stderr || err.message).trim()}`));
      if (!out) return reject(new Error(`${cmd.split(/[\\/]/).pop()} printed no result`));
      resolve(out);
    });
  });
}

import { studioPid } from './process.js';
export { studioPid };
import { undoRedo } from './settle.js';

const stamp = (d) => d.toISOString().replace(/[:.]/g, '-').replace('Z', '');

// Record `seconds` of Studio One's output. If the transport is stopped, it plays
// from the given position (or where the playhead is) and afterwards stops and puts
// the playhead back. The metronome click and precount are off while it plays and
// set back after, so they are not in the recording. Never records in Studio One.
export async function capture(call, { seconds, from_seconds, from_bars, out, device, sample_rate } = {}, deps = {}) {
  const {
    run = runJson, pid = studioPid, now = () => new Date(),
    bin = tapBin, py = python, cap = winCapture, platform = process.platform,
    rate = sample_rate || Number(process.env.STUDIO_ONE_MCP_CAPTURE_RATE) || 48000,
  } = deps;
  const win = platform === 'win32';
  if (!win && platform !== 'darwin') throw Error('Capture requires Windows or macOS');
  if (!(seconds > 0 && seconds <= 600)) throw new Error('seconds must be more than 0 and at most 600');
  if (win) {
    if (!existsSync(py) || !existsSync(cap))
      throw new Error('the Windows capturer is not set up: run "npm run build:audio" in the studio-pro-mcp folder (creates audio/.venv with soundcard)');
  } else if (!existsSync(bin)) {
    throw new Error('s1tap is not built: run "npm run build:audio" in the studio-pro-mcp folder');
  }
  const p = pid();
  if (!p && !win) throw new Error('Studio One is not running');
  const t = (await call('song')).transport;
  if (t.recording) throw new Error('Studio One is recording; capture leaves the transport alone');
  const file = out || join(capturesDir, `${stamp(now())}.wav`);
  if (win && ![44100,48000].includes(rate)) throw Error('Unsupported rate');
  if (t.playing && (from_seconds !== undefined || from_bars !== undefined)) throw Error('Stop playback before seeking');
  mkdirSync(dirname(file), { recursive: true });
  if (win && (existsSync(file)||existsSync(file+'.source.json'))) throw Error('Capture output already exists');
  const startsPlay = !t.playing;
  const home = t.position.seconds;
  let metro = null;
  let result;
  const errors = [];
  try {
    if (from_seconds !== undefined || from_bars !== undefined) await call('setTransport', { positionSeconds: from_seconds, positionBars: from_bars });
    if (startsPlay) {
      metro = await call('metronome', {});
      if (metro.click || metro.precount) await call('metronome', { click: false, precount: false });
      if (!win) await call('transport', { action: 'play' });
    }
    const [cmd, args] = win
      ? [py, [cap, '--seconds', String(seconds), '--out', file, '--rate', String(rate), ...(device ? ['--device',device] : [])]]
      : [bin, ['--pid', String(p), '--seconds', String(seconds), '--out', file]];
    const timeout = (seconds+20)*1000;
    result = win && startsPlay ? await (deps.armed || armedCapture)(cmd,args,timeout,async()=>{
      await call('transport',{action:'play'});
      const state = (await call('song')).transport;
      if (!state.playing) throw Error('Transport did not start');
    }) : await run(cmd,args,timeout);
  } catch (e) { errors.push(e.message); } finally {
    if (startsPlay) {
      await call('transport', { action: 'stop' }).catch(e=>errors.push(e.message));
      await call('setTransport', { positionSeconds: home }).catch(e=>errors.push(e.message));
      if (metro && (metro.click || metro.precount)) await call('metronome', { click: metro.click, precount: metro.precount }).catch(e=>errors.push(e.message));
    }
  }
  if (errors.length) throw new Error('Check transport, playhead and metronome. '+errors.join(' / '));
  const final = {
    ...result,
    from: from_bars ?? from_seconds ?? home,
    transport: startsPlay ? 'played for the capture, then stopped; playhead put back' : 'was already playing; left playing',
  };
  // Windows loopback only hears the Windows audio engine. Near-silence after a
  // real playback usually means Studio One's output is on an exclusive ASIO
  // driver, which bypasses it.
  if (win && typeof result.peakDb === 'number' && result.peakDb <= -140) {
    final.recommend = 'bounce';
    final.warning =
      'Captured near-silence. If Studio One plays through an exclusive ASIO driver (e.g. a "Studio USB" interface) its output bypasses Windows loopback — set its Audio Device to a Windows Audio (WASAPI) driver, or live_bounce a track and audio_analyze that instead.';
  }
  if (win) {
    final.verifiedDaw = false;
    final.source = 'windows-mix';
    final.recommend = 'bounce';
    final.warning ??= 'Unverified system mix, may contain unrelated Windows audio. Use a DAW export or bounce.';
  }
  return final;
}

// What capture backend this machine has, so the agent can choose capture vs
// bounce before trying. It cannot read Studio One's audio driver (not exposed to
// scripts), so on Windows "capture" is only a candidate: an exclusive ASIO output
// bypasses WASAPI loopback and a capture then comes back near-silent (recommend
// "bounce"). macOS taps the process directly and always hears it.
export async function audioCapabilities(deps = {}) {
  const { run = runJson, py = python, cap = winCapture, bin = tapBin, platform = process.platform } = deps;
  const win = platform === 'win32';
  if (!win && platform !== 'darwin') return {platform,captureBackend:'none',ready:false,canCapture:false,note:'Use offline WAV analysis.'};
  if (!win) {
    const ready = existsSync(bin);
    return {
      platform,
      captureBackend: 'coreaudio-process-tap',
      ready,
      canCapture: ready,
      recommended: ready ? 'capture' : 'bounce',
      reason: ready
        ? 'macOS taps Studio One directly; capture hears the process output.'
        : 's1tap is not built (run "npm run build:audio"); use live_bounce + audio_analyze.',
    };
  }
  const ready = existsSync(py) && existsSync(cap);
  let endpoints = [];
  let defaultEndpoint = null;
  let setupError = null;
  if (ready) {
    try {
      const r = await run(py, [cap, '--list'], 15000);
      endpoints = Array.isArray(r.loopbackEndpoints) ? r.loopbackEndpoints : [];
      defaultEndpoint = r.defaultSpeaker || null;
    } catch (e) {
      setupError = e.message;
    }
  }
  const canCapture = ready && endpoints.length > 0;
  return {
    platform,
    captureBackend: 'wasapi-loopback',
    ready: ready && !setupError,
    setupError,
    loopbackEndpoints: endpoints,
    defaultEndpoint,
    canCapture,
    recommended: 'bounce',
    reason: setupError || (!ready
      ? 'the Windows capturer is not set up (run "npm run build:audio"); use live_bounce + audio_analyze.'
      : canCapture
        ? 'WASAPI hears the Windows mix. ASIO may bypass it. Use audio_mixdown for the full mix.'
        : 'No WASAPI loopback endpoint is available, so audio_capture cannot hear the output; use live_bounce + audio_analyze (or export a mixdown and audio_analyze it).'),
    note: 'Even loud Windows captures are unverified and blocked for analysis.',
  };
}

// Measure a recording, optionally against a reference; writes a PNG next to it.
export async function analyze({ file, reference, sections, segment, plot = true } = {}, deps = {}) {
  const { run = runJson, py = python } = deps;
  if (!existsSync(py)) throw new Error('the analyzer is not set up: run "npm run build:audio" in the studio-pro-mcp folder');
  for (const candidate of [file,reference].filter(Boolean))
    if (existsSync(candidate+'.source.json')) throw Error('Unverified Windows mix. Use a DAW export or bounce.');
  if (!existsSync(file)) throw new Error(`no such file: ${file}`);
  if (reference && !existsSync(reference)) throw new Error(`no such file: ${reference}`);
  const args = [analyzer, file];
  if (reference) args.push('--reference', reference);
  if (sections) args.push('--sections', JSON.stringify(sections));
  if (segment) args.push('--segment', String(segment));
  if (plot) args.push('--plot', file.replace(/\.wav$/i, '') + (reference ? '-vs-reference' : '') + '.png');
  return run(py, args, 300000);
}

// Bounce one track to a WAV and measure it, then undo the bounce so the song is
// left unchanged (the rendered WAV stays in the Bounces folder). This is the
// driver-independent way to measure audio: an offline render, so it works on
// Windows even when loopback capture can't hear the output. It is one track's
// audio with its own inserts, not the full stereo mix. keepBounce leaves the
// bounced event in the song.
export async function analyzeTrack(call, { track, mode = 'inPlace', reference, keepBounce = false, plot = true } = {}, deps = {}) {
  const { doBounce = bounce, doAnalyze = analyze } = deps;
  if (!track?.trim() || !['inPlace','toNewTrack'].includes(mode)) throw new Error('Invalid track or mode');
  if (reference && !existsSync(reference)) throw new Error('Missing reference');
  if (!deps.doAnalyze && !existsSync(python)) throw new Error('Analyzer is not installed');
  const {transport:t,fileUrl,file} = await call('song');
  if (!fileUrl) throw new Error('Open an already saved document for bounce analysis.');
  if (t?.playing || t?.recording) throw Error('Stop playback first');
  if (reference && existsSync(reference+'.source.json')) throw Error('Unverified Windows mix');
  const layout = async () => (await call('tracks',{events:true})).map(({index,name,events}) =>
    [index,name,events?.map(({name,start,end,muted})=>[name,start,end,muted])]);
  const before = !keepBounce && fileUrl ? JSON.stringify(await layout()) : null;
  let b, changed = false;
  try {
    b = await doBounce(call, { track, mode }, {onCommitted: () => { changed = true; }});
    changed = true;
    if (!b.wav) throw new Error('Could not locate rendered WAV. Please save the song first.');
  } catch (error) {
    if (error?.bounced === true) changed = true;
    throw error;
  } finally {
    try {
      if (changed && !keepBounce) {
        if (fileUrl) {
          const current = await call('song');
          if (current.fileUrl!==fileUrl || current.transport.playing || current.transport.recording)
            throw Error('Unsafe Undo. Inspect the bounced project manually.');
        }
        const undo = await undoRedo(call,'undo',{steps:1});
        if (!(undo?.done > 0)) throw new Error('Bounce Undo refused. Undo was not confirmed. Check the song manually.');
      }
    } finally {
      if (changed && t?.loopRange && (await call('song')).fileUrl===fileUrl) await call('setLoop',{start:t.loopRange.start.seconds,end:t.loopRange.end.seconds,enable:t.loop});
    }
  }
  if (before && JSON.stringify(await layout())!==before)
    throw Error('Track layout differs after Undo. Inspect the project manually.');
  // Release the undo stack before starting the potentially long Python analysis.
  const analysis = await doAnalyze({file:b.wav,reference,plot});
  return { track, mode:b.mode, wav:b.wav, bounceUndone:!keepBounce, analysis };
}

export function songFilePath(song) {
  if (song?.file) return song.file;
  if (!song?.fileUrl) return null;
  try { return fileURLToPath(song.fileUrl); } catch { return null; }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function probeWav(filePath) {
  let st;
  try {
    st = statSync(filePath);
  } catch (e) {
    return { ok: false, reason: e?.code || 'stat_failed', size: 0, mtimeMs: 0 };
  }
  if (!st.isFile() || st.size <= 44) {
    return { ok: false, reason: 'incomplete', size: st.size, mtimeMs: st.mtimeMs };
  }
  let fd;
  const header = Buffer.alloc(12);
  try {
    fd = openSync(filePath, 'r');
    const bytesRead = readSync(fd, header, 0, 12, 0);
    if (bytesRead < 12) {
      return { ok: false, reason: 'incomplete', size: st.size, mtimeMs: st.mtimeMs };
    }
  } catch (e) {
    if (e?.code === 'EBUSY' || e?.code === 'EACCES') {
      return { ok: false, reason: 'locked', size: st.size, mtimeMs: st.mtimeMs };
    }
    return { ok: false, reason: e?.code || 'read_failed', size: st.size, mtimeMs: st.mtimeMs };
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
  const riff = header.subarray(0, 4).toString('ascii');
  const wave = header.subarray(8, 12).toString('ascii');
  if ((riff !== 'RIFF' && riff !== 'RF64') || wave !== 'WAVE') {
    return { ok: false, reason: 'invalid_header', size: st.size, mtimeMs: st.mtimeMs };
  }
  if ((st.mode & 0o200) !== 0) {
    let wfd;
    try {
      wfd = openSync(filePath, 'r+');
    } catch (e) {
      if (e?.code === 'EBUSY') {
        return { ok: false, reason: 'locked', size: st.size, mtimeMs: st.mtimeMs };
      }
      if (!['EPERM', 'EACCES', 'EROFS'].includes(e?.code)) {
        return { ok: false, reason: e?.code || 'lock_check_failed', size: st.size, mtimeMs: st.mtimeMs };
      }
    } finally {
      if (wfd !== undefined) {
        try { closeSync(wfd); } catch {}
      }
    }
  }
  return { ok: true, size: st.size, mtimeMs: st.mtimeMs };
}

export async function waitUntilSettled(filePath, { probe = probeWav, settleMs = 200, maxChecks = 10 } = {}) {
  let prev = null;
  for (let i = 0; i < maxChecks; i++) {
    const res = probe(filePath);
    if (res.reason === 'invalid_header') return { ready: false, reason: 'invalid_header' };
    if (res.ok && prev?.ok && res.size === prev.size && res.mtimeMs === prev.mtimeMs) {
      return { ready: true, size: res.size, mtimeMs: res.mtimeMs };
    }
    prev = res;
    if (i < maxChecks - 1 && settleMs > 0) await sleep(settleMs);
  }
  return { ready: false, reason: prev?.reason || 'writing' };
}

/**
 * Find the newest settled WAV in the open song's Mixdown folder (or `dir`) and
 * analyze it without transport or PNG output.
 */
export async function latestMixdown(call, options = {}, deps = {}) {
  const {
    reference,
    comparePrevious = false,
    staleAfterSec = 600,
    sections,
    segment,
    dir,
    saveVersion = false,
    label,
    note: versionNoteOpt,
    archiveMode = 'move',
    compareTo,
    songTitle: initialSongTitle = null,
  } = options;
  const {
    doAnalyze = analyze,
    doSaveVersion = saveMixdownVersion,
    now = () => Date.now(),
    nowDate,
    probe = probeWav,
    settleMs = 200,
    maxChecks = 10,
  } = deps;

  if (saveVersion && archiveMode !== 'move' && archiveMode !== 'copy') {
    throw new Error(`Invalid archiveMode: ${archiveMode}. Expected "move" or "copy".`);
  }

  let mixdownDir = dir;
  let songTitle = initialSongTitle;
  if (!mixdownDir) {
    const song = await call('song');
    songTitle = song?.title ?? songTitle;
    const sf = songFilePath(song);
    if (!sf) {
      return {
        found: false,
        song: songTitle,
        mixdownDir: null,
        count: 0,
        message: 'Open song is not saved yet, so its Mixdown folder cannot be located. Save the song, export a WAV (Ctrl+E), and retry.',
      };
    }
    mixdownDir = join(dirname(sf), 'Mixdown');
  }

  if (!existsSync(mixdownDir)) {
    return {
      found: false,
      song: songTitle,
      mixdownDir,
      count: 0,
      message: 'Mixdown folder does not exist yet for this song. In Studio Pro press Ctrl+E (Export Mixdown) to export a WAV, then call audio_latest_mixdown again.',
    };
  }

  let skippedUnverified = 0;
  const candidates = [];
  for (const name of readdirSync(mixdownDir)) {
    if (!/\.wav$/i.test(name)) continue;
    const filePath = join(mixdownDir, name);
    if (existsSync(filePath + '.source.json')) {
      skippedUnverified++;
      continue;
    }
    let st;
    try {
      st = statSync(filePath);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    candidates.push({
      path: filePath,
      name,
      mtimeMs: st.mtimeMs,
      birthtimeMs: st.birthtimeMs,
      size: st.size,
    });
  }

  candidates.sort((a, b) =>
    (b.mtimeMs - a.mtimeMs) || (b.birthtimeMs - a.birthtimeMs) || b.name.localeCompare(a.name),
  );

  if (candidates.length === 0) {
    return {
      found: false,
      song: songTitle,
      mixdownDir,
      count: 0,
      skippedUnverified,
      message: skippedUnverified > 0
        ? `Only unverified WASAPI capture WAVs (.source.json) were found in ${mixdownDir}. Export a DAW mixdown via Ctrl+E (Export Mixdown) and retry.`
        : `No exported WAV files found in ${mixdownDir}. In Studio Pro press Ctrl+E (Export Mixdown) to render a WAV, then call audio_latest_mixdown again.`,
    };
  }

  const latest = options.exportedPath ? candidates.find(c=>c.path===options.exportedPath) : candidates[0];
  if(!latest) throw Error('Exported WAV missing or unverified');
  const settled = await waitUntilSettled(latest.path, { probe, settleMs, maxChecks });
  if (!settled.ready) {
    return {
      found: false,
      busy: settled.reason !== 'invalid_header',
      reason: settled.reason,
      song: songTitle,
      mixdownDir,
      file: latest.path,
      fileName: latest.name,
      count: candidates.length,
      message: settled.reason === 'invalid_header'
        ? `Latest WAV "${latest.name}" has an invalid WAV header and cannot be analyzed.`
        : `Latest WAV "${latest.name}" is still being written or locked by Studio Pro (${settled.reason}). Wait for export to finish and retry.`,
    };
  }

  const nowMs = now();
  const ageSeconds = Math.max(0, Math.round(((nowMs - settled.mtimeMs) / 1000) * 10) / 10);
  const stale = ageSeconds > staleAfterSec;
  const warning = stale
    ? `Latest mixdown "${latest.name}" is ${ageSeconds}s old (older than staleAfterSec=${staleAfterSec}s). Export a fresh mixdown (Ctrl+E) if you expected recent edits.`
    : null;

  let resolvedReference = null;
  let referenceSource = null;
  let referenceVersion = null;
  let previousAgeSeconds = null;
  let note = null;

  const history = loadHistory(mixdownDir, { song: songTitle });
  if (!songTitle && history.song) songTitle = history.song;

  const findPreviousMixdownWav = async () => {
    for (const cand of candidates) {
      if(cand.path===latest.path) continue;
      const prevSettled = await waitUntilSettled(cand.path, {
        probe,
        settleMs: Math.min(settleMs, 50),
        maxChecks: 2,
      });
      if (prevSettled.ready) {
        return {
          path: cand.path,
          ageSeconds: Math.max(0, Math.round(((nowMs - prevSettled.mtimeMs) / 1000) * 10) / 10),
        };
      }
    }
    return null;
  };

  const findLatestArchivedVersion = () => {
    for (let i = history.versions.length - 1; i >= 0; i -= 1) {
      const entry = history.versions[i];
      const filePath = resolveVersionFilePath(mixdownDir, entry);
      if (filePath && existsSync(filePath)) {
        let ageSec = null;
        if (entry.createdAt) {
          const ms = Date.parse(entry.createdAt);
          if (Number.isFinite(ms)) ageSec = Math.max(0, Math.round(((nowMs - ms) / 1000) * 10) / 10);
        }
        return { entry, path: filePath, ageSeconds: ageSec };
      }
    }
    return null;
  };

  const wantExplicitVersion = compareTo != null && compareTo !== 'previous' && compareTo !== 'none';

  if (reference) {
    resolvedReference = reference;
    referenceSource = 'explicit';
  } else if (compareTo === 'none') {
    resolvedReference = null;
  } else if (wantExplicitVersion) {
    const targetEntry = resolveVersionEntry(history, compareTo);
    if (!targetEntry) {
      throw new Error(`Requested compareTo version "${compareTo}" was not found in Mixdown/versions/history.json`);
    }
    const targetPath = resolveVersionFilePath(mixdownDir, targetEntry);
    if (!targetPath || !existsSync(targetPath)) {
      throw new Error(`WAV file for compareTo version ${targetEntry.version} is missing: ${targetPath}`);
    }
    resolvedReference = targetPath;
    referenceSource = 'version';
    referenceVersion = targetEntry.version;
    if (targetEntry.createdAt) {
      const ms = Date.parse(targetEntry.createdAt);
      if (Number.isFinite(ms)) previousAgeSeconds = Math.max(0, Math.round(((nowMs - ms) / 1000) * 10) / 10);
    }
  } else if (compareTo === 'previous' || saveVersion) {
    const prevVer = findLatestArchivedVersion();
    if (prevVer) {
      resolvedReference = prevVer.path;
      referenceSource = 'previous_version';
      referenceVersion = prevVer.entry.version;
      previousAgeSeconds = prevVer.ageSeconds;
    } else if (options.exportedPath && saveVersion) {
      note='No archived WAV yet. This is the baseline.';
    } else if (comparePrevious) {
      const prevWav = await findPreviousMixdownWav();
      if (prevWav) {
        resolvedReference = prevWav.path;
        referenceSource = 'previous_mixdown';
        previousAgeSeconds = prevWav.ageSeconds;
      } else {
        note = 'comparePrevious was requested, but Mixdown has fewer than 2 ready WAV files and no archived versions yet; analyzed the latest mixdown without A/B reference.';
      }
    } else if (compareTo === 'previous') {
      const prevWav = await findPreviousMixdownWav();
      if (prevWav) {
        resolvedReference = prevWav.path;
        referenceSource = 'previous_mixdown';
        previousAgeSeconds = prevWav.ageSeconds;
      } else {
        note = 'compareTo="previous" was requested, but no previous version exists yet; analyzed the latest mixdown without A/B reference.';
      }
    }
  } else if (comparePrevious) {
    const prevWav = await findPreviousMixdownWav();
    if (prevWav) {
      resolvedReference = prevWav.path;
      referenceSource = 'previous_mixdown';
      previousAgeSeconds = prevWav.ageSeconds;
    } else {
      note = 'comparePrevious was requested, but Mixdown has fewer than 2 ready WAV files; analyzed the latest mixdown without A/B reference.';
    }
  }

  const analysis = await doAnalyze({
    file: latest.path,
    reference: resolvedReference ?? undefined,
    sections,
    segment,
    plot: false,
  });

  const versionLabel = label ?? versionNoteOpt ?? null;
  let saved = null;
  if (saveVersion) {
    saved = await doSaveVersion(
      {
        mixdownDir,
        song: songTitle,
        sourceFile: latest.path,
        sourceSize: settled.size,
        sourceMtimeMs: settled.mtimeMs,
        label: versionLabel,
        archiveMode,
        analysis,
        referenceVersion,
        referenceName: resolvedReference ? basename(resolvedReference) : null,
      },
      nowDate ? { nowDate } : {},
    );
  }

  return {
    found: true,
    song: songTitle,
    mixdownDir,
    file: saved ? saved.entry.path : latest.path,
    fileName: saved ? saved.entry.fileName : latest.name,
    originalFile: latest.path,
    sourceRemoved: saved ? saved.sourceRemoved : false,
    version: saved ? saved.entry : null,
    ...(saved ? {mixReview:mixReview(saved.entry,history.versions.find(v=>v.version===referenceVersion))}:{}),
    historyFile: saved ? saved.historyFile : null,
    sizeBytes: settled.size,
    modifiedAt: new Date(settled.mtimeMs).toISOString(),
    ageSeconds,
    staleAfterSec,
    stale,
    warning,
    note,
    candidatesCount: candidates.length,
    reference: resolvedReference,
    referenceName: resolvedReference ? basename(resolvedReference) : null,
    referenceSource,
    referenceVersion,
    previousAgeSeconds,
    analysis,
  };
}
