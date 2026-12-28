import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {fakeHost, fakeDocument, fakeMixer, loadComponent, MAILBOX} from './helpers/s1host.js';
import {auditMixer, liveAudit, demo} from '../src/mix-audit.js';
import {makeReview} from '../src/review.js';
import {parseMode} from '../src/modes.js';
import {writeAutomation} from '../src/automation.js';
import {analyzeTrack,capture} from '../src/audio.js';

for (const mode of ['read','review','full']) test('stdio tool boundaries in '+mode, async t=>{
  const client = new Client({name:'privacy',version:'1'});
  const dir = mkdtempSync(join(tmpdir(),'host test '));
  const env = {...process.env, STUDIO_ONE_MCP_HOME:dir, STUDIO_MCP_MODE:mode};
  if (mode==='read') delete env.STUDIO_MCP_MODE;
  t.after(async()=>{ await client.close(); rmSync(dir,{recursive:true,force:true}); });
  await client.connect(new StdioClientTransport({command:process.execPath,env,
    args:[fileURLToPath(new URL('../src/server.js',import.meta.url))]}));
  const names=(await client.listTools()).tools.map(t=>t.name);
  const run=async(name,args={})=>JSON.parse((await client.callTool({name,arguments:args})).content[0].text);
  const guide=await run('studio_guide',{language:'ru',show_all:true});
  assert.equal(guide.mode,mode);
  assert.equal(guide.enabled,names.length);
  assert.deepEqual(guide.tools.filter(t=>t.enabled).map(t=>t.name),names);
  assert.equal(names.includes('live_eval'),false);
  for(const name of ['live_chain_audit','inspector_preflight','live_plugin_knobs_scan','live_plugin_knob','live_plugin_preset','inspector_analyze','inspector_bind','live_route_plan','live_set_channel','live_save','live_command','audio_capture','audio_analyze_track','live_edit_notes'])
    assert.equal(names.includes(name),mode==='full');
  assert.equal(names.includes('live_mixer_review'),mode!=='read');
  assert.deepEqual(await run('studio_demo'),demo());
  for (const n of ['live_session_check','audio_harmonic_audit','live_routing','audio_mixdown_versions','vocal_analyze']) assert.ok(names.includes(n));
  if (mode!=='full') {
    const scan=await client.callTool({name:'live_inserts',arguments:{settings:true,channel:'Stem'}});
    assert.equal(scan.isError,true);
    assert.match(scan.content[0].text,/full mode/);
    const result=await client.callTool({name:'live_save',arguments:{}}).catch(e=>({isError:true}));
    assert.equal(result.isError,true);
  }
  assert.throws(()=>parseMode('write'),/STUDIO_MCP_MODE/);
});

test('dry setup for a Studio Pro 8 profile with spaces does not install a device or wait for MIDI',t=>{
  const profile=mkdtempSync(join(tmpdir(),'Studio Pro 8 - '));
  t.after(()=>rmSync(profile,{recursive:true,force:true}));
  const env={...process.env,STUDIO_ONE_MCP_HOME:profile};
  delete env.STUDIO_ONE_MCP_MIDI_PORT;
  const out=execFileSync(process.execPath,['src/cli.js','setup','--yes','--dry-run','--profile',profile],{env,encoding:'utf8'});
  assert.match(out,/surface timer/);
  assert.deepEqual(readdirSync(profile),[]);
});

