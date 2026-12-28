// Version 2 uses unique channel labels. Never guess which duplicate to restore.
import {readFileSync, mkdirSync, readdirSync, existsSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {dataDir} from './paths.js';
import {safe, atomicSave} from './snapshot-path.js';
import {describeChannels} from './channels.js';
import {bridgeStatus} from './bridge.js';

const fields=['volume','pan','mute','solo','monitor'];
const plans=new Map();
const ttl=120000;
const same=(a,b)=>a===b || (Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-6);
const range=(x,max=1)=>Number.isFinite(x)&&x>=0&&x<=max;
const object=x=>x!==null && typeof x==='object' && !Array.isArray(x);
const invalid=()=>{throw Error('Invalid mix snapshot. Check channel values and send destinations.');};
function validate(channels) {
  if (!object(channels) || Object.keys(channels).length>256) invalid();
  for (const [label,row] of Object.entries(channels)) {
    if (!label || !object(row)) invalid();
    for (const f of fields) if (Object.hasOwn(row,f)) {
      if (f==='volume' ? !range(row[f],Math.sqrt(10)) :
          f==='pan' ? !range(row[f]) : ![0,1].includes(row[f])) invalid();
    }
    const seen=new Set();
    if (row.sends===undefined) continue;
    if (!Array.isArray(row.sends)) invalid();
    for (const s of row.sends) {
      if (!object(s) || !Number.isInteger(s.index) || !range(s.index,7) || seen.has(s.index) ||
          typeof s.to!=='string' || !s.to.trim() || !range(s.level) || typeof s.muted!=='boolean') invalid();
      seen.add(s.index);
    }
  }
}

async function current(call) {
  const channels=describeChannels(await call('channels'));
  const sends=await call('sends',{});
  const byLabel=new Map(), duplicates=new Set();
  for (const c of channels) {
    if (byLabel.has(c.label)) duplicates.add(c.label);
    const values={};
    for (const f of fields) if (c[f]!=null) values[f]=c[f];
    byLabel.set(c.label,{values,selector:c.selector,automation:c.automation,output:c.output,armed:c.recordArmed});
  }
  for (const label of duplicates) byLabel.delete(label);
  for (const row of sends) {
    const target=byLabel.get(row.channel);
    if (!target || !row.sends.length) continue;
    if (target.values.sends) throw Error('Ambiguous send source');
    target.values.sends=row.sends.map(({index,to,level,muted})=>({index,to,level,muted}));
  }
  return {byLabel,duplicates:[...duplicates]};
}

function compare(channels,live) {
  const diff=[], skipped=[];
  for (const [label,saved] of Object.entries(channels)) {
    const row=live.byLabel.get(label);
    if (!row) { skipped.push(label+' (not in the mixer now, or its name is shared)'); continue; }
    const {values,selector,automation,output}=row;
    const add=(op,before,args,description,risk)=>diff.push({
      op,before,after:{channel:label,...args},selector,automation,output,description,...(risk?{risk}:{})
    });
    for (const field of fields) {
      if (saved[field]===undefined) continue;
      if (values[field]===undefined) { skipped.push(label+' '+field+' (unavailable)'); continue; }
      if (!same(saved[field],values[field])) add('setChannel',values[field],{field,value:saved[field]},
        label+' '+field,['monitor','solo'].includes(field)?field:null);
    }
    for (const s of saved.sends||[]) {
      const current=values.sends?.find(x=>x.index===s.index);
      if (!current || current.to!==s.to) {
        skipped.push(label+' send '+s.index+' to '+s.to+' (not there now)');
        continue;
      }
      const set={};
      if (!same(current.level,s.level)) set.level=s.level;
      if (current.muted!==s.muted) set.muted=s.muted;
      if (Object.keys(set).length) add('setSend',current,{index:s.index,...set},label+' send '+s.index);
    }
  }
  return {diff,skipped};
}

function fingerprint(...values) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}
async function applySteps(call,checkSong,steps,deadline,now) {
  const changes=[];
  for (const [i,step] of steps.entries()) {
    const {selector,after:a,op,before,description}=step;
    let attempted=false;
    try {
      const named=describeChannels(await call('channels')).filter(c=>c.label===selector.label);
      const c=named[0];
      if (named.length!==1 || c.index!==selector.index || c.kind!==selector.kind ||
          c.output!==step.output || c.automation!==step.automation) throw Error('Channel changed');
      if (op==='setChannel') {
        if (!same(c[a.field],before)) throw Error('Channel value changed');
      } else {
        const rows=await call('sends',{channel:selector});
        const found=rows.length===1 && rows[0].channel===selector.label &&
          rows[0].sends.filter(x=>x.index===a.index);
        if (!found || found.length!==1 || found[0].to!==before.to ||
            !same(found[0].level,before.level) || found[0].muted!==before.muted)
          throw Error('Send changed');
      }
      await checkSong();
      if (deadline<=now()) throw Error('Plan expired');
      attempted=true;
      const reply=await call(op,{...a,channel:selector});
      if (op==='setChannel') {
        if (!same(reply?.after,a.value) || !same(reply?.before,before)) throw Error('Channel read-back mismatch');
      } else {
        const x=reply?.send;
        if (x?.index!==a.index || x.to!==before.to || !same(x.level,a.level??before.level) ||
            x.muted!==(a.muted??before.muted)) throw Error('Send read-back mismatch');
      }
      changes.push(description);
    } catch (e) {
      return {complete:false,changed:changes.length,changes,failed:description,reason:e.message,
        uncertain:attempted?[description]:[],notStarted:steps.slice(i+Number(attempted)).map(x=>x.description),
        instruction:'Stop. Inspect the mixer and run diff again. No automatic rollback or retry.'};
    }
  }
  return {complete:true,changed:changes.length,changes};
}

