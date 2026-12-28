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
  const matches = (await call('channels')).filter((c) => typeof channel === 'string' ? c.label === channel : c.index === channel.index && c.label === channel.label);
  if (matches.length > 1) throw new Error("Ambiguous channel");
  const [ch] = matches;
  if (!ch) throw new Error(`no channel named ${channel}`);

  if (!['off','read'].includes(ch.automation)) throw new Error('Switch automation to off or read first');
  const max = parameter === 'volume' ? Math.pow(10, 10/20) : 1;
  const curve = points.map((p,i) => {
    const keys = ['db','value','pan'].filter(k => p[k] !== undefined);
    const key = keys[0];
    const v = key === 'db' ? 10 ** (p.db/20) : key === 'pan' ? (p.pan+1)/2 : p.value;
    if (keys.length !== 1 || !Number.isFinite(p[key]) ||
        (key === 'db' && parameter !== 'volume') || (key === 'pan' && parameter !== 'pan') ||
        v < 0 || v > max)
      throw new Error('point '+(i+1)+' needs '+(parameter === 'volume' ? 'db or value (0..3.162)' : 'pan or value (0..1)'));
    return {v};
  });
  const times = points.map(p => p.at);
  if (new Set(times).size !== times.length) throw new Error('the points must span some time, without duplicates');
  const seconds = await manyToSeconds(call,times);
  if (seconds.some(t => !Number.isFinite(t) || t < 0) || new Set(seconds).size !== seconds.length)
    throw new Error('invalid or duplicate point times');
  curve.forEach((p,i) => { p.t = seconds[i]; });
  curve.sort((a, b) => a.t - b.t);
  const from = curve[0].t, to = curve[curve.length - 1].t;
  if (to - from <= 0) throw new Error('the points must span some time');
  if (to - from > 600) throw new Error('at most 600 seconds at a time (it plays in real time)');

  const t0 = song.transport;
  const restoreMode = ch.automation && ch.automation !== 'write' ? ch.automation : 'read';
  const writes = [];
  let completed = false;
  try {
    await call('setChannel', { channel, field: parameter, value: curve[0].v });
    await call('setTransport', { positionSeconds: from, loop: false, precount: false, preroll: false });
    await call('setAutomation', { channel, mode: 'write' });
    await call('transport', { action: 'play' });
    const deadline = Date.now() + (to - from + 10) * 1000;
    for (;;) {
      const pos = (await call('song')).transport.position.seconds;
      if (!Number.isFinite(pos)) throw new Error('Invalid transport position');
      if (pos >= to) break;
      if (Date.now() > deadline) throw new Error('Automation timed out');
      const v = curveAt(curve, pos);
      await call('setChannel', { channel, field: parameter, value: v });
      writes.push([Math.round(pos * 1000) / 1000, Math.round(v * 10000) / 10000]);
      await sleep(20);
    }
    completed = true;
  } finally {
    const failures = [];
    const restore = async (op,args) => {
      try { await call(op,args); } catch (e) { failures.push(op+': '+e.message); }
    };
    await restore('transport',{action:'stop'});
    await restore('setAutomation',{channel,mode:restoreMode});
    if (!completed && Number.isFinite(ch[parameter]))
      await restore('setChannel',{channel,field:parameter,value:ch[parameter]});
    await restore('setTransport',{positionSeconds:t0.position.seconds,loop:t0.loop,precount:t0.precount,preroll:t0.preroll});
    if (failures.length) throw new Error('Check DAW state: '+failures.join(', '));
  }
  return {
    channel,
    parameter,
    from,
    to,
    values: writes.length,
    first: writes[0] ?? null,
    last: writes[writes.length - 1] ?? null,
    mode: restoreMode,
    note: 'Written by playing the range in Write mode; verify the returned mode before playback. Studio One thins the points. live_undo should remove the pass; check by listening or with song_read after saving.',
  };
}