test('audit isolates ambiguous names and ignores inactive routes and bypassed inserts',()=>{
  const strips=[{index:0,label:'Source',output:'Aux',recordArmed:1,automation:'write'},
    {index:1,label:'Aux',output:'Source',solo:1},{index:2,label:'Twin'},{index:3,label:'Twin'}];
  const sends=[{channel:'Source',sends:[{index:0,level:.3,to:'Aux'},{index:1,level:.1,to:'Aux'},
    {index:2,level:1,to:'Twin'},{index:3,level:.5,muted:true,to:'Twin'},{index:4,level:0,to:'Source'}]}];
  const inserts=Array.from({length:10},()=>({bypassed:false}));
  const report=auditMixer(strips,sends,[{channel:'Aux',inserts},{channel:'Source',inserts,bypassAll:true}]);
  assert.doesNotMatch(JSON.stringify(report),/Source|Twin|Aux/);
  assert.deepEqual(report.counts,{channels:4,activeSends:3,mutedSends:1,ambiguousLabels:1,unresolvedSends:1,solos:1});
  assert.deepEqual(report.findings.map(x=>x.code).sort(),[
    'armed','automation_can_write','duplicate_label','duplicate_send','long_chain',
    'output_plus_send','output_plus_send','possible_cycle','solo']);
});

test('audit discards data if the document switched while scanning', async()=>{
  let count=0;
  await assert.rejects(liveAudit(async op=>op==='song'?{title:'Same',fileUrl:String(++count)}:[]),/changed/);
});

function fixture(channels=[{label:'Stem'}]){
  const doc=fakeDocument(),host=fakeHost({document:doc}),mixer=fakeMixer(channels);
  const {component,params}=loadComponent({host,config:{mailbox:MAILBOX},mixer});
  let id=0, clock=Date.now();
  function request(op,args) {
    host.client.write('request.json',{id:String(++id),op,args});
    component.paramChanged(params[0]);
    const r=host.client.read('response.json');
    if (r.id!==String(id)) throw new Error('Document changed before dispatch');
    if (!r.ok) throw new Error(r.error);
    return r.result;
  }
  const opts={loaded:true,...host.client.read('status.json')};
  const review=makeReview(async(op,args,{session})=>{
    if (session!==opts.session) throw new Error('Bridge session changed.');
    return request(op,args);
  },()=>opts,()=>clock);
  return {review,opts,request,mixer,strip:mixer.elements[0].params,doc,expire(){clock+=91000;}};
}
const selector={label:'Stem',index:0,kind:'track'};
const preview={preview:true,field:'volume',value:.5,selector};
test('real bridge code checks preview twice, writes once and verifies read-back',async()=>{
  const {review,strip}=fixture();
  const plan=await review(preview);
  assert.equal(strip.volume,1);
  assert.equal(plan.before,1);
  const commit={ticket:plan.ticket,confirm:true};
  await assert.rejects(review({...commit,value:.6}),/send only/);
  assert.equal((await review(commit)).verified,true);
  assert.equal(strip.volume,.5);
  await assert.rejects(review(commit),/expired/);
});
test('review refuses automation, ambiguous identifiers, stale selectors and invalid ranges',async()=>{
  await assert.rejects(fixture([{label:'Stem',automationMode:4}]).review(preview),/automation/);
  const f=fixture([{label:'Stem'},{label:'Stem'}]);
  await assert.rejects(f.review({...preview,selector:{label:'Stem',kind:'track'}}),/ambiguous|Invalid/);
  const {ticket}=await f.review({...preview,selector:{...selector,index:1}});
  await f.review({confirm:true,ticket});
  assert.equal(f.strip.volume,1);
  assert.equal(f.mixer.elements[1].params.volume,.5);
  for (const change of [{index:3},{kind:'bus'}])
    await assert.rejects(fixture().review({...preview,selector:{...selector,...change}}),/stale/);
  await assert.rejects(fixture().review({...preview,field:'mute',value:.5}),/Invalid/);
});
test('device refuses mixer changes that raced the second read',()=>{
  const {request,opts,strip}=fixture(),song=request('song');
  const args={...preview,title:song.title,fileUrl:song.fileUrl,session:opts.session,document:opts.document,automation:'off',before:1,until:Date.now()+10000};
  strip.volume=.7;
  assert.throws(()=>request('checkedMixer',args),/mixer changed/);
  assert.equal(strip.volume,.7);
});
test('stale approvals fail after expiry, session or song switch, or manual change',async()=>{
  for (const change of [f=>f.expire(),f=>f.opts.document='changed',f=>f.opts.session='changed',f=>f.strip.volume=.7,
    f=>f.doc.urls['://studioapp/DocumentManager'].activeDocument.path.url='file:///other.song']){
    const f=fixture(),{ticket}=await f.review(preview);
    change(f);
    await assert.rejects(f.review({ticket,confirm:true}),/changed|expired/i);
    assert.notEqual(f.strip.volume,.5);
  }
});
test('refuse invalid automation without calibration or writes',async()=>{
  const call=async op=>{
    if (op==='song') return {transport:{playing:false}};
    if (op==='channels') return [{label:'Stem',automation:'read'}];
    assert.fail('Unexpected write '+op);
  };
  await assert.rejects(writeAutomation(call,{channel:'Stem',points:[{at:0,db:-6},{at:1,db:11}]}),/point 2/);
});
test('an unacknowledged undo is reported and prevents further analysis',async()=>{
  const call=async op=>op==='song'?{fileUrl:'file:///example.song',transport:{playing:false,recording:false}}:op==='tracks'?[]:{done:0};
  await assert.rejects(analyzeTrack(call,{track:'Stem'},{
    doBounce:async()=>({wav:'example.wav'}),doAnalyze:async()=>assert.fail('Analyzed before undo')
  }),/Undo was not confirmed/);
});
test('capture cannot silently seek during playback', async()=>{
  const call=async op=>op==='song'?{transport:{playing:true}}:assert.fail('Changed transport');
  await assert.rejects(capture(call,{from_seconds:4,seconds:1},{bin:process.execPath,pid:()=>1,platform:'darwin'}),/Stop playback/);
});