export async function mixSnapshot(call, {action,name,preview,confirm,planId},
  {dir=join(dataDir,'mix-snapshots-v2'),status=bridgeStatus,now=Date.now}={}) {
  const restore=action==='restore';
  for (const [id,p] of plans) if (p.until<=now()) plans.delete(id);
  const plan=plans.get(planId);
  if (restore) {
    if (preview===true) {
      if (confirm || planId) throw Error('Preview and confirmation are separate calls.');
    } else {
      if (preview!==false || confirm!==true || !plan || !plans.delete(planId))
        throw Error('Missing, used or expired restore plan. Use preview=true then preview=false, confirm=true and planId.');
    }
  } else if (preview!==undefined || planId!==undefined) throw Error('Only restore accepts preview and planId.');
  const bridge=status();
  const {session,document}=bridge;
  const {title,fileUrl}=await call('song');
  if (!title || !fileUrl) throw Error('Open an already saved document to use mix snapshots.');
  const scope=safe(title,fileUrl);
  const songDir=join(dir,scope);
  async function checkSong() {
    const song=await call('song');
    if (song.title!==title || song.fileUrl!==fileUrl) throw Error('The active document changed. Inspect the mixer.');
    if (restore) {
      const b=status();
      if (!session || !document || b.session!==session || b.document!==document || !b.loaded || b.protocol!==2)
        throw Error('Requires the same protocol 2 session and document.');
      if (song.transport?.playing!==false || song.transport.recording!==false)
        throw Error('Stop playback and recording before restoring.');
    }
  }
  function load(filename) {
    const path=join(songDir,filename);
    if (statSync(path).size>2*1024*1024) invalid();
    const snap=JSON.parse(readFileSync(path,'utf8'));
    if (snap.scope!==scope || snap.song!==title || typeof snap.name!=='string' ||
        safe(snap.name)+'.json'!==filename) throw Error('Snapshot identity mismatch.');
    validate(snap.channels);
    return snap;
  }
  if (action==='list') {
    const snapshots=[];
    let unreadable=0;
    for (const f of existsSync(songDir)?readdirSync(songDir):[]) {
      if (!f.endsWith('.json')) continue;
      try {
        const s=load(f);
        snapshots.push({name:s.name,savedAt:s.savedAt,channels:Object.keys(s.channels).length});
      } catch { unreadable++; }
    }
    return {song:title,snapshots,unreadable};
  }
  if (!name) throw Error(action+' needs name');
  const filename=safe(name)+'.json', file=join(songDir,filename);
  if (action==='save') {
    const {byLabel,duplicates}=await current(call);
    await checkSong();
    const channels=Object.fromEntries([...byLabel].map(([label,c])=>[label,c.values]));
    validate(channels);
    mkdirSync(songDir,{recursive:true});
    atomicSave(file,JSON.stringify({scope,song:title,name,savedAt:new Date().toISOString(),channels},null,1));
    return {saved:name,song:title,channels:byLabel.size,file,
      ...(duplicates.length?{skipped:duplicates.map(l=>l+' (more than one channel has this name)')}:{})};
  }
  if (!restore && action!=='diff') throw Error('unknown action '+action);
  if (!existsSync(file)) throw Error('no mix snapshot "'+name+'" for '+title);
  const snap=load(filename);
  if (snap.name!==name) throw Error('Snapshot identity mismatch.');
  const live=await current(call);
  await checkSong();
  const {diff,skipped}=compare(snap.channels,live);
  const report={song:title,name,changed:diff.length,diff,skipped};
  if (!restore) return report;
  if (diff.some(s=>!['off','read'].includes(s.automation) || !Number.isSafeInteger(s.selector.index)))
    throw Error('Unsafe automation or channel identity. Inspect diff and live_channels.');
  validate(Object.fromEntries([...live.byLabel].map(([label,c])=>[label,c.values])));
  const key=fingerprint(session,document,file,snap,[...live.byLabel],live.duplicates);
  if (preview) {
    const id=randomUUID();
    if (plans.size>=32) plans.delete(plans.keys().next().value);
    plans.set(id,{key,until:now()+ttl});
    return {...report,preview:true,planId:id,expiresInSeconds:ttl/1000,
      instruction:'Review every row including solo and monitoring. After approval send restore with the same name, preview=false, confirm=true and planId.'};
  }
  if (plan.key!==key || plan.until<=now()) throw Error('Stale restore plan. Preview again.');
  const result=await applySteps(call,checkSong,diff,plan.until,now);
  return {song:title,...(result.complete?{restored:name}:{name}),...result,...(skipped.length?{skipped}:{})};
}
