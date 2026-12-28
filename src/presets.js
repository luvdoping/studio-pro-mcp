import {serumProvider} from './serum-win.js';
const providers=[serumProvider];
import {createHash, randomUUID} from 'node:crypto';
import {mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {setTimeout as wait} from 'node:timers/promises';
import {bridgeStatus,withMailbox} from './bridge.js';
import {dataDir} from './paths.js';
import {clearKnobCache, clearKnobPlans} from './knobs.js';
import {atomicWrite, retryFsSync, safeUnlinkSync} from './storage.js';

const plans = new Map();
const pendingNative = new Map();
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const valid = n => Number.isFinite(n) && n >= 0 && n <= 1;
const blocked = /\b(randomize|panic|trigger|reset|initialize|load|save|undo|redo|learn|program|preset)\b/i;
const key = p => [p.page,p.knob,p.title];
const same = (x,y) => Math.abs(x-y) <= 1e-6;
const filename = (dir,plugin,name) => join(dir,digest([plugin,name])+'.json');

// Native files are discovery only. Never feed an opaque bank into the knob writer.
export function catalog(a,documents=join(homedir(),'Documents')) {
  const sources=[
    ['Serum 2',join(documents,'Xfer','Serum 2 Presets','Presets'),/\.(serumpreset|fxp)$/i],
    ['Studio Pro',join(documents,'Studio Pro','Presets'),/\.(preset|vstpreset)$/i],
    ['VST3',join(documents,'VST3 Presets'),/\.vstpreset$/i]
  ];
  const entries=[];
  for (const [source,root,pattern] of sources) {
    if (!existsSync(root)) continue;
    function walk(folder) {
      for (const f of readdirSync(join(root,folder),{withFileTypes:true})) {
        if (f.isSymbolicLink()) continue;
        const name=join(folder,f.name);
        if (f.isDirectory()) walk(name);
        else if (f.isFile() && pattern.test(name) &&
          [a.plugin,a.filter].every(q=>!q || (source+' '+name).toLowerCase().includes(q.toLowerCase())))
          entries.push({source,name,path:join(root,name)});
      }
    }
    walk('');
  }
  const start=a.offset??0;
  return {native:true,loadableViaMcpPatch:false,matched:entries.length,items:entries.slice(start,start+(a.limit??80))};
}

function save(dir,patch) {
  mkdirSync(dir,{recursive:true});
  const path=filename(dir,patch.plugin,patch.name);
  retryFsSync(()=>writeFileSync(path+'.lock','',{flag:'wx'}));
  try {
    if (existsSync(path)) throw Error('Preset already exists');
    atomicWrite(path,JSON.stringify(patch));
  } finally {
    safeUnlinkSync(path+'.lock',{ignoreNotFound:true,ignoreErrors:true});
  }
}

async function scan(call,target) {
  const focus = await call('presetControl',{...target,op:'focus'});
  if (!(focus?.status?.isFocus && focus?.status?.focusDevice?.name === focus.plugin)) {
    await wait(120);
  }
  const items = [], programs=[];
  let device, pages;
  for (let page=1; page <= (pages ?? 1); page++) {
    const row = await call('knobPage',{page,autoFill:true});
    const d = row.focusDevice;
    if (!row.isFocus || !d?.name || !row.paging?.isAuto || row.paging.pageNumber !== page)
      throw Error('Control Link Auto-Fill unavailable or page mismatch: '+JSON.stringify(d));
    if (!focus.plugin || focus.plugin!==d.name)
      throw Error('Focus mismatch: '+focus.plugin+' / '+d.name);
    device ??= d;
    pages ??= row.paging.pageCount;
    if (!Number.isInteger(pages) || pages<1 || pages>128 || row.paging.pageCount!==pages ||
        d.name!==device.name || d.fullName!==device.fullName)
      throw Error('Focus or mapping changed');
    for (const p of row.items) {
      if (/^(?:midi )?(?:program|preset)(?: (?:number|index|select))?$/i.test(p.title) &&
          valid(p.normalized) && p.discrete && Number.isInteger(p.max) && Number.isInteger(p.min) && p.max>p.min)
        programs.push({page,knob:p.knob,title:p.title,normalized:p.normalized,min:p.min,max:p.max,text:p.text});
      if (p.title && valid(p.normalized) && !blocked.test(p.title))
        items.push({page,knob:p.knob,title:p.title,normalized:p.normalized,text:p.text});
    }
  }
  if (!items.length && !programs.length) throw Error('No usable mapped parameters');
  return {plugin:device.name,fullName:device.fullName,targetName:focus.plugin,
    layout:digest(items.map(key)),items,programs};
}

function changesFor(items,changes) {
  const used = new Set(), edits = [];
  if (!Array.isArray(changes) || !changes.length) throw Error('Missing changes');
  for (const change of changes) {
    const {title,page,knob,normalized} = change;
    const matches = items.filter(p => p.title===title &&
      (page===undefined || page===p.page) && (knob===undefined || knob===p.knob));
    if (matches.length!==1 || !valid(normalized) || used.has(matches[0]))
      throw Error('Unknown, ambiguous, repeated or invalid parameter: '+title);
    const p = matches[0];
    used.add(p);
    if (!same(p.normalized,normalized)) edits.push({...p,before:p.normalized,normalized});
  }
  return edits;
}

export async function preset(call,a,{dir=join(dataDir,'plugin-presets'),status=bridgeStatus,documents,loader,transaction=withMailbox}={}) {
  const {action,track,channel,slot,plugin} = a;
  let name = a.name?.trim().normalize('NFC');
  const provider=providers.find(p=>p.accepts(plugin??'Serum 2'));
  if (action==='factory') return (provider??serumProvider).list(a,documents);
  if (action==='catalog') return catalog(a,documents);
  if (action==='list') {
    mkdirSync(dir,{recursive:true});
    return readdirSync(dir).filter(f=>/^[a-f0-9]{64}\.json$/.test(f)).map(f=>{
      const {plugin,name,created,items}=JSON.parse(readFileSync(join(dir,f),'utf8'));
      return {plugin,name,created,count:items.length};
    }).filter(p=>!plugin || plugin===p.plugin);
  }
  if (action==='status') {
    const {focusDevice,isFocus,paging}=await call('knobPage',{autoFill:false});
    return {focusDevice,isFocus,paging,selectedTracks:(await call('song')).selectedTracks};
  }
  if (track ? channel!==undefined || slot!==undefined : channel===undefined || slot===undefined)
    throw Error('Specify selected instrument track OR channel and insert slot');
  const target = track ? {track} : {channel,slot};
  const {session,document}=status();
  function check() {
    const now=status();
    if (!session || !document || session!==now.session || document!==now.document) throw Error('Session changed');
  }
  check();
  const song = await call('song');
  if (song.transport.playing || song.transport.recording) throw Error('Stop transport');
  if (track) {
    const matches=(await call('tracks')).filter(t=>t.name===track);
    if (matches.length!==1 || matches[0].mediaType!=='Music' || !matches[0].selected || song.selectedTracks.length!==1)
      throw Error('Select one uniquely named instrument track');
  }
  const read = async () => {
    const perform=async()=>{check();const result=await scan(call,target);check();return result;};
    return action==='factory_load'?transaction(perform):perform();
  };
  const {items,...meta}=await read();
  if (action==='scan') {
    const filtered=items.filter(p=>p.title.toLowerCase().includes((a.filter||'').toLowerCase()));
    const start=a.offset??0;
    return {...meta,total:items.length,matched:filtered.length,items:filtered.slice(start,start+(a.limit??80))};
  }
  if (!plugin || plugin!==meta.plugin) throw Error('Use exact plugin from scan: '+meta.plugin);
  if (['save','load'].includes(action) && !name) throw Error('Preset name required');
  const snapshot = label => save(dir,{version:1,plugin,name:label,created:new Date().toISOString(),layout:meta.layout,items});
  if (action==='save') {
    if (!items.length) throw Error('No mapped values to save');
    if (a.confirm!==true) throw Error('confirm=true required');
    snapshot(name);
    return {plugin,name,count:items.length,scope:'mapped parameters only'};
  }
  if (action==='factory_check') {
    if (!a.plan && name && track && provider) {
      const file=provider.resolve(name,documents);
      return {track,plugin,name:file.name,...provider.verify(file,items),scope:'Mapped macro fingerprint only'};
    }
    const p=pendingNative.get(a.plan);
    if (!p || p.until<Date.now() || p.session!==session || p.document!==document || p.track!==track ||
        p.plugin!==plugin || p.fullName!==meta.fullName) throw Error('Missing, expired or wrong factory target');
    const before=new Map(p.items.map(x=>[JSON.stringify(key(x)),x.normalized]));
    const changed=items.filter(x=>!same(before.get(JSON.stringify(key(x))),x.normalized)).length;
    return {name:p.file.name,expected:p.file.title,track,plugin,changed,...provider.verify(p.file,items),verified:false,
      observation:'Control Link cannot read native title. Check the Serum editor title and bank before reporting success.'};
  }
  if (action==='factory_load') {
    if (!track || !provider) throw Error('Select a Serum 2 instrument');
    const file=provider.resolve(name,documents);
    const signature=digest([session,document,target,meta,!!a.assisted,file.id,file.sha256,items.map(p=>p.normalized)]);
    for (const [k,v] of plans) if (v.until<Date.now()) plans.delete(k);
    if (a.preview!==false) {
      const plan=randomUUID();
      plans.set(plan,{signature,until:Date.now()+180000});
      return {plan,preview:true,track,plugin,file,warning:'Replaces complete sound. Backup only covers mapped knobs. Keep the desktop available during Windows automation.'};
    }
    if (a.confirm!==true || plans.get(a.plan)?.signature!==signature) throw Error('Missing confirmation or stale plan');
    plans.delete(a.plan);

    const backup='backup-'+randomUUID();
    snapshot(backup);
    clearKnobCache();
    clearKnobPlans();
    check();
    try {
      for (const [k,v] of pendingNative) if (v.until<Date.now()) pendingNative.delete(k);
      pendingNative.set(a.plan,{session,document,track,plugin,fullName:meta.fullName,items,file,until:Date.now()+300000});
      if (a.assisted) return {state:'awaiting_editor',verified:false,backup,file,track,plugin,plan:a.plan,
        instructions:'In the matching Serum editor select the exact Factory path via browser. Verify displayed title. Then factory_check with same track, plugin and plan. Stop if target is uncertain.'};
      const validate=()=>transaction(async()=>{
        check();
        const s=await call('song');
        if(s.title!==song.title || s.transport.playing!==false || s.transport.recording!==false ||
          s.selectedTracks.length!==1 || s.selectedTracks[0]!==track) throw Error('Transport or track changed');
        const page=await call('knobPage',{autoFill:false});
        if(!page.isFocus || page.focusDevice?.name!==plugin || page.focusDevice.fullName!==meta.fullName)
          throw Error('Control Link target changed');
        check();
      });
      const open=()=>transaction(async()=>{
        await validate();
        const result=await call('command',{category:'Console',name:'Show Instrument Editor'});
        if(!result.executed)throw Error('Show Instrument Editor refused');
      });
      const receipt=await (loader??provider.load)({plugin,file,song,validate,open});
      await wait(600);
      const after=await read();
      if (after.plugin!==plugin || after.fullName!==meta.fullName) throw Error('Target changed');
      const before=new Map(items.map(p=>[JSON.stringify(key(p)),p.normalized]));
      const changed=after.items.filter(p=>!same(before.get(JSON.stringify(key(p))),p.normalized)).length;
      const result=provider.verify(file,after.items);
      return {backup,track,plugin,name:file.name,changed,receipt,...result,
        verified:receipt?.titleMatch===true && result.complete};
    } catch(e) { throw Error('Native load uncertain. Do not retry blindly. Mapped backup '+backup+'. '+e.message); }
  }
  const direction = ['next','previous'].includes(action);
  const step = direction && a.bank==='host';
  if (direction && !step) {
    const patches=(await preset(call,{action:'list',plugin},{dir,status}))
      .filter(p=>!p.name.startsWith('backup-')).sort((a,b)=>a.created.localeCompare(b.created));
    const current=patches.findIndex(p=>p.name===name);
    if (current<0 || patches.length<2) throw Error('Provide current MCP name from list and at least two patches');
    const base=JSON.parse(readFileSync(filename(dir,plugin,name),'utf8'));
    if (base.layout!==meta.layout || changesFor(items,base.items).length)
      throw Error('Current values do not match starting preset. Use load instead');
    name=patches[(current+(action==='next'?1:-1)+patches.length)%patches.length].name;
  }
  let edits=[];
  if (action==='program') {
    const p=meta.programs[0];
    if (meta.programs.length!==1 || !Number.isInteger(a.program) || a.program<p.min || a.program>p.max)
      throw Error('No unique discrete program control or invalid index');
    edits=changesFor([p],[{title:p.title,normalized:(a.program-p.min)/(p.max-p.min)}]);
  } else if (action==='load' || (direction && !step)) {
    const patch=JSON.parse(readFileSync(filename(dir,plugin,name),'utf8'));
    if (patch.version!==1 || patch.plugin!==plugin || patch.name!==name || patch.layout!==meta.layout ||
        digest(patch.items.map(key))!==meta.layout) throw Error('Preset layout mismatch');
    edits=changesFor(items,patch.items);
  } else if (action==='edit') edits=changesFor(items,a.changes);
  else if (!['next','previous'].includes(action)) throw Error('Invalid action');
  const signature=digest([session,document,target,meta,action,step,a.name,name,items.map(p=>p.normalized),edits]);
  for (const [k,v] of plans) if (v.until<Date.now()) plans.delete(k);
  if (a.preview!==false) {
    const plan=randomUUID();
    plans.set(plan,{signature,until:Date.now()+180000});
    return {preview:true,plan,action,name,target,...meta,edits,warning:(step || action==='program')?'Host preset step may replace private state. Backup covers mapped controls only.':undefined};
  }
  if (!a.confirm || plans.get(a.plan)?.signature!==signature) throw Error('Missing confirmation or stale plan. Preview again');
  plans.delete(a.plan);
  if (!step && !edits.length) return {changed:0,name,verified:true};
  const backup='backup-'+randomUUID();
  snapshot(backup);
  clearKnobCache();
  clearKnobPlans();
  const args={...target,plugin,fullName:meta.fullName,targetName:meta.targetName};
  let sent=0,ack;
  try {
    if (step) ack=await call('presetControl',{...args,op:action});
    for (const edit of edits) {
      check();
      await call('presetControl',{...args,...edit,op:'set'});
      sent++;
    }
    await wait(step?500:100);
    const after=await read();
    if (after.layout!==meta.layout || after.plugin!==plugin || after.fullName!==meta.fullName)
      throw Error('Cannot verify changed mapping');
    const changed=after.items.filter((p,i)=>!same(p.normalized,items[i].normalized)).length;
    const observed=action==='program'?after.programs:after.items;
    const expected=action==='program'?edits:items.map(p=>edits.find(e=>e.page===p.page && e.knob===p.knob)??p);
    const mismatch=expected.filter(e=>!observed.some(p=>p.page===e.page && p.knob===e.knob && same(p.normalized,e.normalized)));
    return {backup,name,sent,changed,mismatch:step?undefined:mismatch,acknowledged:ack?.acknowledged,
      verified:step?false:!mismatch.length,observation:step?(changed?'Mapped controls changed, program name unknown':'No observable program change'):undefined};
  } catch (e) { throw Error('Possible partial change after '+sent+' writes. Backup '+backup+'. '+e.message); }
}
