import { existsSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { python, runJson, songFilePath } from './audio.js';
import { readSong } from './song.js';

export const vocalAnalyzer = fileURLToPath(new URL('../audio/vocal_analyze.py', import.meta.url));
export const DEFAULT_VOCAL_CHECKS = ['pitch', 'dynamics', 'resonances', 'sibilance', 'plosives', 'breaths'];
export const VOCAL_CHECKS = [...DEFAULT_VOCAL_CHECKS, 'alignment'];

function resolveMediaPath(rawPath, songFile) {
  if (!rawPath) return null;
  if (isAbsolute(rawPath) && existsSync(rawPath)) return rawPath;
  if (songFile) {
    const rel = resolve(dirname(songFile), rawPath);
    if (existsSync(rel)) return rel;
  }
  return existsSync(rawPath) ? rawPath : null;
}

/**
 * Strictly read-only: resolve a track's active audio clip WAV file from the saved
 * .song (or .song.autosave) without bouncing or touching Studio Pro transport.
 */
export async function resolveTrackAudio(call, trackName, deps = {}) {
  const { read = readSong } = deps;
  const song = await call('song');
  const songFile = songFilePath(song);
  if (!songFile) {
    throw new Error(`Cannot resolve track "${trackName}": save the song first or pass "file" directly.`);
  }
  const archivePath = existsSync(songFile)
    ? songFile
    : (existsSync(`${songFile}.autosave`) ? `${songFile}.autosave` : null);
  if (!archivePath) {
    throw new Error(`Song file not found on disk: ${songFile}. Save the song or pass "file" directly.`);
  }

  const data = read(archivePath);
  const matches = (data.tracks || []).filter((t) => t.name === trackName);
  if (matches.length === 0) {
    throw new Error(`Track "${trackName}" not found in ${archivePath}. Save the song if it was just added, or pass "file".`);
  }
  if (matches.length > 1) {
    throw new Error(`Track name "${trackName}" is ambiguous (${matches.length} tracks). Pass "file" directly.`);
  }
  const track = matches[0];
  const activeEvents = (track.events || []).filter((ev) => !ev.muted && ev.file);
  if (!activeEvents.length) {
    throw new Error(`Track "${trackName}" has no active audio clip with a WAV file in ${archivePath}. Export/bounce it or pass "file".`);
  }

  const uniqueFiles = [...new Set(activeEvents.map((ev) => resolveMediaPath(ev.file, songFile)).filter(Boolean))];
  if (!uniqueFiles.length) {
    throw new Error(`Audio file(s) referenced by track "${trackName}" were not found on disk. Pass "file" directly.`);
  }
  if (uniqueFiles.length > 1) {
    throw new Error(
      `Track "${trackName}" references ${uniqueFiles.length} distinct audio files. Export/bounce the track or pass "file" directly.`,
    );
  }
  return {
    track: trackName,
    file: uniqueFiles[0],
    songFile: archivePath,
    eventCount: activeEvents.length,
  };
}

/**
 * Run read-only professional vocal analysis (7 DSP modules) via audio/vocal_analyze.py.
 */
export async function vocalAnalyze(call, args = {}, deps = {}) {
  const {
    file,
    track,
    doubles = [],
    key,
    from,
    to,
    checks,
    maxEvents = 20,
  } = args;
  const {
    run = runJson,
    py = python,
    script = vocalAnalyzer,
    resolveTrack = resolveTrackAudio,
  } = deps;

  if (Boolean(file) === Boolean(track)) {
    throw new Error('Specify strictly one of "file" or "track".');
  }
  if (from !== undefined && (typeof from !== 'number' || !Number.isFinite(from) || from < 0)) {
    throw new Error('"from" must be a non-negative number of seconds.');
  }
  if (to !== undefined && (typeof to !== 'number' || !Number.isFinite(to) || to <= (from ?? 0))) {
    throw new Error('"to" must be greater than "from".');
  }
  if (from !== undefined && to !== undefined && to - from > 600) {
    throw new Error('Maximum analysis range is 600 seconds.');
  }
  if (!existsSync(py)) {
    throw new Error(`Python venv not found at ${py}. Run "npm run build:audio".`);
  }
  if (!existsSync(script)) {
    throw new Error(`Vocal analyzer script missing at ${script}.`);
  }

  let leadPath;
  let sourceMeta;
  if (file) {
    if (!existsSync(file)) throw new Error(`Audio file not found: ${file}`);
    leadPath = file;
    sourceMeta = { kind: 'file', file };
  } else {
    const resolved = await resolveTrack(call, track, deps);
    leadPath = resolved.file;
    sourceMeta = { kind: 'track', track, file: leadPath, songFile: resolved.songFile };
  }

  const resolvedDoubles = [];
  for (const item of doubles || []) {
    if (existsSync(item)) {
      resolvedDoubles.push({ name: item.split(/[\\/]/).pop(), file: item, offsetSec: 0 });
    } else {
      const r = await resolveTrack(call, item, deps);
      resolvedDoubles.push({ name: r.track, file: r.file, offsetSec: 0 });
    }
  }

  if ([leadPath,...resolvedDoubles.map(d=>d.file)].some(path=>existsSync(path+'.source.json')))
    throw new Error('Unverified Windows mix. Use local vocal exports.');
  const activeChecks = checks?.length ? [...checks] : [...DEFAULT_VOCAL_CHECKS];
  if (resolvedDoubles.length > 0 && !activeChecks.includes('alignment')) {
    activeChecks.push('alignment');
  }
  for (const c of activeChecks) {
    if (!VOCAL_CHECKS.includes(c)) {
      throw new Error(`Unknown vocal_analyze check "${c}". Allowed: ${VOCAL_CHECKS.join(', ')}`);
    }
  }

  const job = {
    file: leadPath,
    doubles: resolvedDoubles,
    key: key || undefined,
    from: from ?? 0,
    to: to ?? undefined,
    checks: activeChecks,
    maxEvents,
  };

  const result = await run(py, [script, JSON.stringify(job)], 300000);
  return {
    source: sourceMeta,
    doublesResolved: resolvedDoubles.map((d) => ({ name: d.name, file: d.file })),
    ...result,
  };
}
