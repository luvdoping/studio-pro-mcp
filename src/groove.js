// Deterministic live microgroove engine for MIDI note writing (Node.js side only).
// Converts human timing feel in milliseconds into quarter-note beats using the
// song's actual BPM, while protecting downbeats, clip bounds and same-pitch gaps.

export const GROOVE_PRESETS = Object.freeze({
  serum_pluck: Object.freeze({
    swingMs: 14,
    swingGrid: '16th',
    laybackMs: 6,
    strumMs: 10,
    strumDir: 'up',
    timingJitterMs: 3.5,
    velocityJitter: 7,
    weakBeatVelScale: 0.86,
    lengthJitterPct: 6,
    laybackMode: 'accent',
  }),
  laid_back_chords: Object.freeze({
    swingMs: 12,
    swingGrid: '8th',
    laybackMs: 16,
    strumMs: 16,
    strumDir: 'alternate',
    timingJitterMs: 5,
    velocityJitter: 8,
    weakBeatVelScale: 0.88,
    lengthJitterPct: 5,
    laybackMode: 'accent',
  }),
  melody_human: Object.freeze({
    swingMs: 16,
    swingGrid: '16th',
    laybackMs: 10,
    strumMs: 8,
    strumDir: 'up',
    timingJitterMs: 5.5,
    velocityJitter: 10,
    weakBeatVelScale: 0.84,
    lengthJitterPct: 8,
    laybackMode: 'accent',
  }),
  tight_bass: Object.freeze({
    swingMs: 4,
    swingGrid: '16th',
    laybackMs: 0,
    strumMs: 0,
    strumDir: 'up',
    timingJitterMs: 2,
    velocityJitter: 5,
    weakBeatVelScale: 0.92,
    lengthJitterPct: 4,
    laybackMode: 'backbeat',
  }),
  live_drums: Object.freeze({
    swingMs: 20,
    swingGrid: '16th',
    laybackMs: 15,
    strumMs: 0,
    strumDir: 'up',
    timingJitterMs: 4.5,
    velocityJitter: 9,
    weakBeatVelScale: 0.82,
    lengthJitterPct: 5,
    laybackMode: 'backbeat',
  }),
  off: Object.freeze({ off: true }),
});

export const GROOVE_PRESET_NAMES = Object.freeze(Object.keys(GROOVE_PRESETS));

const SWING_GRIDS = new Set(['8th', '16th']);
const STRUM_DIRS = new Set(['up', 'down', 'alternate']);
const CHORD_EPS_BEATS = 0.005;
const GRID_EPS = 0.08;
const ANCHOR_EPS = 0.03;

const round2 = (n) => Math.round(n * 100) / 100;
const round6 = (n) => Math.round(n * 1e6) / 1e6;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function assertBpm(bpm) {
  if (!Number.isFinite(bpm) || bpm <= 0) throw new Error(`Invalid BPM for groove: ${bpm}`);
}

function assertRange(name, value, lo, hi) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < lo || value > hi) {
    throw new Error(`groove.${name} must be a number in [${lo}, ${hi}]`);
  }
}

export function msToBeats(ms, bpm) {
  assertBpm(bpm);
  return (ms * bpm) / 60000;
}

export function beatsToMs(beats, bpm) {
  assertBpm(bpm);
  return (beats * 60000) / bpm;
}

// FNV-1a 32-bit hash for deterministic string seeds.
function hashString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function deriveSeed(cfg, notes) {
  if (typeof cfg.seed === 'number' && Number.isFinite(cfg.seed)) return Math.trunc(cfg.seed) >>> 0;
  if (typeof cfg.seed === 'string' && cfg.seed.length > 0) return hashString(cfg.seed);
  const sig = `${cfg.preset}:${notes.length}:` + notes.slice(0, 16).map((n) => `${n.pitch}@${n.beat}`).join(',');
  return hashString(sig);
}

