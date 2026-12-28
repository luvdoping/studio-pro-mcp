import test from 'node:test';
import assert from 'node:assert/strict';
import {chainAudit} from '../src/chain.js';

function host(){
  const channel={label:'Voice',index:0,kind:'bus'};
  const s={now:1,document:'one',t:{playing:false,recording:false,position:{seconds:4},
    loop:false,preroll:false,precount:false,autopunch:{any:false}},
    channel:{...channel,type:'bus',automation:'off',volume:1},
    tap:{id:'1',pid:88,point:'MASTER',active:true,discontinuities:0,droppedFrames:0},
    rack:{channel:'Voice',bypassAll:false,inserts:['EQ','Colour','MCP Audio Inspector'].map(
      (name,slot)=>({slot,name,bypassed:false}))},writes:[],captures:0};
  const call=async(op,a)=>{
    switch(op) {
      case 'song': return {title:'Example',fileUrl:'example.song',transport:structuredClone(s.t)};
      case 'channels': return [structuredClone(s.channel)];
      case 'inserts': assert.deepEqual(a.channel,channel);return [structuredClone(s.rack)];
      case 'setTransport': s.t.position.seconds=a.positionSeconds; s.writes.push('seek');break;
      case 'transport':
        if (s.failStop && a.action==='stop') {s.failStop=false;throw Error('timeout');}
        s.t.playing=a.action==='play';s.writes.push(a.action);break;
      case 'setInsertBypass':
        assert.equal(s.t.playing,false);
        assert.deepEqual(a.channel,channel);
        s.writes.push([a.slot,a.bypassed]);
        s.rack.inserts[a.slot].bypassed=a.bypassed;
        assert.ok(s.rack.inserts.filter(x=>x.bypassed).length<=1);
        if (s.lostReply && a.bypassed) throw Error('reply lost');
        break;
      default: throw Error('unexpected operation '+op);
    }
  };
  const options={status:()=>({protocol:2,loaded:true,session:'test',document:s.document}),
    now:()=>s.now,wait:async()=>{},read:async()=>({windowVersion:1,session:'test',instances:[structuredClone(s.tap)]}),
    capture:async()=>{
      assert.equal(s.t.playing,true);
      s.captures++;
      s.onCapture?.(s);
      return s.rack.inserts.find(i=>i.bypassed)?.name;
    },
    measure:async(off,on)=>{
      assert.equal(s.t.playing,false);
      assert.equal(on,undefined);
      if (s.captures===s.ambiguous) return {refusal:'ambiguous'};
      return {lagFrames:0,alignmentConfidence:1,deltaLu:s.captures===s.unstable?1:0,crestDeltaDb:0,
        onPeakDbfs:-4,offPeakDbfs:s.hot && off?1:-5,bands:[
          {hz:[3150,4000],matchedDb:off?2:0,rise:off?{sustainedDb:off==='EQ'?2:3,start:11,end:11.2}:null}]};
    }};
  const run=args=>chainAudit(call,{channel,slots:[0,1],tap:{point:'MASTER'},start:10,seconds:2,warmup:.5,...args},options);
  const preview=async args=>run({preview:true,...args});
  const apply=async p=>run({preview:false,confirm:true,planId:p.planId});
  return {s,run,preview,apply};
}
function restored(s){
  assert.equal(s.t.playing,false);
  assert.equal(s.t.position.seconds,4);
  assert.equal(s.rack.inserts.some(x=>x.bypassed),false);
}
test('chain preview, single bypasses, ranked differences, controls and single use',async()=>{
  const {s,preview,apply}=host();
  const p=await preview();
  assert.equal(p.passes,5);
  assert.deepEqual(s.writes,[]);
  const r=await apply(p);
  assert.ok(r.complete&&r.restored&&r.repeatable);
  assert.deepEqual(r.boosts.map(x=>x.name),['Colour','EQ']);
  assert.deepEqual(s.writes.filter(Array.isArray),[[0,true],[0,false],[1,true],[1,false]]);
  assert.equal(s.captures,5);
  restored(s);
  await assert.rejects(apply(p),/Preview first/);
});
test('chain refuses stale approvals and invalid targets before the first write',async()=>{
  for (const change of [s=>s.now+=120001,s=>s.channel.volume=.8,s=>s.document='new',
    s=>s.tap.droppedFrames++,s=>s.t.recording=undefined,s=>s.channel.automation='read',
    s=>s.t.loop=true,s=>s.rack.inserts[0].name='Changed',s=>s.t.position.seconds++]) {
    const {s,preview,apply}=host();
    const p=await preview();
    change(s);
    await assert.rejects(apply(p));
    assert.deepEqual(s.writes,[]);
  }
  const {s,preview,run}=host();
  for(const slots of [[2],[0,0],[4]]) await assert.rejects(preview({slots}));
  await assert.rejects(run({preview:false,planId:(await preview()).planId}));
  assert.deepEqual(s.writes,[]);
});
test('unstable controls, clipping or ambiguous alignment suppress unsafe conclusions',async()=>{
  for (const cfg of [{unstable:2},{unstable:5},{hot:true},{ambiguous:3}]) {
    const {s,preview,apply}=host();
    Object.assign(s,cfg);
    const r=await apply(await preview());
    assert.equal(r.complete,false);
    assert.deepEqual(r.boosts,[]);
    if (cfg.unstable===2) assert.equal(s.writes.some(Array.isArray),false);
    restored(s);
  }
});
test('restore cursor and bypass after DSP, transport and mailbox failures',async()=>{
  for (const cfg of [{failStop:true},{lostReply:true},
    {onCapture:s=>{if(s.captures===3)throw Error('transfer failed');}},
    {onCapture:s=>{if(s.captures===3)s.tap.droppedFrames++;}}]){
    const {s,preview,apply}=host();
    Object.assign(s,cfg);
    const r=await apply(await preview());
    assert.ok(!r.complete && r.restored && r.reason);
    restored(s);
  }
});
test('do not write into a replacement insert during cleanup',async()=>{
  const {s,preview,apply}=host();
  s.onCapture=()=>{if(s.captures===3)s.rack.inserts[0].name='Replacement';};
  const r=await apply(await preview());
  assert.equal(r.restored,false);
  assert.equal(r.checkManually.slot,0);
  assert.equal(s.t.playing,false);
  assert.deepEqual(s.writes.filter(Array.isArray),[[0,true]]);
});
