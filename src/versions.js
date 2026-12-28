import {
  constants, copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  utimesSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { analyze, songFilePath } from './audio.js';
import { atomicWrite, safeUnlinkSync } from './storage.js';

const HISTORY_FILENAME = 'history.json';
const VERSIONS_SUBDIR = 'versions';
const WIN_FORBIDDEN_RE = /[<>:"/\\|?*\u0000-\u001f]/g;

/**
 * Normalize a version identifier (e.g. "v001", "V1", "1") into canonical "v1" form.
 * Returns null if the input is not a valid version identifier.
 */
export function normalizeVersionId(raw) {
  if (raw == null) return null;
  const text = String(raw).trim();
  const match = /^v?(\d+)$/i.exec(text);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isInteger(num) || num < 1) return null;
  return `v${num}`;
}

/**
 * Extract numeric version index from a version identifier (e.g. "v3" -> 3).
 */
export function versionNumber(versionId) {
  const norm = normalizeVersionId(versionId);
  return norm ? Number(norm.slice(1)) : 0;
}

/**
 * Convert an arbitrary Unicode/Cyrillic or Latin label into a Windows-safe filename slug.
 */
export function slugifyLabel(label, maxLen = 60) {
  if (label == null) return '';
  let text = String(label).normalize('NFC').trim();
  if (!text) return '';
  text = text
    .replace(WIN_FORBIDDEN_RE, ' ')
    .replace(/[\s_]+/g, '-')
    .replace(/[^\p{L}\p{N}-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!text) return '';
  if (text.length > maxLen) {
    text = text.slice(0, maxLen).replace(/-+$/g, '');
  }
  return text;
}

/**
 * Format a Date as YYYY-MM-DD_HH-mm in local time for version filenames.
 */
export function formatTimestampForFilename(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const pad2 = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}_${pad2(d.getHours())}-${pad2(d.getMinutes())}`;
}

export function versionsDirFor(mixdownDir) {
  return join(mixdownDir, VERSIONS_SUBDIR);
}

export function historyPathFor(mixdownDir) {
  return join(versionsDirFor(mixdownDir), HISTORY_FILENAME);
}

/**
 * Load Mixdown/versions/history.json, returning an empty history structure when missing.
 */
export function loadHistory(mixdownDir, { song = null } = {}) {
  const historyPath = historyPathFor(mixdownDir);
  if (!existsSync(historyPath)) {
    return { schema: 1, song, versions: [] };
  }
  const raw = readFileSync(historyPath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.versions)) {
    throw new Error(`Invalid mixdown version history file: ${historyPath}`);
  }
  return {
    schema: parsed.schema ?? 1,
    song: parsed.song ?? song ?? null,
    versions: parsed.versions,
  };
}

/**
 * Atomically write history.json via temporary file + rename.
 */
export function saveHistoryAtomic(mixdownDir, history) {
  const dir = versionsDirFor(mixdownDir);
  mkdirSync(dir, { recursive: true });
  const historyPath = historyPathFor(mixdownDir);
  atomicWrite(historyPath, `${JSON.stringify(history, null, 2)}\n`);
  return historyPath;
}

/**
 * Find a version entry by canonical or zero-padded version ID ("v1", "v001", "1").
 */
export function resolveVersionEntry(history, ref) {
  const target = normalizeVersionId(ref);
  if (!target || !history || !Array.isArray(history.versions)) return null;
  return history.versions.find((entry) => normalizeVersionId(entry?.version) === target) ?? null;
}

/**
 * Extract compact summary metrics from an analyze.py result object.
 */
export function extractMetrics(analysis) {
  if (!analysis || typeof analysis !== 'object') return null;
  const sections = Array.isArray(analysis.matchedSections) ? analysis.matchedSections : [];
  const firstSection = sections[0] ?? null;

  let sibilanceCandidates = null;
  if (sections.length > 0) {
    let total = 0;
    let sawCount = false;
    for (const sec of sections) {
      if (typeof sec?.events?.candidateCount === 'number') {
        total += sec.events.candidateCount;
        sawCount = true;
      }
    }
    if (sawCount) sibilanceCandidates = total;
  }

  return {
    integratedLufs: analysis.loudness?.integratedLufs ?? null,
    truePeakDbtp: analysis.peaks?.truePeakDbtp ?? null,
    crestFactorDb: analysis.peaks?.crestFactorDb ?? null,
    clippedSamples: analysis.peaks?.clippedSamples ?? null,
    low120MonoLossDb: firstSection?.mix?.low120?.monoLossDb ?? null,
    low120Correlation:
      analysis.stereo?.lowEnd?.correlation ??
      firstSection?.mix?.low120?.correlation ??
      null,
    sibilanceCandidates,
    seconds: analysis.seconds ?? null,
    sampleRate: analysis.sampleRate ?? null,
  };
}

function buildVersionFilename({ num, createdAt, slug, versionsDir }) {
  const padded = `v${String(num).padStart(3, '0')}`;
  const stamp = formatTimestampForFilename(createdAt);
  const base = slug ? `${padded}_${stamp}_${slug}` : `${padded}_${stamp}`;
  let candidate = `${base}.wav`;
  let suffix = 2;
  while (existsSync(join(versionsDir, candidate))) {
    candidate = `${base}_${suffix}.wav`;
    suffix += 1;
  }
  return candidate;
}

/**
 * Archive an analyzed mixdown WAV into Mixdown/versions/ and update history.json transactionally.
 */
export function saveMixdownVersion(
  {
    mixdownDir,
    song = null,
    sourceFile,
    sourceSize,
    sourceMtimeMs,
    label = null,
    archiveMode = 'move',
    analysis = null,
    referenceVersion = null,
    referenceName = null,
  },
  deps = {},
) {
  if (!mixdownDir) throw new Error('mixdownDir is required to save a mixdown version');
  if (!sourceFile || !existsSync(sourceFile)) {
    throw new Error(`Source WAV does not exist: ${sourceFile}`);
  }
  if (archiveMode !== 'move' && archiveMode !== 'copy') {
    throw new Error(`Invalid archiveMode: ${archiveMode}. Expected "move" or "copy".`);
  }

  const {
    nowDate = () => new Date(),
    writeHistory = saveHistoryAtomic,
  } = deps;

  const createdDate = nowDate();
  const versionsDir = versionsDirFor(mixdownDir);
  mkdirSync(versionsDir, { recursive: true });

  const history = loadHistory(mixdownDir, { song });
  const maxNum = history.versions.reduce(
    (max, item) => Math.max(max, versionNumber(item?.version)),
    0,
  );
  const nextNum = Math.max(maxNum + 1, history.versions.length + 1);
  const versionId = `v${nextNum}`;
  const cleanLabel = label != null && String(label).trim() ? String(label).trim() : null;
  const slug = slugifyLabel(cleanLabel);
  const fileName = buildVersionFilename({
    num: nextNum,
    createdAt: createdDate,
    slug,
    versionsDir,
  });
  const destPath = join(versionsDir, fileName);

  const expectedSize = typeof sourceSize === 'number' ? sourceSize : statSync(sourceFile).size;

  const original=statSync(sourceFile);
  if (!original.isFile() || original.size!==expectedSize ||
      (Number.isFinite(sourceMtimeMs) && sourceMtimeMs!==original.mtimeMs))
    throw new Error('Export changed during analysis. Check the source before archiving.');
  copyFileSync(sourceFile, destPath, constants.COPYFILE_EXCL);
  const copiedStat = statSync(destPath);
  if (copiedStat.size !== expectedSize) {
    safeUnlinkSync(destPath, { ignoreNotFound: true, ignoreErrors: true });
    throw new Error(
      `Copied version size mismatch (${copiedStat.size} !== ${expectedSize}) for ${destPath}`,
    );
  }

  if (typeof sourceMtimeMs === 'number' && Number.isFinite(sourceMtimeMs)) {
    const mtime = new Date(sourceMtimeMs);
    try {
      utimesSync(destPath, mtime, mtime);
    } catch {
      // Non-fatal if filesystem disallows timestamp update
    }
  }

  const entry = {
    version: versionId,
    fileName,
    path: destPath,
    createdAt: createdDate.toISOString(),
    sourceFileName: basename(sourceFile),
    archiveMode,
    label: cleanLabel,
    slug: slug || null,
    sizeBytes: copiedStat.size,
    referenceVersion: referenceVersion ?? null,
    referenceName: referenceName ?? null,
    metrics: extractMetrics(analysis),
  };

  const nextHistory = {
    schema: history.schema ?? 1,
    song: song ?? history.song ?? null,
    versions: [...history.versions, entry],
  };

  let historyFile;
  try {
    historyFile = writeHistory(mixdownDir, nextHistory);
  } catch (err) {
    safeUnlinkSync(destPath, { ignoreNotFound: true, ignoreErrors: true });
    throw err;
  }

  let sourceRemoved = false;
  if (archiveMode === 'move') {
    const current=statSync(sourceFile);
    if (original.size!==current.size || original.mtimeMs!==current.mtimeMs || original.ino!==current.ino)
      throw new Error('Archive saved, source changed. Kept both files. Check version history.');
    safeUnlinkSync(sourceFile, { ignoreNotFound: false });
    sourceRemoved = true;
  }

  return {
    entry,
    historyFile,
    sourceRemoved,
    versionsCount: nextHistory.versions.length,
  };
}

/**
 * Resolve path for a stored version entry cleanly.
 */
export function resolveVersionFilePath(mixdownDir, entry) {
  if (!entry) return null;
  if (entry.path && existsSync(entry.path)) return entry.path;
  if (entry.fileName) {
    const candidate = join(versionsDirFor(mixdownDir), entry.fileName);
    if (existsSync(candidate)) return candidate;
  }
  return entry.path ?? (entry.fileName ? join(versionsDirFor(mixdownDir), entry.fileName) : null);
}

/**
 * List saved mixdown versions or loudness-compare two saved versions for the open song.
 */
export async function mixdownVersions(call, options = {}, deps = {}) {
  const {
    action = 'list',
    from,
    to,
    sections,
    segment,
    dir,
  } = options;
  const { doAnalyze = analyze } = deps;

  if (action !== 'list' && action !== 'compare') {
    throw new Error(`Invalid action: ${action}. Expected "list" or "compare".`);
  }

  let mixdownDir = dir ?? null;
  let songTitle = null;
  if (!mixdownDir) {
    const song = await call('song');
    songTitle = song?.title ?? null;
    const sf = songFilePath(song);
    mixdownDir = song?.mixdownFolder || (sf ? join(dirname(sf), 'Mixdown') : (song?.folder ? join(song.folder, 'Mixdown') : null));
  }
  if (!mixdownDir) {
    throw new Error('Could not resolve Mixdown directory for the active song');
  }

  const historyPath = historyPathFor(mixdownDir);
  const history = loadHistory(mixdownDir, { song: songTitle });
  const songName = history.song ?? songTitle ?? null;

  if (action === 'list') {
    const versions = history.versions.map((entry) => {
      const resolvedPath = resolveVersionFilePath(mixdownDir, entry);
      return {
        ...entry,
        path: resolvedPath,
        exists: Boolean(resolvedPath && existsSync(resolvedPath)),
      };
    });
    return {
      action: 'list',
      song: songName,
      mixdownDir,
      versionsDir: versionsDirFor(mixdownDir),
      historyFile: existsSync(historyPath) ? historyPath : null,
      count: versions.length,
      versions,
    };
  }

  if (!from || !to) {
    throw new Error('action="compare" requires both "from" and "to" version identifiers (e.g. from="v1", to="v2")');
  }

  const fromEntry = resolveVersionEntry(history, from);
  if (!fromEntry) {
    throw new Error(`Version "${from}" was not found in ${historyPath}`);
  }
  const toEntry = resolveVersionEntry(history, to);
  if (!toEntry) {
    throw new Error(`Version "${to}" was not found in ${historyPath}`);
  }

  const fromPath = resolveVersionFilePath(mixdownDir, fromEntry);
  if (!fromPath || !existsSync(fromPath)) {
    throw new Error(`WAV file for ${fromEntry.version} is missing: ${fromPath}`);
  }
  const toPath = resolveVersionFilePath(mixdownDir, toEntry);
  if (!toPath || !existsSync(toPath)) {
    throw new Error(`WAV file for ${toEntry.version} is missing: ${toPath}`);
  }

  const analysis = await doAnalyze({
    file: toPath,
    reference: fromPath,
    sections,
    segment,
    plot: false,
  });

  return {
    action: 'compare',
    song: songName,
    mixdownDir,
    from: {
      version: fromEntry.version,
      label: fromEntry.label ?? null,
      createdAt: fromEntry.createdAt ?? null,
      fileName: fromEntry.fileName,
      path: fromPath,
    },
    to: {
      version: toEntry.version,
      label: toEntry.label ?? null,
      createdAt: toEntry.createdAt ?? null,
      fileName: toEntry.fileName,
      path: toPath,
    },
    analysis,
  };
}
