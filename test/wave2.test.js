import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {appendChain,checkedBypass,searchEffects} from '../src/inserts.js';
import {analyze,analyzeTrack} from '../src/audio.js';
import {armedCapture} from '../src/recorder.js';

const rows=['A','B'].map(name=>({name,format:'VST3',vendor:'Example',classID:name}));
function fixture(){
  const inserts=[];
  const call=async op=>op==='plugins'?{plugins:['A','B']}:[{inserts:structuredClone(inserts)}];
  const add=async (_,a)=>inserts.push({slot:inserts.length,name:a.plugin,bypassed:false});
  return {call,add,inserts};
}
test('search intersects live list and preview never writes',async()=>{
  const {call,add,inserts}=fixture();
  const result=await searchEffects(call,{vendor:'exam',format:'VST3'},[...rows,{name:'C'}]);
  assert.deepEqual(result.results,rows);
  const a={channel:'Lead',plugins:['B','A']};
  await appendChain(call,a,rows,add);
  assert.equal(inserts.length,0);
  await assert.rejects(appendChain(call,{...a,preview:false},[...rows,{...rows[0],format:'VST2'}],add),/ambiguous/);
  assert.equal(inserts.length,0);
  await appendChain(call,{...a,preview:false},rows,add);
  assert.deepEqual(inserts.map(i=>i.name),a.plugins);
});
test('stop on ignored insert or bypass and reject stale slot',async()=>{
  const {call,add}=fixture();
  await assert.rejects(appendChain(call,{plugins:['A'],preview:false},rows,async()=>{}),/Unexpected slot/);
  await add(null,{plugin:'A'});
  await assert.rejects(checkedBypass(call,{slot:0,expected:'B',bypassed:true}),/changed/);
  await assert.rejects(checkedBypass(call,{slot:0,bypassed:true}),/not confirmed/);
});
test('ready precedes playback and failed recorder never starts playback',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'arm-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const script=join(dir,'rec.cjs');
  writeFileSync(script,"console.log('READY');process.stdin.once('data',s=>{if(String(s).trim()==='PLAYING')console.log(JSON.stringify({file:'x.wav'}));process.stdin.pause()})");
  let plays=0;
  assert.equal((await armedCapture(process.execPath,[script],5000,()=>plays++)).file,'x.wav');
  writeFileSync(script,'process.exit(1)');
  await assert.rejects(armedCapture(process.execPath,[script],5000,()=>plays++));
  assert.equal(plays,1);
  writeFileSync(script+'.source.json','{}');
  await assert.rejects(analyze({file:script},{py:process.execPath}),/Unverified/);
  await assert.rejects(analyze({file:process.execPath,reference:script},{py:process.execPath}),/Unverified/);
});
test('refused undo or layout drift blocks track analysis',async()=>{
  for(const done of [0,1]){
    let edited=false;
    const call=async op=>{
      if(op==='song') return {fileUrl:'file:///test.song',transport:{}};
      if(op==='tracks') return [{name:'A',events:edited?[{name:'render'}]:[]}];
      return {done};
    };
    await assert.rejects(analyzeTrack(call,{track:'A'},{
      doBounce:async()=>{edited=true;return {wav:'test.wav'}},
      doAnalyze:async()=>assert.fail('unsafe analysis')
    }),done?/differs/:/refused/);
  }
});
