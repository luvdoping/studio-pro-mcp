import {randomUUID,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {bridgeStatus} from './bridge.js';
import {inspect,windowReport,dsp} from './inspector.js';
import {resolveChannel} from './channels.js';
import {rack} from './inserts.js';

const plans=new Map();
const signature=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const isTap=name=>/^MCP Audio Inspector(?: \(\d+\))?$/.test(name);
const error=msg=>{throw Error(msg);};
const samePosition=(x,y)=>Number.isFinite(x) && Math.abs(x-y)<.002;
const gapKey=x=>[x.droppedFrames,x.discontinuities];
const identity=x=>[x.id,x.pid,x.point,...gapKey(x)];

// windowReport deletes the temporary transfer after this callback. Only
// a precisely positioned crop is retained in process memory between passes.
export async function cropWindow(source,session,start,seconds) {
  const {pcm,rate,channels}=await windowReport({id:source.id,mode:'spectrum',seconds},{
    expectedSession:session,
    compute:async({path,rate,ends:[end],sizes:[[frames,channels]]},[now])=>{
      if (signature(identity(now))!==signature(identity(source))) error('Tap changed or audio dropped');
      const i=frames+Math.round(start*rate)-end;
      const n=Math.round(seconds*rate);
      if (!Number.isSafeInteger(end) || i<0 || i+n>frames) error('Requested timeline section missing from Inspector history');
      const raw=readFileSync(path);
      if (raw.length!==frames*channels*4) error('Incomplete Inspector transfer');
      return {channels,pcm:raw.toString('base64',4*i*channels,4*(i+n)*channels)};
    }
  });
  return {pcm,rate,channels};
}

async function compare(off,on,a) {
  if (off.rate!==on.rate || off.channels!==on.channels) error('Audio format changed');
  return dsp({mode:'chain',rate:on.rate,channels:on.channels,start:a.start,seconds:a.seconds,pair:[off.pcm,on.pcm]});
}

function stable(r) {
  return !r.refusal && r.bands.length>0 && r.alignmentConfidence>=.98 && Math.abs(r.deltaLu)<=.35 &&
    Math.abs(r.crestDeltaDb)<=1 && Math.abs(r.lagFrames)<=8 &&
    r.bands.every(b=>Math.abs(b.matchedDb)<=.75 && !b.rise && !b.fall);
}

export function evidence(rows,controls) {
  const usable=controls.length===2 && controls.every(stable);
  const changes=[];
  if (usable) for (const {slot,name,result} of rows) {
    if (result.refusal) continue;
    for (const b of result.bands) for (const direction of ['rise','fall']) {
      if (!b[direction]) continue;
      const reference=controls.map(c=>c.bands.find(x=>x.hz[0]===b.hz[0]));
      if (reference.some(x=>!x)) continue;
      changes.push({slot,name,hz:b.hz,matchedDb:b.matchedDb,...b[direction]});
    }
  }
  const top=sign=>changes.filter(c=>sign*c.sustainedDb>0)
    .sort((a,b)=>sign*(b.sustainedDb-a.sustainedDb)).slice(0,6);
  return {repeatable:usable,boosts:top(1),cuts:top(-1),
    interpretation:!usable?'Reference incomplete or unstable. Discard all slot comparisons.':
      'Enabled minus bypassed at the selected tap. Check the indicated times by ear. Results include downstream processing. No finding does not prove a plugin is transparent.'};
}

export async function chainAudit(call,a,{status=bridgeStatus,read=inspect,capture=cropWindow,
  measure=compare,wait=delay,now=Date.now}={}) {
  for (const [id,p] of plans) if (p.until<=now()) plans.delete(id);
  const {preview,planId,confirm,...spec}=a;
  const plan=plans.get(planId);
  if (preview===true) {
    if (planId!==undefined || confirm) error('Separate preview and apply');
  } else if (preview!==false || confirm!==true || !plan || !plans.delete(planId)) {
    error('Preview first and supply confirm=true and an unused planId');
  }
  const {channel,slots,start,seconds,tap,warmup}=spec;
  if (new Set(slots).size!==slots.length || start<warmup) error('Use unique slots and start >= warmup');
  const bridge=status();
  if (!bridge.loaded || bridge.protocol!==2 || !bridge.session || !bridge.document)
    error('Protocol 2 bridge required');
  const song=await call('song');
  if (!song?.fileUrl || !song.title) error('Use an already saved test document');
  const position=song.transport?.position?.seconds;
  const stopped=async()=>{
    const s=await call('song'), b=status(), t=s?.transport;
    if (!b.loaded || b.session!==bridge.session || b.document!==bridge.document ||
        s?.fileUrl!==song.fileUrl || s?.title!==song.title) error('Document or session changed');
    if (t?.recording!==false || t.playing!==false) error('Stop playback and recording first');
    if (t.loop!==false || t.preroll!==false || t.precount!==false || t.autopunch?.any!==false)
      error('Disable loop, pre-roll, pre-count and punch first');
    return t.position?.seconds;
  };
  if (!samePosition(await stopped(),position) || position<0) error('Unknown or moving cursor');
  const mixer=async()=>{
    const channels=await call('channels');
    const {hit}=resolveChannel(channels,channel);
    if (hit.mute || hit.monitor || hit.recordArmed || hit.automation!=='off' ||
        channels.some(c=>c.solo || !['off','read'].includes(c.automation)))
      error('Check solo, automation, mute, arm and monitoring');
    return channels;
  };
  const initial=await mixer();
  const original=await rack(call,channel);
  if (original.channel!==channel.label || original.bypassAll!==false) error('Rack missing or bypassed');
  const targets=slots.map(slot=>{
    const hits=original.inserts.filter(i=>i.slot===slot);
    const item=hits[0];
    if (hits.length!==1 || item.bypassed!==false || !item.name || isTap(item.name))
      error('Select active processing slots only. Check live_inserts');
    return {slot,name:item.name};
  });
  const state=await read();
  const matches=state.instances.filter(x=>(!tap.id||tap.id===x.id)&&(!tap.point||tap.point===x.point));
  const source=matches[0];
  if (!state.session || state.windowVersion!==1 || matches.length!==1 || !source.id ||
      source.active!==true || !Number.isSafeInteger(source.pid) || source.pid<=0 ||
      !gapKey(source).every(x=>Number.isSafeInteger(x)&&x>=0))
    error('Choose one active Inspector with a stable ID');
  const key=signature([spec,bridge.session,bridge.document,song.title,song.fileUrl,position,
    initial,original,state.session,identity(source)]);
  if (preview) {
    const id=randomUUID();
    if (plans.size>=16) plans.delete(plans.keys().next().value);
    plans.set(id,{key,until:now()+120000});
    return {preview:true,planId:id,expiresInSeconds:120,channel,targets,tap:source.point,
      start,seconds,warmup,passes:targets.length+3,
      warning:'Audible playback. Bypass can increase levels. Use low monitor volume, keep protections active and choose a downstream tap. No automatic routing or saving. Do not edit during runs.'};
  }
  if (key!==plan.key || plan.until<=now()) error('Stale plan. Preview again');
  const verifyRack=async slot=>{
    const actual=await rack(call,channel);
    const expected={...original,inserts:original.inserts.map(i=>i.slot===slot?{...i,bypassed:true}:i)};
    if (signature(expected)!==signature(actual)) error('Rack changed. Verify bypass manually');
  };
  const write=async(slot,bypassed)=>{
    await stopped();
    await verifyRack(bypassed?undefined:slot);
    await stopped();
    await call('setInsertBypass',{channel,slot,bypassed});
    await verifyRack(bypassed?slot:undefined);
  };
  const restore=async slot=>{
    await stopped();
    const row=await rack(call,channel);
    if (signature(row)!==signature(original)) await write(slot,false);
    await verifyRack();
  };
  const validate=async slot=>{
    if (signature(await mixer())!==signature(initial)) error('Mixer changed during audition');
    await verifyRack(slot);
    const s=await read();
    if (s.session!==state.session || !s.instances.some(x=>x.active && signature(identity(x))===signature(identity(source))))
      error('Inspector changed or reported gaps');
  };
  let mayBePlaying=false;
  const stopOwnPass=async()=>{
    if (!mayBePlaying) return;
    const s=await call('song'), b=status();
    if (b.session!==bridge.session || b.document!==bridge.document ||
        s?.fileUrl!==song.fileUrl || s?.title!==song.title || s.transport?.recording!==false)
      error('Document or recording changed. Check transport manually');
    if (s.transport.playing===true) await call('transport',{action:'stop'});
    await stopped();
    mayBePlaying=false;
  };
  const pass=async slot=>{
    await validate(slot);
    await stopped();
    await call('setTransport',{positionSeconds:start-warmup});
    if (!samePosition(await stopped(),start-warmup)) error('Seek failed');
    try {
      mayBePlaying=true;
      await call('transport',{action:'play'});
      await wait(1000*(warmup+seconds+.25));
      const t=(await call('song')).transport;
      if (t?.playing!==true || t.recording!==false) error('Playback interrupted');
      return await capture(source,state.session,start,seconds);
    } finally {
      await stopOwnPass();
    }
  };
  const rows=[],controls=[];
  let pending,reason,restored=false;
  try {
    const baseline=await pass();
    controls.push(await measure(await pass(),baseline,a));
    if (controls[0].onPeakDbfs>=0 || controls[0].offPeakDbfs>=0) reason='Reference reaches full scale. Check monitoring';
    if (!reason && stable(controls[0])) {
      for (const item of targets) {
        await validate();
        pending=item.slot;
        await write(item.slot,true);
        const off=await pass(item.slot);
        await restore(item.slot);
        pending=undefined;
        const result=await measure(off,baseline,a);
        rows.push({...item,result});
        if (result.refusal || result.offPeakDbfs>=0) {
          if (result.offPeakDbfs>=0) reason='Bypassed signal reached full scale. Check monitoring';
          break;
        }
      }
      if (!reason) {
        const last=await measure(await pass(),baseline,a);
        controls.push(last);
        if (last.offPeakDbfs>=0) reason='Last reference reaches full scale';
      }
    }
  } catch(e) { reason=e.message; }
  finally {
    const failures=[];
    const recover=async fn=>{try {await fn();} catch(e) {failures.push(e.message);}};
    if (mayBePlaying) await recover(stopOwnPass);
    if (pending!==undefined) await recover(()=>restore(pending));
    await recover(async()=>{
      await stopped();
      await call('setTransport',{positionSeconds:position});
      if (!samePosition(await stopped(),position)) error('Cursor restoration failed');
    });
    await recover(async()=>{
      await verifyRack();
      if (signature(await mixer())!==signature(initial)) error('Check mixer and solos');
      restored=true;
    });
    if (!failures.length) {
      try { await validate(); } catch(e) { reason??=e.message; }
    }
    if (failures.length) {
      restored=false;
      reason=[reason,...failures].filter(Boolean).join(' / ');
    }
  }
  const result=evidence(rows,reason?[]:controls);
  const summary=({bands,...other})=>other;
  return {complete:!reason && result.repeatable && !rows.some(x=>x.result.refusal),restored,
    ...(reason?{reason}:{}),...result,controls:controls.map(summary),
    skippedSlots:targets.slice(rows.length).map(x=>x.slot),
    ...(!restored?{checkManually:{channel,slot:pending,expectedBypass:false,position}}:{}),
    slots:rows.map(({slot,name,result})=>({slot,name,...summary(result),
      measuredBands:result.bands?.length??0})),start,seconds};
}
