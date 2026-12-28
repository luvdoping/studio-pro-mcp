// live_mix_snapshot over a fake bridge and a temp folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mixSnapshot } from '../src/mixsnap.js';

function bridge() {
  const channels = [
    { label: 'Vox', volume: 0.8, pan: 0.5, mute: 0, solo: 0, monitor: 0, recordArmed: 1, automation: 'off' },
    { label: 'Gtr', volume: 0.7, pan: 0.3, mute: 0, solo: 0, monitor: 1 },
    { label: 'Main', volume: 1, pan: 0.5, mute: 0, solo: 0, monitor: null },
    { label: 'Dup', volume: 1, pan: 0.5, mute: 0, solo: 0 }, { label: 'Dup', volume: 1, pan: 0.5, mute: 0, solo: 0 },
  ];
  const sends = { Vox: [{ index: 0, to: 'Reverb', level: 0.3, muted: false }] };
  channels.forEach((c,index)=>Object.assign(c,{index,automation:'off'}));
  const calls = [];
  const transport={playing:false,recording:false};
  const identity={session:'s',document:'d',loaded:true,protocol:2};
  let clock=0;
  const call = async (op, a) => {
    calls.push([op, a]);
    switch (op) {
      case 'song': return { transport, title: 'My Song', fileUrl:'file:///demo.song' };
      case 'channels': return channels.map((c) => ({ ...c }));
      case 'sends': return Object.entries(sends).map(([channel, s]) => ({ channel, sends: s.map((x) => ({ ...x })) }));
      case 'setChannel': {
        const c=channels[a.channel.index],before=c[a.field];
        c[a.field]=a.value;
        return {before,after:c[a.field]};
      }
      case 'setSend': Object.assign(sends[a.channel.label].find((x) => x.index === a.index), a.level !== undefined ? { level: a.level } : {}, a.muted !== undefined ? { muted: a.muted } : {}); return {send:sends[a.channel.label].find(x=>x.index===a.index)};
      default: throw new Error(`unexpected ${op}`);
    }
  };
  return { call, calls, channels, sends, transport, identity,
    opts:{status:()=>({...identity}),now:()=>clock},expire(){clock+=120001;} };
}

async function restore(b,dir,name) {
  const options={dir,...b.opts};
  const {planId}=await mixSnapshot(b.call,{action:'restore',name,preview:true},options);
  return mixSnapshot(b.call,{action:'restore',name,planId,preview:false,confirm:true},options);
}

test('save, change the mix, restore: only differing values are set, sends included', async () => {
  const b = bridge();
  const dir = mkdtempSync(join(tmpdir(), 's1mix-'));
  const saved = await mixSnapshot(b.call, { action: 'save', name: 'rough mix' }, { dir });
  assert.equal(saved.channels, 3);
  assert.deepEqual(saved.skipped, ['Dup (more than one channel has this name)']);
  b.channels[0].volume = 0.2;
  b.channels[1].mute = 1;
  b.sends.Vox[0].level = 0.9;
  b.sends.Vox[0].muted = true;
  const r = await restore(b,dir,'rough mix');
  assert.deepEqual(r.changes, ['Vox volume', 'Vox send 0', 'Gtr mute']);
  assert.deepEqual([b.channels[0].volume, b.channels[1].mute, b.sends.Vox[0].level, b.sends.Vox[0].muted], [0.8, 0, 0.3, false]);
  assert.ok(!b.calls.some(([op, a]) => op === 'setChannel' && ['recordArmed', 'automation'].includes(a.field)), 'arm and automation are not part of a mix');
  assert.deepEqual((await mixSnapshot(b.call, { action: 'list' }, { dir })).snapshots.map((s) => [s.name, s.channels]), [['rough mix', 3]]);
});

test('restore reports channels that are gone and sends that now go elsewhere', async () => {
  const b = bridge();
  const dir = mkdtempSync(join(tmpdir(), 's1mix-'));
  await mixSnapshot(b.call, { action: 'save', name: 'A' }, { dir });
  b.channels[1].label = 'Guitar';
  b.sends.Vox[0].to = 'Delay';
  const r = await restore(b,dir,'A');
  assert.deepEqual(r.skipped, ['Vox send 0 to Reverb (not there now)', 'Gtr (not in the mixer now, or its name is shared)']);
  await assert.rejects(restore(b,dir,'B'), /no mix snapshot "B" for My Song/);
  await assert.rejects(mixSnapshot(b.call, { action: 'save' }, { dir }), /needs name/);
});

