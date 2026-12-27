// Do not collapse two strips just because their display names match.
export async function collectMeters(call, duration, now = Date.now, pause = ms => new Promise(resolve=>setTimeout(resolve,ms))) {
  const first = await call('meters');
  if (!duration) return first;
  const peaks = new Map(first.map(m => [m.index,{index:m.index,label:m.label,peakDb:null}]));
  function sample(rows) {
    if (peaks.size!==rows.length) throw new Error('Mixer changed. Restart metering.');
    for (const m of rows) {
      const row = peaks.get(m.index);
      if (!row || row.label !== m.label) throw new Error('Mixer changed. Restart metering.');
      for (const v of [m.left,m.right]) if (Number.isFinite(v)) row.peakDb = Math.max(row.peakDb ?? -Infinity,v);
    }
  }
  sample(first);
  const started=now();
  while (now()-started < duration) {
    await pause(Math.min(100,duration-(now()-started)));
    sample(await call('meters'));
  }
  const channels = [...peaks.values()];
  const hot = channels.filter(c=>c.peakDb!==null && c.peakDb>-.1);
  return {durationMs:now()-started, channels, clipped:hot.map(c=>c.label), nearFullScaleIndexes:hot.map(c=>c.index),
    note:'Sampled channel meters, not true peaks. Near full scale is a warning only. Null means no reading.'};
}
