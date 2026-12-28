import {auditMixer} from './mix-audit.js';
import {heartbeat} from './inspector-mailbox.js';

// A resident heartbeat only describes stream activity. No audio or names
// are requested from Inspector, and this tool never starts the service.
export async function sessionCheck(call, status, {readHeartbeat=heartbeat, now=Date.now}={}) {
  const initial=status();
  if (!initial.loaded) return {connected:false,issues:['bridge_not_loaded']};
  const first=await call('song');
  if (!first?.title) return {connected:true,issues:['no_song']};
  const channels=await call('channels');
  const sends=await call('sends',{});
  const racks=await call('inserts',{});
  const hb=readHeartbeat();
  const last=await call('song');
  const bridge=status();
  if (!bridge.loaded || initial.session!==bridge.session || initial.document!==bridge.document ||
      first.title!==last?.title || first.fileUrl!==last.fileUrl)
    throw Error('Document changed during checks. Discarding results.');
  const t=last.transport;
  const stopped=t?.playing===false && t.recording===false;
  const issues=[];
  const age=Number.isFinite(bridge.heartbeat)?now()-bridge.heartbeat:NaN;
  const recent=Number.isFinite(age) && age>=-250 && age<=10000;
  const guarded=bridge.protocol===2 && !!(bridge.session && bridge.document &&
    bridge.checkedMixer && bridge.scopedRequests);
  if (!recent) issues.push('bridge_heartbeat_stale_or_missing');
  if (!guarded) issues.push('guarded_edits_unavailable');
  if (bridge.allowEval) issues.push('eval_enabled_in_host');
  if (!first.fileUrl) issues.push('unsaved_document');
  if (!stopped) issues.push(t?.recording?'recording':t?.playing?'playing':'transport_unknown');
  if (t?.playing!==first.transport?.playing || t?.recording!==first.transport?.recording)
    issues.push('transport_changed');
  const {counts,findings}=auditMixer(channels,sends,racks);
  const indexes=fn=>channels.filter(fn).map(c=>c.index);
  const incoming=new Set(channels.map(c=>c.output).filter(Boolean));
  for (const row of sends) for (const s of row.sends)
    if (!s.muted && s.level>0) incoming.add(s.to);
  const slots=[];
  for (const rack of racks) for (const fx of rack.inserts) {
    if (!/^MCP Audio Inspector(?: \(\d+\))?$/.test(fx.name)) continue;
    const matches=channels.filter(c=>c.label===rack.channel);
    const c=matches.length===1 ? matches[0] : null;
    slots.push({index:c?.index??null,slot:fx.slot,bypassed:!!(rack.bypassAll||fx.bypassed),
      visibleIncomingRoute:c ? incoming.has(c.label) : null});
  }
  const streams=hb?.instances??[];
  if (slots.some(s=>s.visibleIncomingRoute===false)) issues.push('no_visible_incoming_route');
  if (slots.some(s=>s.bypassed)) issues.push('inspector_bypassed');
  const inspector={residentHeartbeat:!!hb,slots,streams:streams.length,
    fresh:streams.filter(s=>s?.fresh===true).length};
  if (slots.length && !hb) issues.push('no_resident_heartbeat');
  if (hb && slots.length!==streams.length) issues.push('inspector_count_mismatch');
  if (inspector.fresh<streams.length) issues.push('stale_stream');
  return {connected:true,bridge:{protocol:bridge.protocol??null,heartbeatRecent:recent,
      guardedMixer:guarded},transport:{stopped,playing:t?.playing??null,recording:t?.recording??null},
    mixer:{...counts,solo:indexes(c=>c.solo),armed:indexes(c=>c.recordArmed),
      monitoring:indexes(c=>c.monitor),writing:indexes(c=>['touch','latch','write'].includes(c.automation)),
      routingWarnings:[...new Set(findings.map(f=>f.code))]},
    inspector,issues,limits:'Indexes only. Slots and global heartbeat streams are not paired. Fresh blocks may be silent. Tracks can play without a visible input route. This report never authorizes an edit.'};
}