test('snapshot paths isolate Unicode names and identical song titles, diff never writes',async()=>{
  const b=bridge(), dir=mkdtempSync(join(tmpdir(),'snapshot-'));
  let fileUrl='file:///one.song';
  const action=(action,name)=>mixSnapshot(async(op,a)=>op==='song'?{fileUrl,title:'..'}:b.call(op,a),{action,name,...(action==='restore'?{preview:true}:{})},{dir});
  const names=['А','Я','а','../А','..'];
  const paths=[];
  for(const name of names) paths.push((await action('save',name)).file);
  assert.equal(new Set(paths.map(p=>p.toLowerCase())).size,names.length);
  for (const p of paths) assert.ok(p.startsWith(dir) && !p.slice(dir.length).includes('..'));
  b.channels[0].volume=.4;
  b.sends.Vox[0].level=.7;
  const result=await action('diff','Я');
  assert.equal(result.changed,2);
  assert.equal(result.diff[0].before,.4);
  assert.equal(result.diff[0].after.value,.8);
  assert.equal(b.calls.some(([op])=>op.startsWith('set')),false);
  fileUrl='file:///two.song';
  assert.deepEqual((await action('list')).snapshots,[]);
  await assert.rejects(action('restore','Я'),/no mix snapshot/);
});

async function prepared() {
  const b=bridge(),dir=mkdtempSync(join(tmpdir(),'recall-'));
  const invoke=a=>mixSnapshot(b.call,{name:'A',...a},{dir,...b.opts});
  const {file}=await invoke({action:'save'});
  b.channels[0].volume=.1;
  b.sends.Vox[0].level=.2;
  b.channels[1].monitor=0;
  const preview=()=>invoke({action:'restore',preview:true});
  const apply=p=>invoke({action:'restore',preview:false,confirm:true,planId:p.planId});
  return {b,file,invoke,preview,apply};
}
test('preview is read only, flags monitoring and rejects replay',async()=>{
  const {b,preview,apply,invoke}=await prepared();
  const p=await preview();
  assert.equal(p.changed,3);
  assert.equal(p.diff[2].risk,'monitor');
  assert.equal(p.diff[1].before.to,'Reverb');
  await assert.rejects(invoke({action:'restore',confirm:true}),/preview/);
  assert.ok(!b.calls.some(([op])=>op.startsWith('set')));
  assert.equal((await apply(p)).complete,true);
  await assert.rejects(apply(p),/used/);
});
test('stale plans, transport, changed destinations and automation fail before any edit',async()=>{
  for (const change of [b=>b.expire(),b=>b.identity.session='x',b=>b.identity.document='y',
    b=>b.transport.recording=true,b=>b.transport.playing=true,b=>b.channels[0].index=8,
    b=>b.channels[0].automation='write',b=>b.sends.Vox[0].to='Other',b=>b.channels[0].volume=.6,
    b=>b.channels[1].label='Vox']) {
    const {b,preview,apply}=await prepared();
    const p=await preview();
    change(b);
    await assert.rejects(apply(p));
    assert.ok(!b.calls.some(([op])=>op.startsWith('set')));
  }
});
test('corrupt entries are counted, invalid late rows cannot trigger earlier changes',async()=>{
  const {file,b,preview,apply,invoke}=await prepared();
  const p=await preview();
  const data=JSON.parse(readFileSync(file));
  writeFileSync(file+'.broken.json','{');
  const list=await invoke({action:'list'});
  assert.equal(list.unreadable,1);
  assert.equal(list.snapshots.length,1);
  data.channels.Gtr.pan=.7;
  writeFileSync(file,JSON.stringify(data));
  await assert.rejects(apply(p),/Stale/);
  for (const row of [{volume:10},{monitor:2},{pan:null},{sends:[{index:-1}]},{mute:'0'}]) {
    data.channels.Gtr=row;
    writeFileSync(file,JSON.stringify(data));
    await assert.rejects(preview(),/Invalid/);
  }
  assert.ok(!b.calls.some(([op])=>op.startsWith('set')));
});
test('partial restore distinguishes uncertain readback and skipped work',async()=>{
  const {b,preview,apply}=await prepared();
  const p=await preview(),base=b.call;
  b.call=async(op,a)=>op==='setSend'?{}:base(op,a);
  const r=await apply(p);
  assert.equal(r.complete,false);
  assert.deepEqual(r.changes,['Vox volume']);
  assert.deepEqual(r.uncertain,['Vox send 0']);
  assert.deepEqual(r.notStarted,['Gtr monitor']);
  assert.equal(b.channels[1].monitor,0);
});
test('a concurrent reroute stops before the send write',async()=>{
  const {b,preview,apply}=await prepared();
  const p=await preview(),base=b.call;
  b.call=async(op,a)=>{
    if(op==='setChannel') b.sends.Vox[0].to='Changed';
    return base(op,a);
  };
  const r=await apply(p);
  assert.equal(r.complete,false);
  assert.deepEqual(r.notStarted,['Vox send 0','Gtr monitor']);
  assert.deepEqual(r.uncertain,[]);
  assert.equal(b.sends.Vox[0].level,.2);
});
