// Writing volume or pan automation the way a person does: the channel goes into
// Write mode, the song plays through the range while the fader follows the
// curve, and the channel goes back to Read.
//
// Seen on Studio One 5.5.2: scripts cannot add envelope points directly (the
// envelope functions exist but no envelope region is reachable), while this was
// checked end to end: saved and read back, the Volume envelope held the ramp.
// It plays the song (audibly) for the length of the range, and Write mode
// replaces whatever automation that parameter had between the two positions.
import { manyToSeconds } from './time.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const parseDb = (text) => {
  if (typeof text !== 'string') return null;
  if (/-\s*(oo|∞|inf)/i.test(text)) return -Infinity;
  // Studio One 5.5.2 shows "-10.5", "0dB", "-oo": the unit only sometimes.
  const m = /^\s*([+-]?\d+(?:\.\d+)?)\s*(?:dB)?\s*$/i.exec(text);
  return m ? Number(m[1]) : null;
};

// Normalised fader value for a dB value, by linear interpolation in the table.
export function dbToFader(table, db) {
  if (db <= table[0][1]) return table[0][0];
  for (let i = 1; i < table.length; i++) {
    const [v1, d1] = table[i];
    const [v0, d0] = table[i - 1];
    if (db <= d1) return d0 === -Infinity ? v1 : v0 + ((db - d0) / (d1 - d0)) * (v1 - v0);
  }
  return table[table.length - 1][0];
}

// The value at `t` on a curve of [{ t, v }] sorted by t, held flat past the ends.
export function curveAt(curve, t) {
  if (t <= curve[0].t) return curve[0].v;
  for (let i = 1; i < curve.length; i++) {
    if (t <= curve[i].t) {
      const a = curve[i - 1], b = curve[i];
      return b.t === a.t ? b.v : a.v + ((t - a.t) / (b.t - a.t)) * (b.v - a.v);
    }
  }
  return curve[curve.length - 1].v;
}

// points: [{ at, db | value | pan }]: db for volume; value as live_set_channel
// takes it (volume: a linear gain on Studio Pro 8, 1 = 0 dB, up to the fader's
// top; pan: 0..1); pan -1 (left) .. 1 (right).
export async function writeAutomation(call, { channel, parameter = 'volume', points }) {
  if (!['volume', 'pan'].includes(parameter)) throw new Error('parameter must be volume or pan');
  if (!Array.isArray(points) || points.length < 2) throw new Error('points: two or more { at, db | value | pan }');
  const song = await call('song');
  if (song.transport.playing || song.transport.recording) throw new Error('stop playback first');
  const matches = (await call('channels')).filter(c => c.label === channel);
  if (matches.length > 1) throw new Error('Ambiguous channel name.');
  const ch = matches[0];
  if (!ch) throw new Error(`no channel named ${channel}`);

  if (!['off','read'].includes(ch.automation)) throw new Error('Use read or off automation first.');
  // Studio Pro 8 uses linear gain. Never probe a channel by sweeping its fader.
  const max = parameter === 'volume' ? Math.sqrt(10) : 1;
  const curve = [];
  for (const [i, p] of points.entries()) {
    let v;
    if (parameter === 'pan') {
      if (typeof p.pan === 'number') v = (p.pan + 1) / 2;
      else if (typeof p.value === 'number') v = p.value;
    } else if (typeof p.db === 'number') {
      v = Number.isFinite(p.db) ? 10 ** (p.db/20) : NaN;
    } else if (typeof p.value === 'number') v = p.value;
    const range = max > 1 ? `0..${Math.round(max * 1000) / 1000}` : '0..1';
    if (!Number.isFinite(v) || v < 0 || v > max) throw new Error(`point ${i + 1} needs ${parameter === 'pan' ? 'pan (-1..1) or value (0..1)' : `db, or value (${range})`}`);
    curve.push({v});
  }
  const seconds = await manyToSeconds(call, points.map(p=>p.at));
  if (seconds.some(t=>!Number.isFinite(t) || t<0)) throw new Error('Invalid automation time.');
  curve.forEach((p,i)=>{ p.t=seconds[i]; });
  curve.sort((a, b) => a.t - b.t);
  const from = curve[0].t, to = curve[curve.length - 1].t;
  if (to - from <= 0) throw new Error('the points must span some time');
  if (to - from > 600) throw new Error('at most 600 seconds at a time (it plays in real time)');

  const t0 = song.transport;
  const errors = [];
  const writes = [];
  try {
    await call('setChannel', { channel, field: parameter, value: curve[0].v });
    await call('setTransport', { positionSeconds: from, loop: false, precount: false, preroll: false });
    await call('setAutomation', { channel, mode: 'write' });
    await call('transport', { action: 'play' });
    const deadline = Date.now() + (to - from + 10) * 1000;
    for (;;) {
      const pos = (await call('song')).transport.position.seconds;
      if (!Number.isFinite(pos) || Date.now()>deadline) throw new Error('Automation interrupted. Inspect the recorded range.');
      if (pos >= to) break;
      const v = curveAt(curve, pos);
      await call('setChannel', { channel, field: parameter, value: v });
      writes.push([Math.round(pos * 1000) / 1000, Math.round(v * 10000) / 10000]);
      await sleep(20);
    }
  } catch (e) { errors.push(e.message); } finally {
    await call('transport', { action: 'stop' }).catch(e=>errors.push(e.message));
    await call('setAutomation', { channel, mode: 'read' }).catch(e=>errors.push(e.message));
    await call('setTransport', { positionSeconds: t0.position.seconds, loop: t0.loop, precount: t0.precount, preroll: t0.preroll }).catch(e=>errors.push(e.message));
  }
  if (errors.length) throw new Error('Check transport and Write mode immediately. '+errors.join(' / '));
  return {
    channel,
    parameter,
    from,
    to,
    values: writes.length,
    first: writes[0] ?? null,
    last: writes[writes.length - 1] ?? null,
    mode: 'read',
    note: 'Written by playing the range in Write mode; the channel is left in Read so it plays back. Studio One thins the points. live_undo should remove the pass; check by listening or with song_read after saving.',
  };
}