export function resolveGrooveConfig(groove) {
  if (groove === undefined || groove === null) return { preset: 'off', off: true };
  if (typeof groove !== 'object' || Array.isArray(groove)) throw new Error('groove must be an object');

  const presetName = groove.preset ?? 'custom';
  if (presetName === 'off') return { preset: 'off', off: true };

  let base;
  if (presetName === 'custom') {
    base = {
      swingMs: 0,
      swingGrid: '16th',
      laybackMs: 0,
      strumMs: 0,
      strumDir: 'up',
      timingJitterMs: 0,
      velocityJitter: 0,
      weakBeatVelScale: 1,
      lengthJitterPct: 0,
      laybackMode: 'accent',
    };
  } else {
    const found = GROOVE_PRESETS[presetName];
    if (!found) throw new Error(`Unknown groove preset: ${presetName}`);
    base = { ...found };
  }

  const cfg = { preset: presetName, off: false, ...base };
  const overrideKeys = [
    'swingMs',
    'swingGrid',
    'laybackMs',
    'strumMs',
    'strumDir',
    'timingJitterMs',
    'velocityJitter',
    'weakBeatVelScale',
    'lengthJitterPct',
    'seed',
  ];
  for (const key of overrideKeys) {
    if (groove[key] !== undefined) cfg[key] = groove[key];
  }

  assertRange('swingMs', cfg.swingMs, -60, 60);
  assertRange('laybackMs', cfg.laybackMs, -40, 60);
  assertRange('strumMs', cfg.strumMs, 0, 60);
  assertRange('timingJitterMs', cfg.timingJitterMs, 0, 30);
  assertRange('velocityJitter', cfg.velocityJitter, 0, 40);
  assertRange('weakBeatVelScale', cfg.weakBeatVelScale, 0.3, 1.2);
  assertRange('lengthJitterPct', cfg.lengthJitterPct, 0, 40);
  if (!SWING_GRIDS.has(cfg.swingGrid)) throw new Error(`groove.swingGrid must be "8th" or "16th"`);
  if (!STRUM_DIRS.has(cfg.strumDir)) throw new Error(`groove.strumDir must be "up", "down", or "alternate"`);
  if (cfg.seed !== undefined) {
    const okNum = typeof cfg.seed === 'number' && Number.isInteger(cfg.seed);
    const okStr = typeof cfg.seed === 'string' && cfg.seed.length > 0;
    if (!okNum && !okStr) throw new Error('groove.seed must be an integer or non-empty string');
  }

  return cfg;
}

function posToBeats(val, bpm, beatsPerBar = 4) {
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
    return (val * bpm) / 60;
  }
  if (typeof val === 'string' && /^\d+(\.\d+){0,3}$/.test(val.trim())) {
    const parts = val.trim().split('.').map(Number);
    const bar = Math.max(1, parts[0] ?? 1);
    const beat = Math.max(1, parts[1] ?? 1);
    const sixteenth = Math.max(1, parts[2] ?? 1);
    const tick = Math.max(0, parts[3] ?? 0);
    return (bar - 1) * beatsPerBar + (beat - 1) + (sixteenth - 1) * 0.25 + tick / 240;
  }
  return null;
}

export function inferCreatePartBounds(createPart, bpm, beatsPerBar = 4) {
  if (!createPart || typeof createPart !== 'object') return null;
  assertBpm(bpm);
  const startBeat = posToBeats(createPart.start, bpm, beatsPerBar);
  if (startBeat === null) return null;

  let endBeat = null;
  if (createPart.end !== undefined) {
    endBeat = posToBeats(createPart.end, bpm, beatsPerBar);
  } else if (createPart.lengthBars !== undefined && Number.isFinite(createPart.lengthBars)) {
    endBeat = startBeat + createPart.lengthBars * beatsPerBar;
  } else if (createPart.lengthBeats !== undefined && Number.isFinite(createPart.lengthBeats)) {
    endBeat = startBeat + createPart.lengthBeats;
  }
  if (endBeat === null || endBeat <= startBeat) return null;
  return { startBeat: round6(startBeat), endBeat: round6(endBeat) };
}

