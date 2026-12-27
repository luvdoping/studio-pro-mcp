// Only the routing exposed by the host is observable. A path is a review
// candidate, never proof that two copies are audible.
export function auditMixer(channels, sends, racks, { includeNames = false } = {}) {
  const groups = new Map(), findings = [], paths = new Map();
  const id = c => includeNames ? {index: c.index, label: c.label} : {index: c.index};
  const flag = (code, c, data = {}) => findings.push({code, channel: id(c), ...data});
  for (const c of channels) {
    if (!groups.has(c.label)) groups.set(c.label, []);
    groups.get(c.label).push(c);
    paths.set(c, new Set());
  }
  const unique = label => groups.get(label)?.length === 1 ? groups.get(label)[0] : null;
  let activeSends = 0, mutedSends = 0, ambiguous = 0, unresolved = 0;
  for (const [label, rows] of groups) {
    if (rows.length > 1) {
      ambiguous++;
      flag('duplicate_label', rows[0], {otherIndexes: rows.slice(1).map(c => c.index)});
    }
    for (const c of rows) {
      if (c.solo) flag('solo', c);
      if (c.recordArmed) flag('armed', c);
      if (['write','touch','latch'].includes(c.automation)) flag('automation_can_write', c, {mode:c.automation});
      const dst = unique(c.output);
      if (dst && unique(label)) paths.get(c).add(dst);
    }
  }
  for (const row of sends) {
    const source = unique(row.channel);
    const seen = new Map();
    for (const s of row.sends) {
      if (s.muted) { mutedSends++; continue; }
      if (!Number.isFinite(s.level) || s.level <= 0) continue;
      activeSends++;
      const dst = unique(s.to);
      if (!source || !dst) { unresolved++; continue; }
      const detail = {sendIndex:s.index, target:id(dst)};
      if (source.output === s.to) flag('output_plus_send',source,detail);
      if (seen.has(dst)) flag('duplicate_send',source,{...detail,otherSendIndex:seen.get(dst)});
      seen.set(dst,s.index);
      paths.get(source).add(dst);
    }
  }
  for (const rack of racks) {
    const c = unique(rack.channel);
    if (!c || rack.bypassAll) continue;
    const active = rack.inserts.filter(fx => !fx.bypassed);
    if (active.length >= 10) flag('long_chain', c, {active:active.length});
  }
  const seen = new Set(), stack = [];
  function visit(c) {
    if (seen.has(c)) return;
    seen.add(c);
    stack.push(c);
    for (const next of paths.get(c)) {
      const start = stack.indexOf(next);
      if (start >= 0) flag('possible_cycle', c, {path:stack.slice(start).concat(next).map(id)});
      else visit(next);
    }
    stack.pop();
  }
  for (const c of channels) visit(c);
  return {counts:{channels:channels.length,activeSends,mutedSends,ambiguousLabels:ambiguous,unresolvedSends:unresolved,
    solos:channels.filter(c => c.solo).length}, findings,
    limits:'Routing metadata only. Unresolved names are skipped. A parallel path may be intentional. The surface exposes at most 256 channels, 8 sends and 16 inserts per strip.'};
}

export async function liveAudit(call, options) {
  const first = await call('song');
  if (!first?.title) throw new Error('Open a song first.');
  const channels = await call('channels');
  const sends = await call('sends', {});
  const racks = await call('inserts', {});
  const last = await call('song');
  if (first.fileUrl !== last.fileUrl || first.title !== last.title) throw new Error('Song changed during audit. Discarding results.');
  return auditMixer(channels, sends, racks, options);
}

export const demo = () => auditMixer([
  {index:0,label:'Lead',output:'Group'},
  {index:1,label:'Group',output:'Main'},
  {index:2,label:'Room',output:'Group',solo:1},
  {index:3,label:'Main'},
],[
  {channel:'Lead', sends:[{index:0,to:'Group',level:.45,muted:false},{index:1,to:'Room',level:.26,muted:true}]},
  {channel:'Group',sends:[{index:0,to:'Room',level:.15,muted:false}]},
],[],{includeNames:true});
