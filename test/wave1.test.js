import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fakeHost,loadCore,MAILBOX} from './helpers/s1host.js';
import {studioPid} from '../src/process.js';
import {describeChannels,resolveChannel} from '../src/channels.js';
import {analyzeTrack} from '../src/audio.js';
import {writeAutomation} from '../src/automation.js';
import {safe,atomicWrite} from '../src/storage.js';
import {withMailbox,call} from '../src/bridge.js';

test('Windows: exact executable names and hidden PID',()=>{
  for (const exe of ['Studio Pro','Studio One','studioapp']) {
    assert.equal(studioPid({win:true,exec:(cmd,args)=>{
      assert.equal(cmd,'tasklist');
      assert.ok(!args.includes('/fi'));
      return '"Studio Pro helper.exe","33"\n"'+exe+'.exe","42"';
    }}),42);
  }
  assert.equal(studioPid({win:true,exec:()=>{throw Error('hidden')}}),null);
});

test('BEAT: choose by index and kind, reject mismatched and ambiguous names',()=>{
  const rows=[{index:0,label:'BEAT',recordArmed:0,output:'BEAT'},
    {index:1,label:'BEAT',output:'Общ.выход'},{index:2,label:'Общ.выход'},{index:3,label:'Reverb',type:'fx'}];
  assert.deepEqual(describeChannels(rows).map(c=>c.kind),['track','bus','main','fx']);
  assert.throws(()=>resolveChannel(rows,'BEAT'),/track.*bus/);
  assert.throws(()=>resolveChannel(rows,{label:'BEAT',index:0,kind:'bus'}));
  assert.equal(resolveChannel(rows,{label:'BEAT',kind:'bus'}).hit.index,1);
});

test('bridge rejects replay, obsolete sessions, different documents and expired requests',()=>{
  const host=fakeHost(),config={mailbox:MAILBOX};
  const Bridge=loadCore({host,config}).get('Bridge');
  const b=new Bridge(config,null);
  const write=(id,fields={})=>{
    host.files.delete(MAILBOX+'response.json');
    host.client.write('request.json',{op:'ping',id,...fields});
    b.tick('timer');
    return host.client.read('response.json');
  };
  assert.ok(write('a').ok);
  assert.ok(write('b').ok);
  assert.ok(!write('a'));
  assert.ok(!write('c',{expires:Date.now()-1}));
  assert.ok(!write('d',{document:'old'}));
  assert.ok(write('e').ok);
  host.files.delete(MAILBOX+'response.json');
  new Bridge(config,null).tick('timer');
  assert.ok(!host.client.read('response.json'));
});

test('mailbox serializes two independent Node processes',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'mb-lock-'));
  const child = "import {withMailbox,call} from './src/bridge.js'; import {appendFileSync} from 'node:fs';"+
    "await withMailbox(async()=>{ const mark=()=>appendFileSync(process.argv[1]+'/trace',process.argv[2]); mark(); await new Promise(r=>setTimeout(r,150)); mark(); },process.argv[1]);";
  const run = name => promisify(execFile)(process.execPath,['--input-type=module','-e',child,dir,name]);
  await Promise.all([run('A'),run('B')]);
  assert.match(readFileSync(join(dir,'trace'),'utf8'),/^(AABB|BBAA)$/);
  await assert.rejects(withMailbox(async()=>{throw Error('failure')},dir));
  assert.deepEqual(readdirSync(dir),['trace']);
});

test('undo refusal never reports successful restoration',async()=>{
  const call=async op=>op==='song'?{fileUrl:'file:///demo.song',transport:{}}:op==='tracks'?[]:{done:0};
  await assert.rejects(analyzeTrack(call,{track:'T'},{doBounce:async()=>({wav:'a'}),doAnalyze:async()=>({})}),/Undo refused/);
});
test('partial bounce restores loop after confirmed edit only',async()=>{
  for(const committed of [false,true]){
    const log=[];
    const call=async op=>{
      log.push(op);
      return op==='song'?{fileUrl:'file:///demo.song',transport:{loop:true,loopRange:{start:{seconds:4},end:{seconds:6}}}}:op==='tracks'?[]:{done:1};
    };
    await assert.rejects(analyzeTrack(call,{track:'T'},{doAnalyze:async()=>{},doBounce:async(_,a,d)=>{
      if(committed)d.onCommitted();
      throw Error('partial');
    }}),/partial/);
    assert.deepEqual(log,committed?['song','tracks','song','undo','song','setLoop']:['song','tracks']);
  }
});
test('bad automation cannot touch the fader or playhead',async()=>{
  const log=[];
  const call=async op=>{log.push(op);return op==='song'?{transport:{}}:[{label:'T',automation:'read'}]};
  for(const p of [{at:1,db:7},{at:2,value:4},{at:'bad',db:0},{at:2,db:0,value:1}])
    await assert.rejects(writeAutomation(call,{channel:'T',points:[{at:1,db:2},p]}));
  assert.ok(log.every(op=>['song','channels'].includes(op)));
});
test('atomic Cyrillic names survive replacement without collisions',()=>{
  const dir=mkdtempSync(join(tmpdir(),'snap-'));
  for(const title of ['Куплет','Припев','Куплет']) atomicWrite(join(dir,safe(title)+'.json'),title);
  assert.deepEqual(readdirSync(dir).sort(),['Куплет.json','Припев.json']);
  assert.notEqual(safe('Ночь'),safe('Утро'));
  assert.notEqual(safe('..'),'..');
});

test('changing the active document while waiting cancels the queued write',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'mb-doc-'));
  const status=document=>writeFileSync(join(dir,'status.json'),JSON.stringify({protocol:2,session:'s',document,heartbeat:Date.now()}));
  status('a');
  const owner=withMailbox(async()=>{await new Promise(r=>setTimeout(r,80));status('b')},dir);
  const queued=call('undo',{},{dir,nudge:()=>{},timeoutMs:100});
  await owner;
  await assert.rejects(queued,/document changed/);
  assert.deepEqual(readdirSync(dir),['status.json']);
});
