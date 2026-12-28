import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, utimesSync } from 'node:fs';
import { join, dirname, basename, parse } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capturesDir, latestMixdown, probeWav, waitUntilSettled } from './audio.js';
import { safeRenameSync } from './storage.js';

const psHelperPath = fileURLToPath(new URL('../scripts/export-mixdown-win.ps1', import.meta.url));
const EXPORT_NOTE = 'Export range and WAV format follow the last settings used in Studio Pro Export Mixdown (Ctrl+E).';

function songFilePath(song) {
  if (song?.file) return song.file;
  if (!song?.fileUrl) return null;
  try {
    return fileURLToPath(song.fileUrl);
  } catch {
    return null;
  }
}

function formatStamp(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function listMixdownWavs(mixdownDir) {
  const items = [];
  if (!existsSync(mixdownDir)) return items;
  for (const name of readdirSync(mixdownDir)) {
    if (!/\.wav$/i.test(name)) continue;
    const filePath = join(mixdownDir, name);
    if (existsSync(filePath + '.source.json')) continue;
    let st;
    try {
      st = statSync(filePath);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    items.push({
      path: filePath,
      name,
      size: st.size,
      mtimeMs: st.mtimeMs,
      atime: st.atime,
      mtime: st.mtime,
    });
  }
  items.sort((a, b) => (b.mtimeMs - a.mtimeMs) || b.name.localeCompare(a.name));
  return items;
}

function archiveStem(mixdownDir, filePath, stamp) {
  const st = statSync(filePath);
  const { name } = parse(filePath);
  let candidate = join(mixdownDir, `${name}_${stamp}.wav`);
  let n = 2;
  while (existsSync(candidate)) {
    candidate = join(mixdownDir, `${name}_${stamp}_${n}.wav`);
    n++;
  }
  safeRenameSync(filePath, candidate);
  utimesSync(candidate, st.atime, st.mtime);
  return { from: filePath, to: candidate };
}

export function runExportHelper({ mixdownDir, timeoutSec = 300, screenshotDir = capturesDir, waitForDialogOnly = false }) {
  return new Promise((resolve, reject) => {
    const args = [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      psHelperPath,
      '-MixdownDir',
      mixdownDir,
      '-TimeoutSec',
      String(timeoutSec),
    ];
    if (screenshotDir) args.push('-ScreenshotDir', screenshotDir);
    if (waitForDialogOnly) args.push('-WaitForDialogOnly');
    execFile('powershell.exe', args, { timeout: (timeoutSec + 30) * 1000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
      const last = lines.length ? lines[lines.length - 1] : '';
      let parsed = null;
      if (last) {
        try {
          parsed = JSON.parse(last);
        } catch {
          parsed = null;
        }
      }
      if (parsed) return resolve(parsed);
      if (err) return reject(new Error(`Export helper failed: ${(stderr || err.message).trim()}`));
      reject(new Error('Export helper produced no JSON output'));
    });
  });
}

/**
 * Trigger Studio Pro Export Mixdown externally (Ctrl+E -> Enter) via UIA/SendInput
 * without blocking the JS bridge, wait for the finished WAV, and optionally run
 * audio_latest_mixdown analysis.
 */
export async function exportMixdown(call, options = {}, deps = {}) {
  const {
    analyze = true,
    comparePrevious = false,
    reference,
    sections,
    segment,
    timeoutSec = 300,
    archiveExisting = true,
    saveVersion = false,
    label,
    note,
    archiveMode = 'move',
    compareTo,
  } = options;
  const {
    platform = process.platform,
    runHelper = runExportHelper,
    doLatestMixdown = latestMixdown,
    probe = probeWav,
    settle = waitUntilSettled,
    now = () => new Date(),
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    screenshotDir = capturesDir,
    settleMs = 200,
    maxChecks = 15,
    useCommandFallback = true,
  } = deps;

  if (platform !== 'win32') {
    throw new Error('audio_export_mixdown is currently supported on Windows only');
  }
  if (typeof timeoutSec !== 'number' || !Number.isFinite(timeoutSec) || timeoutSec < 5 || timeoutSec > 600) {
    throw new Error('timeoutSec must be between 5 and 600');
  }

  const song = await call('song');
  if (!song?.transport || song.transport.playing || song.transport.recording) {
    throw new Error('Stop transport before exporting mixdown');
  }
  const songFile = songFilePath(song);
  if (!songFile) {
    throw new Error('Save the song before exporting mixdown');
  }

  const mixdownDir = join(dirname(songFile), 'Mixdown');
  mkdirSync(mixdownDir, { recursive: true });

  const archivedFiles = [];
  if (archiveExisting) {
    const existing = listMixdownWavs(mixdownDir);
    const stamp = formatStamp(now());
    const toArchive = [];
    const expectedName = song.title ? `${song.title}.wav`.toLowerCase() : null;
    const byTitle = expectedName ? existing.find((x) => x.name.toLowerCase() === expectedName) : null;
    if (byTitle) toArchive.push(byTitle);
    // A newer WAV may be a reference or another mix. Never rename it by recency.
    for (const item of toArchive) {
      archivedFiles.push(archiveStem(mixdownDir, item.path, stamp));
    }
  }

  const beforeMap = new Map(
    listMixdownWavs(mixdownDir).map((x) => [x.path, `${x.size}:${x.mtimeMs}`]),
  );

  let helperRes = await runHelper({ mixdownDir, timeoutSec, screenshotDir, waitForDialogOnly: false });
  let triggerMethod = 'ctrl_e';

  if (!helperRes?.ok && helperRes?.reason === 'dialog_not_found' && useCommandFallback) {
    triggerMethod = 'command_fallback';
    const helperPromise = runHelper({ mixdownDir, timeoutSec, screenshotDir, waitForDialogOnly: true });
    await sleep(250);
    const cmdPromise = Promise.resolve()
      .then(() => call('command', { category: 'Session', name: 'Export Mixdown' }, { timeoutMs: Math.min(timeoutSec, 60) * 1000 }))
      .catch((e) => ({ _cmdError: e?.message || String(e) }));
    helperRes = await helperPromise;
    await cmdPromise;
  }

  if (!helperRes?.ok) {
    const details = [
      helperRes?.error || 'Export Mixdown failed',
      helperRes?.reason ? `reason=${helperRes.reason}` : null,
      helperRes?.dialogTitle ? `dialog=${JSON.stringify(helperRes.dialogTitle)}` : null,
      helperRes?.screenshot ? `screenshot=${helperRes.screenshot}` : null,
    ].filter(Boolean);
    throw new Error(details.join(' | '));
  }

  const afterList = listMixdownWavs(mixdownDir);
  const changed = afterList.filter((x) => beforeMap.get(x.path) !== `${x.size}:${x.mtimeMs}`);
  let newWavPath = null;
  if (helperRes.detectedFile && existsSync(helperRes.detectedFile)) {
    const sig = beforeMap.get(helperRes.detectedFile);
    const st = statSync(helperRes.detectedFile);
    if (sig !== `${st.size}:${st.mtimeMs}`) newWavPath = helperRes.detectedFile;
  }
  if(newWavPath && !changed.some(x=>x.path===newWavPath)) throw Error('Unexpected export location');
  if(!newWavPath && changed.length>1) throw Error('Ambiguous export: multiple changed WAVs');
  if (!newWavPath && changed.length > 0) {
    newWavPath = changed[0].path;
  }
  if (!newWavPath) {
    throw new Error('Export finished, but no new WAV file appeared in Mixdown. Check Export Mixdown settings (Format: WAV, Location: song Mixdown folder).');
  }

  const settled = await settle(newWavPath, { probe, settleMs, maxChecks });
  if (!settled.ready) {
    throw new Error(`Exported WAV "${basename(newWavPath)}" is not ready (${settled.reason})`);
  }

  if (analyze === false) {
    return {
      exported: true,
      triggerMethod,
      song: song.title ?? null,
      mixdownDir,
      file: newWavPath,
      fileName: basename(newWavPath),
      sizeBytes: settled.size,
      durationMs: helperRes.durationMs ?? null,
      archivedFiles,
      note: EXPORT_NOTE,
    };
  }

  const current=await call('song');
  if(songFilePath(current)!==songFile) throw Error('Song changed during export. WAV left untouched.');
  const mixdown = await doLatestMixdown(call, {
    exportedPath:newWavPath,
    dir: mixdownDir,
    songTitle: song.title ?? null,
    comparePrevious,
    reference,
    sections,
    segment,
    staleAfterSec: 600,
    saveVersion,
    label,
    note,
    archiveMode,
    compareTo,
  });

  return {
    exported: true,
    triggerMethod,
    durationMs: helperRes.durationMs ?? null,
    archivedFiles,
    ...mixdown,
    song: song.title ?? mixdown.song,
    note: mixdown.note ? `${mixdown.note} ${EXPORT_NOTE}` : EXPORT_NOTE,
  };
}
