import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,existsSync,utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {execFileSync} from 'node:child_process';
import {zipSync,unzipSync,strToU8,strFromU8} from 'fflate';
import {writeSong} from './helpers/fixtures.js';
import {readSong,buildTimeline} from '../src/song.js';
import {parseXml} from '../src/xml.js';
import {resolveSong} from '../src/library.js';
import {analyze,latestMixdown,python} from '../src/audio.js';
import {routing,routePlan,gainPlan} from '../src/workflows.js';

function temp(t){
  const dir=mkdtempSync(join(tmpdir(),'wave3-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
function mixer(){
  const rows=[['Lead','track','Main'],['Vox','bus','Main'],['FX','fx','Main'],['Main','main',null]]
    .map(([label,type,output],index)=>({index,label,type,output,volume:1,automation:'off'}));
  const writes=[],sends=[],clip={number:1,name:'Clip',gainDb:0};
  const call=async(op,a)=>{
    if(op==='channels') return structuredClone(rows);
    if(op==='meters') return rows.map(c=>({label:c.label,left:-16+20*Math.log10(c.volume)}));
    if(op==='sends') return sends;
    if(op==='tracks') return [{name:'Lead',channel:'Lead'}];
    if(op==='song') return {transport:{playing:false,recording:false},selectedTracks:[]};
    if(op==='trackTask'&&a.ops[0].op==='events') return {results:[{events:[{...clip}]}]};
    if(op==='trackTask' && a.ops[0].op==='routeCheck') return {results:[{available:a.ops[0].targets}]};
    writes.push(op);
    if(op==='setChannel') rows[a.channel.index].volume=a.value;
    else if(op==='trackTask'){
      const x=a.ops[0];
      if(x.op==='editEvent') clip.gainDb+=x.addGainDb;
      else rows.find(c=>c.label===x.channel).output=x.to;
      return {results:[{done:true}]};
    }else if(op==='command'){
      rows.push({...rows[1],label:'Bus 1',index:4});
      rows[0].output='Bus 1';
      return {executed:true};
    }else if(op==='setChannelLabel'){
      rows[4].label=a.name;
      rows[0].output=a.name;
    }else if(op!=='selectTrack') throw Error(op);
  };
  return {call,rows,writes,sends,clip};
}
const apply=(a,p)=>({...a,preview:false,confirm:true,planId:p.planId});

test('routing includes send feedback and flags duplicate identities',async()=>{
  const {call,rows,sends}=mixer();
  sends.push({channel:'Vox',sends:[{index:1,to:'FX'}]});
  rows[2].output='Vox';
  assert.deepEqual((await routing(call)).cycles,[[1,2,1]]);
  rows[0].label='Vox';
  assert.equal((await routing(call)).conflicts.length,1);
});
test('routing rejects cycles, stale previews and missing confirmation before writes',async()=>{
  const {call,rows,writes}=mixer();
  const a={preview:true,routes:[{from:'FX',to:'Vox'}]};
  await assert.rejects(routePlan(call,{...a,routes:[{from:'Vox',to:'Vox'}]}),/Cycle/);
  const p=await routePlan(call,a);
  await assert.rejects(routePlan(call,{...apply(a,p),confirm:false}),/preview/);
  rows[0].output='Vox';
  await assert.rejects(routePlan(call,apply(a,p)),/stale/);
  assert.deepEqual(writes,[]);
});
test('bus creation, reuse, routing and consumed preview',async()=>{
  const {call,writes,rows}=mixer();
  const a={preview:true,createBuses:[{name:'Doubles',track:'Lead'}],routes:[{from:'Doubles',to:'Vox'},{from:'FX',to:'Vox'}]};
  const p=await routePlan(call,a);
  assert.equal(writes.length,0);
  await routePlan(call,apply(a,p));
  assert.equal(rows[4].output,'Vox');
  await assert.rejects(routePlan(call,apply(a,p)),/stale/);
  const n=writes.length;
  await routePlan(call,apply(a,await routePlan(call,a)));
  assert.equal(writes.length,n);
});
test('gain limit, automation exclusion, readback and repeat meter',async()=>{
  const {call,rows,writes}=mixer();
  rows[1].automation='read';
  const a={preview:true,metric:'peak',targetDb:-8,maxStepDb:2,items:[{channel:'Lead',stage:'fader'},{channel:'Vox',stage:'bus'}]};
  const p=await gainPlan(call,a);
  assert.equal(p.excluded.length,1);
  assert.equal(p.changes[0].deltaDb,2);
  assert.equal(writes.length,0);
  const r=await gainPlan(call,apply(a,p));
  assert.equal(r.applied[0].postMeterPeakDb,-14);
  assert.equal(rows[1].volume,1);
});
test('clip and bus RMS from supplied measurements, state drift cancels',async()=>{
  const {call,rows,writes,clip}=mixer();
  const a={preview:true,metric:'rms',targetDb:-18,maxStepDb:3,items:[
    {channel:'Lead',stage:'clip',event:1,measuredDb:-19},{channel:'Vox',stage:'bus',measuredDb:-12}]};
  const p=await gainPlan(call,a);
  rows[1].automation='touch';
  await assert.rejects(gainPlan(call,apply(a,p)),/stale/);
  assert.equal(writes.length,0);
  rows[1].automation='off';
  await gainPlan(call,apply(a,await gainPlan(call,a)));
  assert.equal(clip.gainDb,1);
  assert.ok(Math.abs(rows[1].volume-10**(-3/20))<1e-6);
});
test('Cyrillic duplicate song titles, nested tracks and reversible tempo estimate',t=>{
  const dir=temp(t);
  const old=process.env.STUDIO_ONE_SONGS;
  process.env.STUDIO_ONE_SONGS=dir;
  t.after(()=>{if(old===undefined) delete process.env.STUDIO_ONE_SONGS; else process.env.STUDIO_ONE_SONGS=old;});
  const f=writeSong(join(dir,'Архив','А','Тест.song'));
  writeSong(join(dir,'Б','Тест.song'));
  assert.throws(()=>resolveSong('тест'),/Ambiguous/);
  const z=unzipSync(readFileSync(f));
  const xml=strFromU8(z['Song/song.xml']).replace('curveType="0"','curveType="1"')
    .replace('<List x:id="Tracks">','<List x:id="Tracks"><FolderTrack name="Вокал"><List x:id="Tracks"><AudioTrack name="Лид"/></List></FolderTrack>');
  z['Song/song.xml']=strToU8(xml);
  writeFileSync(f,zipSync(z));
  const before=readFileSync(f);
  assert.deepEqual(readSong(f).tracks.find(x=>x.name==='Лид').folders,['Вокал']);
  assert.deepEqual(readFileSync(f),before);
  const timeline=buildTimeline(parseXml(xml));
  assert.ok(Math.abs(timeline.at(32).seconds-32*Math.log(2))<.001);
  assert.ok(Math.abs(timeline.atSeconds(timeline.at(16).seconds).beats-16)<.002);
});
test('matched chorus: identical and -3 dB copies, offset, low mono and exact clip', {skip:!existsSync(python)},async t=>{
  const dir=temp(t),file=join(dir,'a.wav'),reference=join(dir,'b.wav');
  execFileSync(python,['-c',`import numpy as np,soundfile as sf,sys
x=np.random.default_rng(42).normal(0,.05,48000*3)
x[48017]=1.01
sf.write(sys.argv[1],x,48000,subtype='FLOAT')
sf.write(sys.argv[2],np.r_[np.zeros(48000),x*10**(-3/20)],48000,subtype='FLOAT')`,file,reference]);
  for(const other of [file,reference]){
    const sections=[{name:'hook',start:1,end:2,referenceStart:other===file?1:2}];
    const r=(await analyze({file,reference:other,sections,plot:false})).matchedSections[0];
    assert.ok(Math.abs(r.referenceGainDb-(other===file?0:3))<.001);
    assert.equal(r.events.clips[0].sample,48017);
    assert.equal(r.mix.low120.correlation,1);
    assert.equal(Object.keys(r.mixMinusReference).length,6);
    for(const band of Object.values(r.mixMinusReference)){
      for(const value of Object.values(band)) assert.ok(Math.abs(value)<=(other===file?0:.002));
    }
  }
});

test('optional peak pass restores playhead on success and meter failure',async()=>{
  for(const fail of [true,false]){
    const mock=mixer();
    let position=9,playing=false,plays=0;
    const call=async(op,a)=>{
      if(op==='song') return {transport:{playing,recording:false,position:{seconds:position+(playing?1:0)}}};
      if(op==='setTransport'){ position=a.positionSeconds;return; }
      if(op==='transport'){ playing=a.action==='play';if(playing)plays++;return; }
      if(op==='meters'&&playing&&fail) throw Error('meter failed');
      return mock.call(op,a);
    };
    const a={preview:true,metric:'peak',targetDb:-15,maxStepDb:2,verifyWindow:{start:3,seconds:1},
      items:[{channel:'Lead',stage:'fader'}]};
    const p=await gainPlan(call,a);
    assert.equal(plays,0);
    const result=gainPlan(call,apply(a,p));
    if(fail) await assert.rejects(result,/meter failed/);
    else assert.equal((await result).applied[0].peakMinusTargetDb,0);
    assert.equal(position,9);
    assert.equal(playing,false);
    assert.equal(plays,1);
  }
});

function fakeWavHeader(bytes=64){
  const b=Buffer.alloc(bytes);
  b.write('RIFF',0,'ascii');
  b.writeUInt32LE(bytes-8,4);
  b.write('WAVE',8,'ascii');
  return b;
}

test('latestMixdown handles unsaved song, missing Mixdown, empty Mixdown and .source.json skips',async t=>{
  const dir=temp(t);
  const unsaved=await latestMixdown(async()=>({title:'Unsaved'}),{},{settleMs:1});
  assert.equal(unsaved.found,false);
  assert.match(unsaved.message,/not saved/i);

  const songFile=join(dir,'Demo','Demo.song');
  mkdirSync(dirname(songFile),{recursive:true});
  writeFileSync(songFile,'');
  const missing=await latestMixdown(async()=>({title:'Demo',file:songFile}),{},{settleMs:1});
  assert.equal(missing.found,false);
  assert.match(missing.message,/does not exist/i);

  const mixDir=join(dir,'Demo','Mixdown');
  mkdirSync(mixDir,{recursive:true});
  const empty=await latestMixdown(async()=>({title:'Demo',file:songFile}),{},{settleMs:1});
  assert.equal(empty.found,false);
  assert.match(empty.message,/No exported WAV/i);

  const wasapi=join(mixDir,'cap.wav');
  writeFileSync(wasapi,fakeWavHeader());
  writeFileSync(wasapi+'.source.json','{}');
  const skipped=await latestMixdown(async()=>({title:'Demo',file:songFile}),{},{settleMs:1});
  assert.equal(skipped.found,false);
  assert.equal(skipped.skippedUnverified,1);
  assert.match(skipped.message,/WASAPI/i);
});

test('latestMixdown reports ageSeconds, stale warning, locked files and comparePrevious selection',async t=>{
  const dir=temp(t);
  const songFile=join(dir,'Tune','Tune.song');
  const mixDir=join(dir,'Tune','Mixdown');
  mkdirSync(mixDir,{recursive:true});
  writeFileSync(songFile,'');
  const v1=join(mixDir,'mix_v1.wav'), v2=join(mixDir,'mix_v2.wav');
  writeFileSync(v1,fakeWavHeader());
  writeFileSync(v2,fakeWavHeader());
  const base=1_800_000_000_000;
  utimesSync(v1,new Date(base-120_000),new Date(base-120_000));
  utimesSync(v2,new Date(base-30_000),new Date(base-30_000));

  const seen=[];
  const call=async()=>({title:'Tune',file:songFile});
  const fresh=await latestMixdown(call,{comparePrevious:true},{
    now:()=>base,
    settleMs:1,
    doAnalyze:async a=>{seen.push(a);return {ok:true};}
  });
  assert.equal(fresh.found,true);
  assert.equal(fresh.file,v2);
  assert.equal(fresh.reference,v1);
  assert.equal(fresh.referenceSource,'previous_mixdown');
  assert.equal(fresh.ageSeconds,30);
  assert.equal(fresh.previousAgeSeconds,120);
  assert.equal(fresh.stale,false);
  assert.equal(fresh.warning,null);
  assert.equal(seen[0].plot,false);

  const explicitRef=join(dir,'ref.wav');
  writeFileSync(explicitRef,fakeWavHeader());
  const withExplicit=await latestMixdown(call,{comparePrevious:true,reference:explicitRef,staleAfterSec:10},{
    now:()=>base,
    settleMs:1,
    doAnalyze:async a=>a
  });
  assert.equal(withExplicit.reference,explicitRef);
  assert.equal(withExplicit.referenceSource,'explicit');
  assert.equal(withExplicit.stale,true);
  assert.match(withExplicit.warning,/older than staleAfterSec=10s/);

  const singleDir=join(dir,'Single','Mixdown');
  mkdirSync(singleDir,{recursive:true});
  const only=join(singleDir,'only.wav');
  writeFileSync(only,fakeWavHeader());
  utimesSync(only,new Date(base-900_000),new Date(base-900_000));
  const singleRes=await latestMixdown(call,{dir:singleDir,comparePrevious:true},{
    now:()=>base,
    settleMs:1,
    doAnalyze:async a=>a
  });
  assert.equal(singleRes.found,true);
  assert.equal(singleRes.reference,null);
  assert.equal(singleRes.stale,true);
  assert.match(singleRes.note,/fewer than 2/);

  let analyzeCalls=0;
  const locked=await latestMixdown(call,{dir:singleDir},{
    settleMs:1,
    maxChecks:3,
    probe:()=>({ok:false,reason:'locked',size:64,mtimeMs:base}),
    doAnalyze:async()=>{analyzeCalls++;return {};}
  });
  assert.equal(locked.found,false);
  assert.equal(locked.busy,true);
  assert.equal(locked.reason,'locked');
  assert.equal(analyzeCalls,0);
});

test('latestMixdown real Python analyze with comparePrevious and sections',{skip:!existsSync(python)},async t=>{
  const dir=temp(t),mixDir=join(dir,'Mixdown');
  mkdirSync(mixDir,{recursive:true});
  const oldWav=join(mixDir,'mix_1.wav'),newWav=join(mixDir,'mix_2.wav');
  execFileSync(python,['-c',`import numpy as np,soundfile as sf,sys
x=np.random.default_rng(7).normal(0,.05,48000*2)
sf.write(sys.argv[1],x*10**(-3/20),48000,subtype='FLOAT')
sf.write(sys.argv[2],x,48000,subtype='FLOAT')`,oldWav,newWav]);
  const tNow=Date.now();
  utimesSync(oldWav,new Date(tNow-60_000),new Date(tNow-60_000));
  utimesSync(newWav,new Date(tNow-5_000),new Date(tNow-5_000));
  const r=await latestMixdown(async()=>({}),{
    dir:mixDir,
    comparePrevious:true,
    sections:[{name:'part',start:0.2,end:1.5}]
  },{settleMs:1});
  assert.equal(r.found,true);
  assert.equal(r.file,newWav);
  assert.equal(r.reference,oldWav);
  assert.equal(r.referenceSource,'previous_mixdown');
  assert.ok(Math.abs(r.analysis.matchedSections[0].referenceGainDb-3)<0.05);
});

test('a surface-only main output blocks rerouting before changes, including bus creation',async()=>{
  for (const routes of [[{from:'FX',to:'Vox'}],[]]) {
    const {call,rows,writes}=mixer();
    const limited=async(op,a)=>op==='trackTask'&&a.ops[0].op==='routeCheck'?
      {results:[{available:['Vox']}]}:call(op,a);
    const a={preview:true,routes,...(routes.length?{}:{createBuses:[{name:'New',track:'Lead'}]})};
    const p=await routePlan(limited,a);
    await assert.rejects(routePlan(limited,apply(a,p)),/return route/);
    assert.deepEqual(writes,[]);
    assert.equal(rows[0].output,'Main');
  }
});

test('gain plans refuse unknown recording state before writing',async()=>{
  const mock=mixer();
  const call=async(op,a)=>op==='song'?{transport:{playing:false}}:mock.call(op,a);
  const a={preview:true,metric:'peak',targetDb:-15,maxStepDb:2,items:[{channel:'Lead',stage:'fader'}]};
  const p=await gainPlan(call,a);
  await assert.rejects(gainPlan(call,apply(a,p)),/Stop transport/);
  assert.deepEqual(mock.writes,[]);
});