function isOddSubdivision(beat, step) {
  const pos = beat / step;
  const idx = Math.round(pos);
  return Math.abs(pos - idx) < GRID_EPS && Math.abs(idx) % 2 === 1;
}

export function applyGrooveToNotes(notes, groove, { bpm = 120, beatsPerBar = 4, bounds = null } = {}) {
  assertBpm(bpm);
  const cfg = resolveGrooveConfig(groove);
  const list = Array.isArray(notes) ? notes : [];

  if (cfg.off || list.length === 0) {
    return {
      notes: list.map((n) => ({ ...n })),
      summary: { preset: cfg.preset, applied: false },
    };
  }

  const seed = deriveSeed(cfg, list);
  const rand = mulberry32(seed);

  // Build indexed working records without mutating caller input.
  const items = list.map((note, idx) => ({
    idx,
    origBeat: note.beat,
    origLen: note.length,
    pitch: note.pitch,
    baseVel: typeof note.velocity === 'number' ? note.velocity : 100,
    minLen: Math.min(note.length, 0.03125),
    inChord: false,
    strumOffsetMs: 0,
    isBarDownbeat: false,
    newBeat: note.beat,
    newLen: note.length,
    newVel: typeof note.velocity === 'number' ? clamp(Math.round(note.velocity), 1, 127) : 100,
    shiftMs: 0,
  }));

  // Group simultaneous notes (within CHORD_EPS_BEATS) into chords chronologically.
  const byTime = [...items].sort((a, b) => a.origBeat - b.origBeat || a.pitch - b.pitch);
  const chords = [];
  for (const item of byTime) {
    const prev = chords[chords.length - 1];
    if (prev && Math.abs(item.origBeat - prev[0].origBeat) <= CHORD_EPS_BEATS) {
      prev.push(item);
    } else {
      chords.push([item]);
    }
  }

  let chordsStrummed = 0;
  let chordIndex = 0;
  for (const group of chords) {
    if (group.length < 2) continue;
    for (const item of group) item.inChord = true;
    if (cfg.strumMs > 0) {
      const dir = cfg.strumDir === 'alternate'
        ? (chordIndex % 2 === 0 ? 'up' : 'down')
        : cfg.strumDir;
      const ordered = [...group].sort((a, b) => (dir === 'up' ? a.pitch - b.pitch : b.pitch - a.pitch));
      const denom = ordered.length - 1;
      for (let i = 0; i < ordered.length; i++) {
        ordered[i].strumOffsetMs = (i / denom) * cfg.strumMs;
      }
      chordsStrummed++;
    }
    chordIndex++;
  }

  const barOrigin = bounds?.startBeat ?? 0;
  const minOrigBeat = Math.min(...items.map((x) => x.origBeat));
  const minStartBeat = bounds?.startBeat !== undefined && bounds?.startBeat !== null
    ? Math.max(0, bounds.startBeat)
    : Math.max(0, Math.floor(minOrigBeat / beatsPerBar) * beatsPerBar);
  const hasEndBound = bounds?.endBeat !== undefined && bounds?.endBeat !== null && bounds.endBeat > minStartBeat;
  const endBeat = hasEndBound ? bounds.endBeat : null;

  const swingStep = cfg.swingGrid === '8th' ? 0.5 : 0.25;
  let clippedToBounds = 0;

  for (const item of items) {
    const beatInBar = (((item.origBeat - barOrigin) % beatsPerBar) + beatsPerBar) % beatsPerBar;
    const isBarDownbeat = Math.abs(beatInBar) < ANCHOR_EPS || Math.abs(beatInBar - beatsPerBar) < ANCHOR_EPS;
    const isQuarterAnchor = Math.abs(item.origBeat - Math.round(item.origBeat)) < ANCHOR_EPS;
    const isBackbeat = Math.abs(beatInBar - 1) < ANCHOR_EPS || Math.abs(beatInBar - 3) < ANCHOR_EPS;
    item.isBarDownbeat = isBarDownbeat;

    const isWeakSwing = isOddSubdivision(item.origBeat, swingStep);
    const isWeakForVel = isWeakSwing || (cfg.swingGrid === '8th' && isOddSubdivision(item.origBeat, 0.25));

    const swingShiftMs = isWeakSwing ? cfg.swingMs : 0;

    let laybackShiftMs = 0;
    if (cfg.laybackMs !== 0) {
      if (cfg.laybackMode === 'backbeat') {
        if (isBackbeat || (!isBarDownbeat && item.baseVel >= 105)) {
          laybackShiftMs = cfg.laybackMs;
        }
      } else {
        if (isBackbeat || (isQuarterAnchor && !isBarDownbeat && (item.baseVel >= 96 || item.inChord))) {
          laybackShiftMs = cfg.laybackMs;
        } else if (isBarDownbeat && item.inChord && cfg.laybackMs > 0) {
          laybackShiftMs = 0.5 * cfg.laybackMs;
        }
      }
    }

    let jitterMs = cfg.timingJitterMs > 0 ? (rand() * 2 - 1) * cfg.timingJitterMs : 0;
    if (isBarDownbeat && jitterMs < 0) jitterMs = 0;

    const rawShiftMs = swingShiftMs + laybackShiftMs + item.strumOffsetMs + jitterMs;
    let newBeat = item.origBeat + msToBeats(rawShiftMs, bpm);

    // Protect bar downbeats from drifting negative and keep notes inside clip bounds.
    if (isBarDownbeat && newBeat < item.origBeat) {
      newBeat = item.origBeat;
      clippedToBounds++;
    }
    if (newBeat < minStartBeat) {
      newBeat = minStartBeat;
      clippedToBounds++;
    }
    if (hasEndBound) {
      const maxStart = Math.max(minStartBeat, endBeat - item.minLen);
      if (newBeat > maxStart) {
        newBeat = maxStart;
        clippedToBounds++;
      }
    }

    const velScaled = isWeakForVel ? item.baseVel * cfg.weakBeatVelScale : item.baseVel;
    const velJitter = cfg.velocityJitter > 0 ? (rand() * 2 - 1) * cfg.velocityJitter : 0;
    const newVel = clamp(Math.round(velScaled + velJitter), 1, 127);

    // Slightly trim strummed notes so chord tails release cleanly together.
    const strumBeats = msToBeats(item.strumOffsetMs, bpm);
    let baseLen = item.origLen;
    if (strumBeats > 0 && baseLen > strumBeats + item.minLen) {
      baseLen -= strumBeats;
    }
    const lenFactor = cfg.lengthJitterPct > 0
      ? 1 + ((rand() * 2 - 1) * cfg.lengthJitterPct) / 100
      : 1;
    let newLen = Math.max(item.minLen, baseLen * lenFactor);

    if (hasEndBound && newBeat + newLen > endBeat) {
      newLen = Math.max(item.minLen, endBeat - newBeat);
      clippedToBounds++;
    }

    item.newBeat = newBeat;
    item.newLen = newLen;
    item.newVel = newVel;
  }

  // Prevent consecutive same-pitch notes from overlapping/cutting each other off.
  const byPitch = new Map();
  for (const item of items) {
    let arr = byPitch.get(item.pitch);
    if (!arr) {
      arr = [];
      byPitch.set(item.pitch, arr);
    }
    arr.push(item);
  }
  for (const arr of byPitch.values()) {
    arr.sort((a, b) => a.origBeat - b.origBeat || a.newBeat - b.newBeat);
    for (let i = 0; i < arr.length - 1; i++) {
      const a = arr[i];
      const b = arr[i + 1];
      const origEnd = a.origBeat + a.origLen;
      if (origEnd <= b.origBeat + 1e-6) {
        const origGap = b.origBeat - origEnd;
        const keepGap = Math.min(0.015625, Math.max(0.002, origGap));
        const maxEnd = b.newBeat - keepGap;
        if (a.newBeat + a.newLen > maxEnd) {
          a.newLen = Math.max(a.minLen, maxEnd - a.newBeat);
          clippedToBounds++;
        }
      }
    }
  }

  let minShift = Infinity;
  let maxShift = -Infinity;
  let minVel = Infinity;
  let maxVel = -Infinity;

  const outNotes = items.map((item) => {
    const beat = round6(item.newBeat);
    const length = round6(item.newLen);
    const shiftMs = beatsToMs(beat - item.origBeat, bpm);
    minShift = Math.min(minShift, shiftMs);
    maxShift = Math.max(maxShift, shiftMs);
    minVel = Math.min(minVel, item.newVel);
    maxVel = Math.max(maxVel, item.newVel);
    return {
      ...list[item.idx],
      beat,
      length,
      velocity: item.newVel,
    };
  });

  const params = {
    swingMs: cfg.swingMs,
    swingGrid: cfg.swingGrid,
    laybackMs: cfg.laybackMs,
    strumMs: cfg.strumMs,
    strumDir: cfg.strumDir,
    timingJitterMs: cfg.timingJitterMs,
    velocityJitter: cfg.velocityJitter,
    weakBeatVelScale: cfg.weakBeatVelScale,
    lengthJitterPct: cfg.lengthJitterPct,
  };

  return {
    notes: outNotes,
    summary: {
      preset: cfg.preset,
      applied: true,
      bpm: round2(bpm),
      seed,
      notesProcessed: outNotes.length,
      chordsStrummed,
      timingShiftMs: { min: round2(minShift), max: round2(maxShift) },
      velocityRange: { min: minVel, max: maxVel },
      clippedToBounds,
      params,
    },
  };
}