import {collectMeters} from '../src/meters.js';
test('metering keeps duplicate names separate and does not invent a reading for missing meters',async()=>{
  let t=0;
  const rows=[{index:2,label:'Twin',left:-2},{index:3,label:'Twin',right:-5},{index:6,label:'No meter'}];
  const result=await collectMeters(async()=>rows,200,()=>t,async ms=>{t+=ms;rows[1].right=0;});
  assert.deepEqual(result.channels.map(c=>c.peakDb),[-2,0,null]);
  assert.deepEqual(result.nearFullScaleIndexes,[3]);
});

import {sessionCheck} from '../src/session-check.js';
test('session report contains indexes only, separates activity from routing, never writes',async()=>{
  const status=()=>({loaded:true,protocol:2,heartbeat:100,session:'private',document:'private'});
  const readHeartbeat=()=>({instances:[{fresh:false},{fresh:true}]});
  const opts={now:()=>101,readHeartbeat};
  const data={
    song:{title:'private',fileUrl:'private',transport:{playing:false,recording:false}},
    channels:[{index:0,label:'private1',output:'private2',monitor:1,recordArmed:1},
      {index:1,label:'private2',automation:'write',solo:1},{index:2,label:'private3'}],
    sends:[{channel:'private1',sends:[{index:1,to:'private3',level:1,muted:true}]}],
    inserts:['private2','private3'].map(channel=>({channel,inserts:[{slot:1,name:'MCP Audio Inspector'}]}))
  };
  const read=async op=>{assert.ok(Object.hasOwn(data,op));return data[op];};
  const r=await sessionCheck(read,status,opts);
  assert.doesNotMatch(JSON.stringify(r),/private/);
  assert.deepEqual(r.inspector.slots.map(x=>x.visibleIncomingRoute),[true,false]);
  assert.deepEqual(r.mixer.armed,[0]);
  assert.deepEqual(r.mixer.writing,[1]);
  assert.deepEqual(r.mixer.solo,[1]);
  assert.deepEqual(r.issues,['guarded_edits_unavailable','no_visible_incoming_route','stale_stream']);
  data.sends[0].sends[0].muted=false;
  assert.ok((await sessionCheck(read,status,opts)).inspector.slots[1].visibleIncomingRoute);
  let i=0;
  await assert.rejects(sessionCheck(read,()=>({...status(),document:String(++i)}),opts),/changed/);
  assert.equal((await sessionCheck(read,()=>({loaded:false}))).connected,false);
});
