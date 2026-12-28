import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {snapshot,bind,meter,endpoint} from '../src/inspector.js';

test('inspector_bind rejects incorrect plugins, guards confirmation and checks readback',async()=>{
  const a={channel:'Lead',slot:0,point:'MASTER',preview:true};
  const call=async()=>[{inserts:[{slot:0,name:'MCP Audio Inspector'}]}];
  await assert.rejects(bind(async()=>[],a),/Expected/);
  const write=async(_,args)=>{
    assert.equal(args.normalized,8/12);
    assert.equal(args.allowEditorFallback,false);
    return args.preview?{planId:'p'}:{applied:[{after:{normalized:8/12}}]};
  };
  const {planId}=await bind(call,a,write);
  const apply={...a,planId,preview:false};
  await assert.rejects(bind(call,apply,write),/confirmation/);
  apply.confirm=true;
  assert.equal((await bind(call,apply,write)).point,'MASTER');
  await assert.rejects(bind(call,apply,async()=>({applied:[]})),/mismatch/);
});
test('refuse ambiguous and stale meters',async()=>{
  const read=async()=>({instances:[{id:'a',point:'Auto'},{id:'b',point:'Auto'}]});
  await assert.rejects(meter({point:'Auto'},read),/one instance/);
  await assert.rejects(meter({id:'a'},read),/recent/);
  await assert.rejects(meter({mode:'capture'},read),/Phase 1/);
});
const file=name=>fileURLToPath(new URL('../inspector/build/x64/'+name+'.exe',import.meta.url));
test('16 concurrent shared mappings survive analyzer crash and pipe reconnect',
  {skip:!existsSync(file('AnalyzerFixture')),timeout:18000},async t=>{
  const run=(name,args=[])=>{
    const child=spawn(file(name),args,{windowsHide:true});
    t.after(()=>child.kill());
    return child;
  };
  const producer=run('InspectorTests',['stream']);
  await once(producer.stdout,'data');
  for(let i=0;i<2;i++){
    const helper=run('AnalyzerFixture');
    let reply,last;
    for(let n=0;n<40;n++){
      await delay(80);
      try{
        reply=await snapshot(endpoint.replace('.v1','.test.v1'));
        if(reply.instances.length===16&&reply.instances.every(x=>x.fresh&&x.meter.frames>1024)) break;
      }catch(e){last=e;}
    }
    assert.equal(reply?.instances.length,16,String(last));
    assert.equal(new Set(reply.instances.map(x=>x.id)).size,16);
    for(const x of reply.instances){
      assert.ok(x.fresh);
      assert.ok(Math.abs(x.meter.peakDbfs+6.0206)<.01);
    }
    const exited=once(helper,'exit');
    helper.kill();await exited;
    assert.equal(producer.exitCode,null);
  }
});
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {python} from '../src/audio.js';
test('Inspector DSP: position, 2048-frame latency, makeup, compression, stereo and rejection',
  {skip:!existsSync(python),timeout:30000},async()=>{
    const proc=spawn(python,[fileURLToPath(new URL('../audio/test_inspector_dsp.py',import.meta.url))],{windowsHide:true});
    let err='';
    proc.stderr.on('data',x=>err+=x);
    const [code]=await once(proc,'exit');
    assert.equal(code,0,err);
  });
import {inspect,windowReport} from '../src/inspector.js';
import {exchange,heartbeat} from '../src/inspector-mailbox.js';

test('reject stale heartbeat and prefer direct nonempty results',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'hb-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,'heartbeat.json'),JSON.stringify({
    protocol:1,session:'old',instances:[],resident:true,timeMs:Date.now()-6000}));
  assert.equal(heartbeat(dir),null);
  assert.equal((await inspect({dir,direct:async()=>({instances:[]})})).transport,'pipe');
  await assert.rejects(exchange('snapshot',{},dir),/stale/);
});

