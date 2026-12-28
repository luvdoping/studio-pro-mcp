import {sleep} from './settle.js';
import {randomUUID} from 'node:crypto';
import {describeChannels,resolveChannel} from './channels.js';
import {bridgeStatus} from './bridge.js';
import {addBus,trackTask,checkRouteTargets} from './tracks.js';
import {liveEvents} from './events.js';

const plans=new Map();
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function phase(a,state,levels){
  const {preview,planId,confirm,...inputs}=a;
  const {session,document}=bridgeStatus();
  const key=JSON.stringify([session,document,inputs,state]);
  for(const [id,p] of plans) if(p.until<Date.now()) plans.delete(id);
  if(preview===true){
    const id=randomUUID();
    if(plans.size>=64) plans.delete(plans.keys().next().value);
    plans.set(id,{key,levels,until:Date.now()+120000});
    return {preview,planId:id,expiresInSeconds:120};
  }
  if(preview!==false||confirm!==true||plans.get(planId)?.key!==key)
    throw Error('Missing or stale preview. Repeat preview=true, then confirm=true with planId.');
  plans.delete(planId);
  return {preview:false};
}
async function safe(call){
  const {transport:t}=await call('song');
  if(t?.recording!==false || t.playing!==false) throw Error('Stop transport before editing');
}
const named=(rows,label)=>rows.filter(c=>c.label===label);
export function graph(rows){
  const conflicts=[],unresolved=[],edges=[],cycles=[];
  for(const label of new Set(rows.map(c=>c.label))){
    const hits=named(rows,label);
    if(hits.length>1) conflicts.push(hits.map(c=>c.selector));
  }
  for(const c of rows){
    for(const [to,send] of [[c.output,null],...c.sends.map(s=>[s.to,s.index])]){
      if(!to && send===null) continue;
      const hits=named(rows,to).filter(x=>x.kind!=='track');
      if(hits.length===1) edges.push({from:c.index,to:hits[0].index,send});
      else unresolved.push({from:c.index,to,send});
    }
  }
  const done=new Set(),stack=[];
  function walk(n){
    if(stack.includes(n)){cycles.push([...stack.slice(stack.indexOf(n)),n]);return;}
    if(done.has(n)) return;
    stack.push(n);
    for(const e of edges) if(e.from===n) walk(e.to);
    stack.pop();
    done.add(n);
  }
  rows.forEach(c=>walk(c.index));
  return {rows,conflicts,edges,unresolved,cycles};
}
export async function routing(call){
  const rows=describeChannels(await call('channels'));
  const all=await call('sends',{});
  for(const c of rows){
    const racks=named(rows,c.label).length>1 ? await call('sends',{channel:c.selector}) : all;
    c.sends=racks.find(r=>r.channel===c.label)?.sends??[];
  }
  return graph(rows);
}
const wiring=rows=>rows.map(c=>[c.selector,c.output,c.sends.map(s=>[s.index,s.to])]);
export async function routePlan(call,a){
  const {rows}=await routing(call);
  const projected=structuredClone(rows), changes=[],create=[],seen=new Set();
  const unique=q=>{
    const {hit,duplicate}=resolveChannel(rows,q);
    if(duplicate) throw Error('MCP Edit needs a unique label: '+hit.label);
    return hit;
  };
  for(const bus of a.createBuses??[]){
    if(named(projected,bus.name).length){
      if(unique(bus.name).kind!=='bus') throw Error('Name collision: '+bus.name);
      if(unique(bus.track).output!==bus.name) throw Error('Bus exists with different wiring. Specify an explicit route.');
      continue;
    }
    const seed=unique(bus.track);
    const tracks=(await call('tracks',{events:false})).filter(t=>t.name===bus.track);
    if(!seed.output||seed.kind!=='track'||tracks.length!==1||tracks[0].channel!==seed.label||
      unique(seed.output).kind!=='main'||seen.has(seed.index)) throw Error('Need unique direct-to-main seed track');
    seen.add(seed.index);
    const index=-1-create.length;
    projected.push({label:bus.name,index,kind:'bus',selector:{label:bus.name,index,kind:'bus'},output:seed.output,sends:[]});
    projected.find(c=>c.index===seed.index).output=bus.name;
    create.push({...bus,before:seed.output,after:bus.name});
  }
  for(const link of a.routes){
    const pick=q=>typeof q==='string'&&create.some(b=>b.name===q)?projected.find(c=>c.label===q):unique(q);
    const src=pick(link.from),dst=pick(link.to);
    if(!['track','bus','fx'].includes(src.kind)||!['bus','main'].includes(dst.kind)||seen.has(src.index))
      throw Error('Invalid or repeated output: '+src.label);
    seen.add(src.index);
    if(src.output!==dst.label) changes.push({channel:src.label,before:src.output,after:dst.label});
    projected.find(c=>c.index===src.index).output=dst.label;
  }
  const check=graph(projected);
  if(check.cycles.length||check.unresolved.length) throw Error('Cycle or unresolved routing: '+JSON.stringify([check.cycles,check.unresolved]));
  // Break old paths before connecting a reversed hierarchy.
  const simulated=structuredClone(rows);
  for(const b of create){
    simulated.push({...projected.find(c=>c.label===b.name),output:b.before});
    simulated.find(c=>c.label===b.track).output=b.name;
  }
  const ordered=[],pending=[...changes];
  while(pending.length){
    const i=pending.findIndex(x=>{
      const c=simulated.find(y=>y.label===x.channel);
      c.output=x.after;
      if(!graph(simulated).cycles.length) return true;
      c.output=x.before;
      return false;
    });
    if(i<0) throw Error('Unsafe intermediate cycle');
    ordered.push(...pending.splice(i,1));
  }
  const result={...phase(a,['route',wiring(rows),create,ordered]),create,changes:ordered};
  if(a.preview) return result;
  await safe(call);
  const existing=ordered.flatMap(s=>[s.before,s.after]).filter(x=>!create.some(b=>b.name===x));
  await checkRouteTargets(call,[...create.map(s=>s.before),...existing]);
  const applied=[];
  let expected=wiring(rows);
  try{
    for(const step of [...create,...ordered]){
      await safe(call);
      const current=await routing(call);
      if(!same(expected,wiring(current.rows))) throw Error('Wiring changed');
      if(step.track){
        const {added,routed}=await addBus(call,{tracks:[step.track]});
        if(added.length!==1||!routed.some(c=>c.output===added[0])) throw Error('Unverified bus');
        const fresh=await call('channels');
        if(named(fresh,added[0]).length!==1 || (added[0]!==step.name&&named(fresh,step.name).length))
          throw Error('Generated bus label collision');
        if(added[0]!==step.name) await call('setChannelLabel',{channel:added[0],name:step.name});
      }else {
        await checkRouteTargets(call,[step.before,step.after]);
        await safe(call);
        await trackTask(call,{op:'route',channel:step.channel,to:step.after});
      }
      const next=await routing(call);
      const src=named(next.rows,step.track??step.channel);
      if(src.length!==1||src[0].output!==step.after||next.cycles.length||next.unresolved.length||
         (step.track&&named(next.rows,step.name)[0]?.output!==step.before)) throw Error('Verify routing manually');
      expected=wiring(next.rows);
      applied.push(step);
    }
  }catch(e){throw Error(e.message+'; confirmed steps '+JSON.stringify(applied)+'. Inspect before retry.');}
  return {...result,applied};
}

