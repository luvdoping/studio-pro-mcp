import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {preset,catalog} from '../src/presets.js';

function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'patch-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const state={session:'s',document:'d',writes:0,level:0.2};
  const call=async (op,a)=>{
    if (op==='song') return {transport:{playing:state.playing},selectedTracks:['Keys']};
    if (op==='tracks') return [{name:'Keys',selected:true,mediaType:'Music'}];
    if (op==='presetControl') {
      if (a.op==='focus') return {plugin:'Synth'};
      state.writes++;
      if (a.op==='set' && a.knob===2) state.program=a.normalized;
      else if (a.op==='set') state.level=a.normalized;
      return {acknowledged:false};
    }
    assert.equal(op,'knobPage');
    return {isFocus:true,focusDevice:{name:state.wrong?'Other':'Synth'},paging:{pageNumber:a.page,pageCount:1,isAuto:true},
      items:[{title:'Gain',normalized:state.level,knob:0},{title:'Reset',normalized:0,knob:1},
        {title:'Program',knob:2,normalized:state.program??0,min:0,max:4,discrete:true}]};
  };
  const run=a=>preset(call,{track:'Keys',plugin:'Synth',...a},{dir,status:()=>state});
  const apply=async a=>run({...a,preview:false,confirm:true,plan:(await run(a)).plan});
  return {state,run,apply};
}
const edit={action:'edit',changes:[{title:'Gain',normalized:0.6}]};
test('instrument patch round trip, unicode, no overwrite',async t=>{
  const {run,apply,state}=setup(t);
  const name='Звук / тьма';
  await run({action:'save',name,confirm:true});
  await assert.rejects(run({action:'save',name,confirm:true}),/exists/);
  assert.equal((await run({action:'list'}))[0].name,name);
  assert.equal((await apply(edit)).verified,true);
  assert.equal(state.level,0.6);
  await run({action:'save',name:'B',confirm:true});
  assert.equal((await apply({action:'previous',name:'B'})).name,name);
  assert.equal((await apply({action:'next',name})).name,'B');
  assert.equal((await apply({action:'load',name})).changed,1);
  assert.equal(state.level,0.2);
});
test('stale preview, incorrect focus, transport and unsafe control fail closed',async t=>{
  const {run,state}=setup(t);
  const {plan}=await run(edit);
  state.document='new';
  await assert.rejects(run({...edit,plan,confirm:true,preview:false}),/stale/);
  await assert.rejects(run({...edit,changes:[...edit.changes,{title:'Reset',normalized:1}]}),/invalid/);
  state.wrong=true;
  await assert.rejects(run(edit),/exact plugin|focus/i);
  state.playing=true;
  await assert.rejects(run(edit),/Stop/);
  assert.equal(state.writes,0);
});
test('program requires a valid exposed index and checks readback',async t=>{
  const {run,apply,state}=setup(t);
  await assert.rejects(run({action:'program',program:5}),/index/);
  assert.equal((await apply({action:'program',program:2})).verified,true);
  assert.equal(state.program,0.5);
});
test('native catalog filters paths without reading preset contents',t=>{
  const root=mkdtempSync(join(tmpdir(),'bank-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const bank=join(root,'Xfer','Serum 2 Presets','Presets','Factory');
  mkdirSync(bank,{recursive:true});
  writeFileSync(join(bank,'Свет.SerumPreset'),'');
  writeFileSync(join(bank,'Свет.txt'),'');
  assert.equal(catalog({plugin:'Serum 2',filter:'свет'},root).matched,1);
});
test('insert preset step sent once and no false success',async t=>{
  const {apply,state}=setup(t);
  const result=await apply({track:undefined,channel:'Lead',slot:0,action:'previous',bank:'host'});
  assert.equal(state.writes,1);
  assert.equal(result.verified,false);
  assert.equal(result.changed,0);
});
