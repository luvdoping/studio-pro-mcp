import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as zlib from 'node:zlib';
import {factory,resolveFactory,macroMap,compareMacros} from '../src/serum.js';
import {loadSerum,serumProvider} from '../src/serum-win.js';
import {withMailbox} from '../src/bridge.js';
import {existsSync} from 'node:fs';
import {preset} from '../src/presets.js';

function setup(t) {
  const documents=mkdtempSync(join(tmpdir(),'serum-'));
  t.after(()=>rmSync(documents,{recursive:true,force:true}));
  const root=join(documents,'Xfer','Serum 2 Presets','Presets','Factory');
  function add(folder,name,product='Serum2') {
    mkdirSync(join(root,folder),{recursive:true});
    const h=Buffer.from(JSON.stringify({product,fileType:'SerumPreset',presetName:name,presetAuthor:'Test',tags:['Analog']}));
    const b=Buffer.alloc(17);
    b.write('XferJson');
    b.writeBigUInt64LE(BigInt(h.length),9);
    writeFileSync(join(root,folder,name+'.SerumPreset'),Buffer.concat([b,h]));
  }
  add('Pad','Snow');
  add('Bass','Ice');
  add('FX','Voice','Serum2FX');
  return {documents,root,add};
}

test('factory filters metadata, rejects ambiguous, invalid, FX and external paths',t=>{
  const {documents,root,add}=setup(t);
  writeFileSync(join(root,'bad.SerumPreset'),'bad');
  const hits=factory({filter:'pad analog test'},documents);
  assert.equal(hits.matched,1);
  assert.equal(hits.skipped,2);
  assert.equal(resolveFactory(hits.items[0].id,documents).title,'Snow');
  add('Synth','Snow');
  for(const name of ['Snow','Voice','../../bad']) assert.throws(()=>resolveFactory(name,documents),/ambiguous/);
});
test('macro readback rejects weak matches, wrong values and broken payloads',{skip:!zlib.zstdCompressSync},()=>{
  const rows=['Room','Time','Echo','Blur'].map((title,i)=>Buffer.from('fMacro'+i+'\xa2dname'+String.fromCharCode(96+title.length)+title+'kplainParamsgdefault','latin1'));
  const macros=macroMap(Buffer.concat([Buffer.alloc(25),zlib.zstdCompressSync(Buffer.concat(rows))]));
  assert.equal(macros.length,4);
  const items=macros.map(m=>({...m,page:7,knob:58+m.index}));
  assert.equal(compareMacros({macros},items).macroMatch,true);
  assert.equal(compareMacros({macros:macros.slice(1)},items).macroMatch,false);
  items[2].normalized=.1;
  assert.equal(compareMacros({macros},items).macroMatch,false);
  assert.deepEqual(macroMap(Buffer.alloc(9)),[]);
});
test('native load requires fresh one-use plan, validates target, reads back',async t=>{
  const {documents}=setup(t);
  const plugin='Serum 2 (2)';
  let value=0,loads=0;
  const call=async op=>{
    if(op==='song') return {transport:{},selectedTracks:['Keys']};
    if(op==='tracks') return [{name:'Keys',selected:true,mediaType:'Music'}];
    if(op==='presetControl') return {plugin};
    assert.equal(op,'knobPage');
    return {isFocus:true,focusDevice:{name:plugin},paging:{isAuto:true,pageCount:1,pageNumber:1},
      items:[{title:'Gain',normalized:value,knob:1}]};
  };
  const run=args=>preset(call,{action:'factory_load',track:'Keys',plugin,name:'Ice',...args},{
    transaction:fn=>withMailbox(fn,documents),
    documents,dir:join(documents,'backup'),status:()=>({session:'s',document:'d'}),
    loader:async ({file})=>{assert.equal(existsSync(join(documents,'client.lock')),false);assert.equal(file.title,'Ice');loads++;value=.25;return {verified:true};}
  });
  const {plan}=await run({});
  const apply={plan,preview:false,confirm:true};
  await assert.rejects(run({...apply,confirm:false}),/confirmation/);
  await assert.rejects(run({...apply,name:'Snow'}),/stale/);
  await assert.rejects(run({...apply,plugin:'Serum 2'}),/exact plugin/);
  assert.equal(loads,0);
  assert.equal((await run(apply)).verified,false);
  await assert.rejects(run(apply),/stale/);
  assert.equal(loads,1);
});
test('adapter preserves open user windows and closes only its own editor even on failure',async()=>{
  for(const initial of [true,false])for(const fail of [true,false]){
    let visible=initial,closes=0,opens=0;
    const run=async ([op])=>{
      if(op==='probe')return visible?'321':'0';
      if(op==='close'){visible=false;closes++;return;}
      if(op==='run'){if(fail)throw Error('wrong row');return 'MATCH';}
    };
    const attempt=loadSerum({song:{title:'test'},plugin:'Serum 2',file:{name:'Bass/B.SerumPreset'},
      validate:async()=>{},open:async()=>{opens++;visible=true;}},run);
    if(fail)await assert.rejects(attempt,/wrong row/);
    else assert.equal((await attempt).titleMatch,true);
    assert.equal(visible,initial);
    assert.equal(opens,initial?0:1);
    assert.equal(closes,opens);
  }
});
test('a partial set or one incorrect macro never verifies a full load',()=>{
  const macros=Array.from({length:8},(_,index)=>({index,title:'M'+index,normalized:0.3}));
  const items=macros.map(m=>({...m,page:1+Math.floor((442+m.index)/64),knob:(442+m.index)%64}));
  assert.equal(serumProvider.verify({macros},items).complete,true);
  assert.equal(serumProvider.verify({macros:macros.slice(1)},items).complete,false);
  items[7].normalized=.31;
  assert.equal(serumProvider.verify({macros},items).complete,false);
});