export function applyGrooveToOps(ops, groove, { bpm = 120, beatsPerBar = 4, bounds = null } = {}) {
  const cfg = resolveGrooveConfig(groove);
  if (cfg.off) {
    return {
      ops: ops.map((o) => ({ ...o })),
      grooveApplied: { preset: cfg.preset, applied: false },
    };
  }

  let addIndex = 0;
  let notesProcessed = 0;
  let chordsStrummed = 0;
  let clippedToBounds = 0;
  let minShift = Infinity;
  let maxShift = -Infinity;
  let minVel = Infinity;
  let maxVel = -Infinity;
  let firstSeed = null;
  let params = null;

  const transformedOps = ops.map((o) => {
    if (o.op !== 'add' || !Array.isArray(o.notes) || o.notes.length === 0) return o;
    const opGroove = addIndex === 0
      ? groove
      : {
          ...groove,
          seed: cfg.seed === undefined
            ? `${cfg.preset}:op${addIndex}:${o.notes.length}`
            : typeof cfg.seed === 'number'
              ? cfg.seed + addIndex
              : `${cfg.seed}:${addIndex}`,
        };
    addIndex++;
    const { notes, summary } = applyGrooveToNotes(o.notes, opGroove, { bpm, beatsPerBar, bounds });
    if (summary.applied) {
      if (firstSeed === null) firstSeed = summary.seed;
      if (params === null) params = summary.params;
      notesProcessed += summary.notesProcessed;
      chordsStrummed += summary.chordsStrummed;
      clippedToBounds += summary.clippedToBounds;
      minShift = Math.min(minShift, summary.timingShiftMs.min);
      maxShift = Math.max(maxShift, summary.timingShiftMs.max);
      minVel = Math.min(minVel, summary.velocityRange.min);
      maxVel = Math.max(maxVel, summary.velocityRange.max);
    }
    return { ...o, notes };
  });

  if (notesProcessed === 0) {
    return {
      ops: transformedOps,
      grooveApplied: { preset: cfg.preset, applied: false, bpm: round2(bpm), notesProcessed: 0 },
    };
  }

  return {
    ops: transformedOps,
    grooveApplied: {
      preset: cfg.preset,
      applied: true,
      bpm: round2(bpm),
      seed: firstSeed,
      notesProcessed,
      chordsStrummed,
      timingShiftMs: { min: round2(minShift), max: round2(maxShift) },
      velocityRange: { min: minVel, max: maxVel },
      clippedToBounds,
      params,
    },
  };
}
