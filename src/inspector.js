import {createConnection} from 'node:net';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {safeRmSync} from './storage.js';
import {python} from './audio.js';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {heartbeat,exchange,inspectorDir} from './inspector-mailbox.js';
import {setPluginKnobs} from './knobs.js';

export const points=['Auto','VOX_PRE','VOX_POST','COMP_PRE','COMP_POST','BEAT','ALL_VOX','MASTER_PRE','MASTER','CUSTOM_1','CUSTOM_2','CUSTOM_3','CUSTOM_4'];
export const analyzer=fileURLToPath(new URL('../inspector/build/x64/McpAudioAnalyzer.exe',import.meta.url));
export const endpoint='\\\\.\\pipe\\LOCAL\\McpAudioInspector.v1';

// A Windows pipe has a single server instance. Let the server observe
// disconnect before libuv tries opening it again (busy opens can block).
let pipeReady=Promise.resolve();
export function snapshot(pipe=endpoint){
  const task=pipeReady.then(()=>readPipe(pipe));
  pipeReady=task.then(()=>delay(40),()=>delay(40));
  return task;
}
function readPipe(pipe,message){
  return new Promise((resolve,reject)=>{
    const socket=createConnection(pipe);
    if(message) socket.once('connect',()=>socket.write(JSON.stringify(message)+'\n'));
    let data='';
    const done=(error,result)=>{
      socket.destroy();
      if(error) reject(error); else resolve(result);
    };
    socket.on('error',done);
    socket.setTimeout(1800,()=>done(Error('Inspector pipe timeout')));
    socket.on('end',()=>done(Error('Incomplete analyzer reply')));
    socket.setEncoding('utf8');
    socket.on('data',chunk=>{
      data+=chunk;
      if(data.length>65536) return done(Error('Analyzer response too large'));
      if(!data.includes('\n')) return;
      try{
        const r=JSON.parse(data);
        if(r.protocol!==1||!Array.isArray(r.instances)||r.instances.length>16)
          throw Error('Unsupported analyzer protocol');
        done(null,r);
      }catch(e){done(e);}
    });
  });
}
let starting;
async function start(){
  const child=spawn(analyzer,[],{stdio:'ignore',windowsHide:true});
  child.unref();
  let failure;
  child.on('error',e=>{failure=e;});
  for(let i=0;i<30;i++){
    await delay(50);
    if(failure) throw Error('Build inspector first: '+failure.message);
    try{return await snapshot();}catch(e){
      if(!['ENOENT','EBUSY'].includes(e.code)) throw e;
    }
  }
  throw Error('Analyzer did not start. Check Windows user/session and pipe access.');
}
export async function inspect({direct=snapshot,dir=inspectorDir,launch=start}={}){
  if(process.platform!=='win32'&&direct===snapshot) throw Error('Windows x64 only');
  let result,failure;
  for(let i=0;i<5;i++){
    try{result=await direct();break;}catch(e){
      failure=e;
      if(e.code!=='EBUSY') break;
      await delay(40);
    }
  }
  if(result?.instances.length) return {...result,transport:'pipe'};
  if(heartbeat(dir)) return exchange('snapshot',{},dir);
  if(result) return {...result,transport:'pipe'};
  if(failure?.code!=='ENOENT') throw failure;
  starting??=launch().finally(()=>{starting=null;});
  const ready=await starting;
  if(!ready.instances.length&&heartbeat(dir)) return exchange('snapshot',{},dir);
  return {...ready,transport:'pipe'};
}
export async function meter({id,point,mode='meter'},read=inspect){
  if(mode!=='meter') throw Error('Phase 1 supports meter only. '+mode+' is not implemented.');
  if(!id&&!point) throw Error('Provide id or point');
  const hits=(await read()).instances.filter(x=>(!id||x.id===id)&&(!point||x.point===point));
  if(hits.length!==1) throw Error('Expected one instance. Use inspector_list and id. Matches: '+hits.map(x=>x.id));
  const x=hits[0];
  if(!x.fresh||!x.meter) throw Error('No recent real-time audio. Check playback and instance.');
  return {...x,valid:x.meter.invalidSamples===0,scope:'Current contiguous run since attach, relabel, seek or gap'};
}
export async function bind(call,a,write=setPluginKnobs){
  const {channel,slot,point,preview,confirm,planId}=a;
  const index=points.indexOf(point);
  if(index<0||typeof preview!=='boolean'||(!preview&&(!confirm||!planId))) throw Error('Invalid point or missing preview/confirmation');
  const checked=async(op,args)=>{
    const reply=await call(op,args);
    if(op==='inserts'&&(reply.length!==1||!/^MCP Audio Inspector(?: \(\d+\))?$/.test(
        reply[0].inserts.find(x=>x.slot===slot)?.name??''))) throw Error('Expected MCP Audio Inspector in that slot');
    return reply;
  };
  await checked('inserts',{channel});
  const result=await write(checked,{channel,slot,param:'Point',normalized:index/12,preview,confirm,planId,allowEditorFallback:false});
  if(!preview){
    const value=result.applied[0]?.after?.normalized;
    if(!Number.isFinite(value)||Math.round(value*12)!==index) throw Error('Point readback mismatch. Inspect the slot.');
  }
  return {...result,point};
}
export function inspectorTools(register,guard,z,call){
  register('inspector_status','Connect to the local metering service, launching if needed. No transport changes.',{},
    guard(async()=>{const {windowVersion,protocol,capacity,instances,transport,resident,pid}=await inspect();return {protocol,capacity,transport,resident:!!resident,pid,count:instances.length,availableModes:windowVersion===1?modes:['meter']};}));
  register('inspector_list','Discover live VST3 instances. IDs distinguish duplicate labels.',{},
    guard(async()=> (await inspect()).instances.map(({meter,...x})=>x)));
  register('inspector_bind','Set discrete Point via silent Auto-Fill. Preview then confirm with planId.',{
    channel:z.string(),slot:z.number().int().min(0).max(15),point:z.enum(points),preview:z.boolean(),planId:z.string().optional()
  },guard(a=>bind(call,a)));
  register('inspector_analyze','Analyze recent contiguous audio. Capture saves a float WAV and requires confirm=true. Seconds is the maximum window.',{
    id:z.string().min(1).optional(),point:z.enum(points).optional(),mode:z.enum(modes).optional(),seconds:z.number().min(.5).max(6).optional()
  },guard(a=>!a.mode||a.mode==='meter'?meter(a):windowReport(a)));
  const selector=z.object({id:z.string().min(1).optional(),point:z.enum(points).optional()});
  register('inspector_compare','Compare two recent aligned windows. Relative attenuation is an estimate, not the plugin GR meter.',{
    pre:selector,post:selector,seconds:z.number().min(.5).max(6).optional()
  },guard(a=>windowReport({...a,mode:'compare'})));
}

