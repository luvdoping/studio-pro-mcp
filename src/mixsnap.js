// Mix snapshots: every channel's volume, pan, mute, solo and monitor, and each
// send's level and mute, saved under a name per song and set back later.
// Only the bridge's existing channel and send ops are used.
//
// Left out on purpose: record-arm (not part of a mix) and automation mode (setting
// a channel back to touch/latch/write would start recording automation on play).
// Restore sets only what differs, and a send only when it still goes to the same
// place. Channels that are gone, or share a name, are reported rather than guessed.
import { readFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from './paths.js';

const FIELDS = ['volume', 'pan', 'mute', 'solo', 'monitor'];
import {safe, atomicSave} from './snapshot-path.js';
const same = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-6 : a === b);

async function current(call) {
  const [channels, sends] = await Promise.all([call('channels'), call('sends', {})]);
  const count = new Map();
  for (const c of channels) count.set(c.label, (count.get(c.label) || 0) + 1);
  const byLabel = new Map();
  for (const c of channels) {
    if (count.get(c.label) > 1) continue; // ambiguous: cannot be addressed by name
    const entry = {};
    for (const f of FIELDS) if (c[f] !== null && c[f] !== undefined) entry[f] = c[f];
    byLabel.set(c.label, entry);
  }
  for (const s of sends) {
    const e = byLabel.get(s.channel);
    if (e && s.sends.length) e.sends = s.sends.map((x) => ({ index: x.index, to: x.to, level: x.level, muted: x.muted }));
  }
  return { byLabel, duplicates: [...count].filter(([, n]) => n > 1).map(([l]) => l) };
}

export async function mixSnapshot(call, { action, name }, { dir = join(dataDir, 'mix-snapshots-v2') } = {}) {
  const { title, fileUrl } = await call('song');
  if (!title || !fileUrl) throw new Error('Open an already saved document to use mix snapshots.');
  const scope = safe(title,fileUrl);
  const songDir = join(dir, scope);
  async function checkSong() {
    const current = await call('song');
    if (current.title!==title || current.fileUrl!==fileUrl) throw new Error('The active document changed. Inspect the mixer.');
    if (action==='restore' && (current.transport?.playing || current.transport?.recording)) throw new Error('Stop playback before restoring.');
  }
  if (action === 'list') {
    if (!existsSync(songDir)) return { song: title, snapshots: [] };
    const snapshots = readdirSync(songDir).filter((f) => f.endsWith('.json')).map((f) => {
      const s = JSON.parse(readFileSync(join(songDir, f), 'utf8'));
      return { name: s.name, savedAt: s.savedAt, channels: Object.keys(s.channels).length };
    });
    return { song: title, snapshots };
  }
  if (!name) throw new Error(`${action} needs name`);
  const file = join(songDir, `${safe(name)}.json`);
  if (action === 'save') {
    const { byLabel, duplicates } = await current(call);
    await checkSong();
    mkdirSync(songDir, { recursive: true });
    atomicSave(file, JSON.stringify({ scope, song: title, name, savedAt: new Date().toISOString(), channels: Object.fromEntries(byLabel) }, null, 1));
    return { saved: name, song: title, channels: byLabel.size, ...(duplicates.length ? { skipped: duplicates.map((l) => `${l} (more than one channel has this name)`) } : {}), file };
  }
  if (action === 'restore' || action === 'diff') {
    if (!existsSync(file)) throw new Error(`no mix snapshot "${name}" for ${title}`);
    const snap = JSON.parse(readFileSync(file, 'utf8'));
    if (snap.scope!==scope || snap.song!==title || snap.name!==name) throw new Error('Snapshot identity mismatch.');
    const { byLabel } = await current(call);
    await checkSong();
    const diff = [];
    async function apply(op,args,before) {
      diff.push({op,before,after:args});
      if (action==='restore') {
        await checkSong();
        await call(op,args);
      }
    }
    const changed = [];
    const skipped = [];
    for (const [label, saved] of Object.entries(snap.channels)) {
      const now = byLabel.get(label);
      if (!now) { skipped.push(`${label} (not in the mixer now, or its name is shared)`); continue; }
      for (const f of FIELDS) {
        if (saved[f] === undefined || now[f] === undefined || same(saved[f], now[f])) continue;
        await apply('setChannel', { channel: label, field: f, value: saved[f] }, now[f]);
        changed.push(`${label} ${f}`);
      }
      for (const s of saved.sends || []) {
        const live = (now.sends || []).find((x) => x.index === s.index);
        if (!live || live.to !== s.to) { skipped.push(`${label} send ${s.index} to ${s.to} (not there now)`); continue; }
        const set = {};
        if (!same(live.level, s.level)) set.level = s.level;
        if (live.muted !== s.muted) set.muted = s.muted;
        if (Object.keys(set).length) {
          await apply('setSend', { channel: label, index: s.index, ...set }, live);
          changed.push(`${label} send ${s.index}`);
        }
      }
    }
    if (action==='diff') return {song:title,name,changed:diff.length,diff,skipped};
    return { restored: name, song: title, changed: changed.length, changes: changed, ...(skipped.length ? { skipped } : {}) };
  }
  throw new Error(`unknown action ${action}`);
}
