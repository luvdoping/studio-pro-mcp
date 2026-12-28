// Bounce a track's events, without dialogs. Seen on Studio One 5.5.2:
//  - Event/Bounce Selection (with ["Snap", ""], as a saved macro uses it) renders
//    the selected events into one new event in place;
//  - Event/Bounce To New Track renders them onto a new track (named like the
//    source) and mutes the originals;
//  - either is one undo step, and writes a .wav into the song's Bounces folder,
//    which an undo leaves on disk. The undo also re-selects the bounced track.
// Not in the live suite: every run would leave another .wav in the song folder.
// Both modes and their undo were checked by hand on 2026-09-28.
// Song/Export Mixdown, Export Stems and Event/Export Selection open dialogs, so
// they are not offered.

import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// The raw "song" op returns fileUrl (a file:// URL); the live_song tool is what
// adds `file`. Resolve the path here so bounce works off the raw op too.
function songPath(song) {
  if (song.file) return song.file;
  if (!song.fileUrl) return null;
  try { return fileURLToPath(song.fileUrl); } catch { return null; }
}

const COMMANDS = { inPlace: ['Bounce Selection', ['Snap', '']], toNewTrack: ['Bounce To New Track', null] };

// Accept only a single changed render whose size and timestamp have settled.
function inventory(songFile) {
  const files = new Map();
  if (!songFile) return files;
  const dir = join(dirname(songFile),'Bounces');
  if (!existsSync(dir)) return files;
  for (const name of readdirSync(dir)) {
    if (!/\.wav$/i.test(name)) continue;
    const path = join(dir,name);
    try {
      const st = statSync(path);
      if (st.isFile() && st.size > 0) files.set(path,st.size+':'+st.mtimeMs);
    } catch { /* transient render */ }
  }
  return files;
}

async function renderedFile(file,before) {
  if (!file) return null;
  let previous;
  for (let i=0;i<20;i++) {
    const changed = [...inventory(file)].filter(([p,v])=>before.get(p)!==v);
    if (changed.length > 1) return null;
    if (changed.length && previous && previous[0] === changed[0][0] && previous[1] === changed[0][1])
      return changed[0][0];
    previous = changed[0];
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  return null;
}

export async function bounce(call, { track, mode = 'inPlace' }, deps = {}) {
  if (!COMMANDS[mode]) throw new Error(`mode must be one of ${Object.keys(COMMANDS).join(', ')}`);
  const song0 = await call('song');
  if (song0.transport.playing || song0.transport.recording) throw new Error('stop playback first');
  const file = songPath(song0);
  const existing = inventory(file);
  const before = await call('tracks', { events: false });
  const src = before.filter((t) => t.name === track);
  if (src.length !== 1) throw new Error(src.length ? `track name is ambiguous: ${track}` : `no track named ${track}`);
  const sel = await call('selectEvents', { track });
  let r;
  try {
    if (!sel.eventCommandsEnabled) throw new Error(`${track} has no events to bounce`);
    const [name, args] = COMMANDS[mode];
    try {
      r = await call('command', { category:'Event', name, ...(args ? {args} : {}) },
        {timeoutMs:120000, maxMs:30*60000});
    } catch (e) {
      if (e?.code==='BRIDGE_TIMEOUT') e.message += ' The bounce may still land. Inspect the track before undo.';
      throw e;
    }
    if (!r.executed) throw new Error(`Event/${name} did not run`);
    deps.onCommitted?.();
  } finally {
    await call('selectEvents', { none: true }).catch(() => {});
    for (const [i, name] of song0.selectedTracks.entries()) await call('selectTrack', { name, exclusive: i === 0 }).catch(() => {});
  }
  let after, wav;
  try {
    after = await call('tracks', { name: track });
    wav = await renderedFile(file,existing);
  } catch (e) {
    if (e && typeof e==='object') e.bounced = true;
    throw e;
  }
  const note =
    (wav ? 'Pass wav to audio_analyze (it is the rendered track audio, not the full mix). ' : '') +
    'One live_undo reverts the edit (and re-selects this track); the rendered .wav stays in the song\'s Bounces folder.';
  if (mode === 'inPlace') return { track, mode, wav, events: after.find((t) => t.index === src[0].index)?.events ?? [], note };
  // The source name was unique, so the other track with that name is the new one.
  return {
    track, mode, wav,
    original: after.find((t) => t.index === src[0].index)?.events ?? [],
    newTrack: after.find((t) => t.index !== src[0].index && t.name === track) || null,
    note: `The originals are muted. ${note}`,
  };
}