async function eventAt(call,c,n){
  const t=(await call('tracks',{events:false})).filter(x=>x.name===c.label);
  if(t.length!==1||t[0].channel!==c.label) throw Error('Ambiguous clip track');
  return (await liveEvents(call,{track:c.label})).events.find(e=>e.number===n);
}
async function peaks(call,rows){
  const m=await call('meters');
  if(m.length!==rows.length||m.some((x,i)=>x.label!==rows[i].label)) throw Error('Meter order changed');
  return m.map(x=>Math.max(x.left??-144,x.right??-144));
}
// Only the confirmed apply phase can start the optional audible check.
async function replayReady(call){
  const {transport:t}=await call('song');
  if(t?.recording!==false||t.playing!==false||t.loop||t.preroll||t.precount||t.autopunch?.any||
    !Number.isFinite(t.position?.seconds)) throw Error('Verification needs stopped, linear playback');
  return t.position.seconds;
}
async function replayPeaks(call,rows,{start,seconds}){
  const home=await replayReady(call);
  try{
    await call('setTransport',{positionSeconds:start});
    await call('transport',{action:'play'});
    const until=Date.now()+seconds*1000;
    const max=rows.map(()=>-144);
    do{
      const values=await peaks(call,rows);
      values.forEach((v,i)=>{max[i]=Math.max(v,max[i]);});
      await sleep(50);
    }while(Date.now()<until);
    const t=(await call('song')).transport;
    if(!t.playing||t.recording||t.position.seconds<start+seconds-0.3)
      throw Error('Playback not verified');
    return max;
  }finally{
    await call('transport',{action:'stop'});
    await call('setTransport',{positionSeconds:home});
  }
}
const round=x=>Math.round(x*100)/100;
export async function gainPlan(call,a){
  const rows=describeChannels(await call('channels')),changes=[],excluded=[],seen=new Set();
  const levels=(!a.preview && plans.get(a.planId)?.levels) || await peaks(call,rows);
  if(a.verifyWindow) await replayReady(call);
  for(const item of a.items){
    const {hit:c}=resolveChannel(rows,item.channel);
    const {stage,event}=item;
    if(seen.has(c.index)) throw Error('Choose one stage per channel');
    seen.add(c.index);
    const skip=reason=>excluded.push({channel:c.selector,reason});
    if(c.automation!=='off'){skip('automation active or unknown');continue;}
    if(c.mute||c.recordArmed||c.monitor){skip('muted, armed or monitored');continue;}
    if(c.kind!==(stage==='bus'?'bus':'track')) throw Error('Stage and channel type mismatch');
    const clip=stage==='clip'?await eventAt(call,c,event):null;
    const before=stage==='clip'?clip?.gainDb:c.volume>0?20*Math.log10(c.volume):null;
    if(!Number.isFinite(before)||clip?.muted){skip('missing or silent stage');continue;}
    const measured=item.measuredDb??(a.metric==='peak'&&stage!=='clip'?levels[rows.findIndex(x=>x.index===c.index)]:null);
    if(!Number.isFinite(measured)||measured<=-100){skip('provide measuredDb for silence, RMS or clip');continue;}
    const limit=Math.floor(a.maxStepDb*100)/100;
    const delta=round(Math.max(-limit,Math.min(limit,a.targetDb-measured)));
    if(!delta||before+delta>10||before+delta< -90){skip('at target or outside safe range');continue;}
    changes.push({channel:c.selector,stage,clip,measured,beforeDb:before,deltaDb:delta,afterDb:before+delta});
  }
  const result={...phase(a,['gain',changes,excluded,rows.map(c=>[c.selector,c.output,c.volume,c.automation])],levels),changes,excluded};
  if(a.preview) return result;
  const applied=[];
  try{
    for(const x of changes){
      await safe(call);
      const c=resolveChannel(await call('channels'),x.channel).hit;
      if(c.automation!=='off'||c.mute||c.recordArmed||c.monitor) throw Error('Channel no longer safe');
      if(x.clip){
        const get=()=>eventAt(call,c,x.clip.number);
        if(!same(await get(),x.clip)) throw Error('Clip changed');
        await liveEvents(call,{track:c.label,event:x.clip.number,action:'edit',add_gain_db:x.deltaDb});
        x.readbackDb=(await get())?.gainDb;
      }else{
        if(Math.abs(20*Math.log10(c.volume)-x.beforeDb)>0.001) throw Error('Volume changed');
        await call('setChannel',{channel:x.channel,field:'volume',value:10**(x.afterDb/20)});
        x.readbackDb=20*Math.log10(resolveChannel(await call('channels'),x.channel).hit.volume);
      }
      if(!Number.isFinite(x.readbackDb)||Math.abs(x.readbackDb-x.afterDb)>0.05) throw Error('Gain readback mismatch');
      applied.push(x);
    }
    const replay=a.verifyWindow && applied.length;
    const post=replay ? await replayPeaks(call,rows,a.verifyWindow) : await peaks(call,rows);
    for(const x of applied){
      const db=post[rows.findIndex(c=>c.index===x.channel.index)];
      x.postMeterPeakDb=db<=-100?null:db;
      x.needsReplay=!(replay && x.postMeterPeakDb!==null && x.stage!=='clip' && a.metric==='peak');
      if(!x.needsReplay) x.peakMinusTargetDb=round(db-a.targetDb);
    }
  }catch(e){throw Error(e.message+'; confirmed '+JSON.stringify(applied));}
  return {...result,applied};
}