const modes=['meter','spectrum','stereo','sibilance','capture'];
const script=fileURLToPath(new URL('../audio/inspector_dsp.py',import.meta.url));
function dsp(spec){
  return new Promise((resolve,reject)=>{
    const child=spawn(python,['-X','utf8',script],{windowsHide:true,timeout:25000});
    let out='',err='';
    child.on('error',reject);
    child.stdin.on('error',reject);
    child.stdout.on('data',x=>out+=x);
    child.stderr.on('data',x=>err+=x);
    child.on('close',code=>{
      if(code!==0) return reject(Error(err.slice(-500)||'Inspector DSP timeout'));
      try{resolve(JSON.parse(out));}catch(e){reject(e);}
    });
    child.stdin.end(JSON.stringify(spec));
  });
}
function resolveSource(instances,{id,point}){
  const found=instances.filter(x=>(!id||x.id===id)&&(!point||x.point===point));
  if(!(id||point)||found.length!==1) throw Error('Select one Inspector by id or unique point');
  const x=found[0];
  if(!x.fresh||!x.meter||!x.windowFrames) throw Error('No fresh audio window. Start playback.');
  const {sampleRate,channels,invalidSamples} = x.meter;
  if (!Number.isInteger(sampleRate) || sampleRate<44100 || sampleRate>96000 ||
      ![1,2].includes(channels) || invalidSamples!==0 ||
      !Number.isSafeInteger(x.windowFrames) || x.windowFrames<1 || x.windowFrames>6*sampleRate ||
      (x.endSample!==null && !Number.isSafeInteger(x.endSample)))
    throw Error('Invalid Inspector window metadata or samples');
  return x;
}

export async function windowReport(a,{read=inspect,dir=inspectorDir,pipe=endpoint,compute=dsp}={}){
  const state=await read();
  if(state.windowVersion!==1) throw Error('Restart Inspector service to enable phase 2');
  const selectors=a.mode==='compare'?[a.pre,a.post]:[a];
  const selected=selectors.map(s=>resolveSource(state.instances,s));
  const ids=selected.map(x=>x.id);
  if(ids[0]===ids[1]) throw Error('PRE and POST must be distinct');
  const args={a:ids[0],b:ids[1]};
  let r;
  if(state.transport==='pipe'){
    const id=randomUUID();
    try{
      r=await readPipe(pipe+'.window',{id,protocol:1,session:state.session,op:a.mode,args,expires:Date.now()+2400});
      if(r.id!==id) throw Error('Inspector reply mismatch');
      r.transport='pipe';
    }catch(e){
      if(heartbeat(dir)?.session!==state.session) throw e;
      r=null;
    }
  }
  r??=await exchange(a.mode,args,dir);
  if(r.error) throw Error(r.error);
  if(!/^[a-f0-9-]{36}$/.test(r.id)) throw Error('Invalid window token');
  const path=join(dir,r.id+'.pcm');
  try{
    if(r.session!==state.session) throw Error('Inspector session changed');
    const sources=selectors.map((s,i)=>{
      const x=resolveSource(r.instances,s);
      const before=selected[i];
      if(x.id!==ids[i] || x.pid!==before.pid || x.point!==before.point) throw Error('Point changed');
      if(x.droppedFrames!==before.droppedFrames || x.discontinuities!==before.discontinuities)
        throw Error('Audio gap during capture. Wait for a contiguous window.');
      return x;
    });
    const rate=sources[0].meter.sampleRate;
    if(rate<44100||rate>96000||sources.some(x=>x.pid!==sources[0].pid||x.meter.sampleRate!==rate))
      throw Error('Use one host and matching 44.1-96 kHz sample rates');
    const ends=sources.map(x=>x.endSample);
    const sizes=sources.map(x=>[x.windowFrames,x.meter.channels]);
    const result=await compute({path,rate,mode:a.mode,sizes,ends,seconds:a.seconds??5});
    if (a.mode==='compare' && (result.refusal || !Number.isFinite(result.alignmentConfidence) ||
        result.alignmentConfidence<.75)) result.effectiveGR=null;
    return {transport:r.transport,mode:a.mode,rate,ids,ends,...result};
  }finally{
    safeRmSync(path,{force:true,ignoreErrors:true});
  }
}