test('resident service, mutex, heartbeat, fallback and on-demand RPC',
  {skip:!existsSync(file('AnalyzerFixture'))||!existsSync(python),timeout:90000},async t=>{
  const home=mkdtempSync(join(tmpdir(),'inspector \u0442\u0435\u0441\u0442-'));
  const dir=join(home,'inspector'),children=[];
  const run=(args,name='AnalyzerFixture')=>{
    const child=spawn(file(name),args,{windowsHide:true});
    children.push(child);
    return child;
  };
  t.after(async()=>{
    for(const c of children) if(c.exitCode===null&&!c.signalCode){
      const ended=once(c,'exit');c.kill();await ended;
    }
    rmSync(home,{recursive:true,force:true,maxRetries:3});
  });
  const args=['--resident','--home',home],service=run(args);
  for(let i=0;i<60&&!heartbeat(dir);i++) await delay(50);
  const hb=heartbeat(dir);
  assert.equal(hb?.pid,service.pid);
  assert.equal((await once(run(args),'exit'))[0],4);
  await delay(1050);
  assert.equal(heartbeat(dir).timeMs,hb.timeMs);
  const response=join(dir,'response.json');
  assert.ok(!existsSync(response));
  const producer=run(['stream','pair'],'InspectorTests');
  await once(producer.stdout,'data');
  for(let i=0;i<55&&heartbeat(dir)?.instances.length!==16;i++) await delay(100);
  const active=heartbeat(dir).instances;
  assert.equal(active.length,16);
  assert.ok(active.every(x=>x.id&&x.point&&!x.meter));
  const direct=()=>snapshot(endpoint.replace('.v1','.test.v1'));
  assert.equal((await inspect({dir,direct})).transport,'pipe');
  assert.ok(!existsSync(response));
  for(let i=0;i<3;i++) assert.equal((await inspect({dir,direct})).transport,'pipe');
  const results=await Promise.all([async()=>({instances:[]}),async()=>{
    throw Object.assign(Error('denied'),{code:'EACCES'});
  }].map(direct=>inspect({dir,direct})));
  assert.notEqual(results[0].id,results[1].id);
  for(const r of results){
    assert.equal(r.transport,'file');
    assert.equal(r.instances.length,16);
    assert.ok(r.instances.every(x=>x.fresh&&x.meter.frames>0));
  }
  for(let i=0;i<60;i++){
    if((await direct()).instances.every(x=>x.windowFrames>=48000)) break;
    await delay(100);
  }
  const [pre,post]=active.filter(i=>i.point==='Auto').map(({id})=>({id}));
  const pipe=endpoint.replace('.v1','.test.v1');
  for(const transport of ['pipe','file']){
    const read=()=>inspect({dir,direct:transport==='pipe'?direct:async()=>({instances:[]})});
    const aligned=await windowReport({mode:'compare',pre:{point:'COMP_PRE'},post:{point:'COMP_POST'},seconds:1},{dir,pipe,read});
    assert.equal(aligned.transport,transport);
    assert.equal(aligned.residualLagFrames,2048);
    assert.ok(aligned.alignmentConfidence>.99);
    assert.ok(Math.abs(aligned.postTrimDb)<.01);
    assert.ok(Math.abs(aligned.effectiveGR.loudAttenuationDb)<.01);
    for(const mode of ['capture','stereo','spectrum','sibilance','compare']){
      const r=await windowReport({...pre,pre,post,mode,seconds:1},{dir,pipe,read});
      assert.equal(r.transport,transport);
      if(mode==='capture'){
        const wav=readFileSync(r.path);
        assert.equal(wav.toString('ascii',0,4),'RIFF');
        assert.equal(r.frames,48000);
        assert.ok(Math.abs(r.peakDbfs+6.02)<.01);
      }
      if(mode==='spectrum') assert.ok(r.bands.mid.rmsDb>-10);
      if(mode==='stereo') assert.ok(r.stereo.correlation>.99);
      if(mode==='sibilance') assert.equal(r.events.candidateCount,0);
      if(mode==='compare'){
        assert.equal(r.effectiveGR,null);
        assert.ok(r.alignmentConfidence<.75);
      }
    }
  }
  await assert.rejects(exchange('unknown',{},dir),/unsupported_operation/);
  const previous=readFileSync(response,'utf8');
  for(const extra of [{expires:Date.now()-1},{session:'old'}]){
    writeFileSync(join(dir,'request.json'),JSON.stringify({protocol:1,id:randomUUID(),
      session:hb.session,op:'snapshot',expires:Date.now()+2000,...extra}));
    await delay(300);
    assert.equal(readFileSync(response,'utf8'),previous);
  }
  const exit=once(service,'exit');
  assert.equal((await once(run(['--stop']),'exit'))[0],0);
  assert.equal((await exit)[0],0);
  assert.equal(heartbeat(dir),null);
});

test('invalid samples, oversized windows and duplicate points stop before pipe I/O', async()=>{
  const valid={id:'a',point:'MASTER',fresh:true,windowFrames:48000,endSample:48000,
    meter:{sampleRate:48000,channels:2,invalidSamples:0}};
  for (const changes of [{windowFrames:480001},{endSample:0.1},{meter:{...valid.meter,invalidSamples:1}},
      {meter:{...valid.meter,channels:3}},{meter:{...valid.meter,sampleRate:NaN}}]) {
    const read=async()=>({windowVersion:1,instances:[{...valid,...changes}]});
    await assert.rejects(windowReport({mode:'spectrum',id:'a'},{read}),/Invalid Inspector/);
  }
  const read=async()=>({windowVersion:1,instances:[valid]});
  await assert.rejects(windowReport({mode:'compare',pre:{id:'a'},post:{point:'MASTER'}},{read}),/distinct/);
});

import {preflight} from '../src/inspector.js';
test('pair checks refuse incompatible samples before window exchange',async()=>{
  const a={id:'a',pid:42,fresh:true,point:'Auto',endSample:96000,windowFrames:48000,
    meter:{sampleRate:48000,channels:2,invalidSamples:0,momentaryLufs:-20}};
  const check=(patch={},pre={id:'a'})=>preflight({pre,post:{id:'b'},seconds:1},
    async()=>({windowVersion:1,instances:[a,{...a,id:'b',...patch}]}));
  for (const [patch,issue] of [[{fresh:false},'post_stale'],[{pid:43},'different_hosts'],
    [{endSample:49000},'insufficient_overlap'],[{meter:{...a.meter,sampleRate:44100}},'rate_mismatch'],
    [{meter:{...a.meter,invalidSamples:1}},'post_invalid_window'],
    [{meter:{...a.meter,channels:1}},'channel_mismatch']]) {
    const r=await check(patch);
    assert.deepEqual(r.issues,[issue]);
    assert.equal(r.canAttemptComparison,false);
    assert.ok(!('effectiveGR' in r));
  }
  assert.deepEqual((await check({},{point:'Auto'})).issues,['pre_ambiguous']);
  assert.deepEqual((await check({},{id:'b'})).issues,['same_instance']);
  assert.deepEqual((await check({},{id:'z'})).issues,['pre_missing']);
  assert.equal((await check()).overlapSeconds,1);
  const unknown=await check({endSample:null,droppedFrames:30,meter:{...a.meter,momentaryLufs:null}});
  assert.equal(unknown.canAttemptComparison,true);
  assert.deepEqual(unknown.warnings,['post_quiet_or_gated','post_prior_gaps','position_unknown']);
});
