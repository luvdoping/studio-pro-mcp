import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {basename,dirname,join} from 'node:path';
import {existsSync,mkdirSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {dataDir} from './paths.js';
import {factory,resolveFactory,compareMacros} from './serum.js';

const executable=fileURLToPath(new URL('../audio/bin/SerumHelper.exe',import.meta.url));
function invoke(args,validate){
  return new Promise((resolve,reject)=>{
    const child=spawn(executable,args,{windowsHide:true,stdio:'pipe'});
    let error='',output='',problem;
    const timeout=setTimeout(()=>{problem=Error('Serum helper timeout');child.kill();},args[0]==='run'?25000:4000);
    child.stdin.on('error',()=>{});
    child.stderr.setEncoding('utf8').on('data',s=>error+=s);
    createInterface({input:child.stdout}).on('line',async line=>{
      if(line!=='CHECK'){output+=line.trim();return;}
      try { await validate();child.stdin.write('GO\n'); }
      catch(e){problem=e;child.stdin.end('STOP\n');}
    });
    child.on('error',e=>{clearTimeout(timeout);reject(e);});
    child.on('close',code=>{
      clearTimeout(timeout);
      if(problem||code!==0) reject(problem||Error(error.trim()||'Serum helper aborted'));
      else resolve(output);
    });
  });
}

export async function loadSerum({plugin,file,song,validate,open},run=invoke) {
  if(run===invoke && (process.platform!=='win32'||!existsSync(executable)))
    throw Error('Run node scripts/build-serum.mjs on Windows first');
  const folder=join(dataDir,'captures');
  if (run===invoke) mkdirSync(folder,{recursive:true});
  const capture=join(folder,'serum-'+randomUUID()+'.png');
  const args=[song.title,plugin,capture];
  const probe=async()=>{
    const h=await run(['probe',...args]);
    if(!/^\d+$/.test(h)) throw Error('Invalid editor handle');
    return h;
  };
  let hwnd,owned=false,receipt,failure;
  try {
    hwnd=await probe();
    if(hwnd==='0'){
      await validate();
      if(await probe()!=='0')throw Error('Editor changed before open');
      await open();
      for(let i=0;i<15 && hwnd==='0';i++){await wait(180);hwnd=await probe();}
      if(hwnd==='0')throw Error('Serum editor did not open');
      owned=true;
    }
    await validate();
    const label=basename(file.name,'.SerumPreset');
    const location='Factory/'+dirname(file.name).replaceAll('\\','/');
    const out=await run(['run',...args,hwnd,label,location,file.title],validate);
    if(out!=='MATCH')throw Error('Unconfirmed editor title');
    receipt={provider:'serum2',editorOpened:owned,titleMatch:true,location};
  } catch(e) {
    failure=e.message;
    if(hwnd && hwnd!=='0' && !existsSync(capture)){
      try{await run(['diagnose',...args,hwnd]);}catch{}
    }
  } finally {
    if(owned){
      try{
        await run(['close',...args,hwnd]);
        await wait(250);
        if(await probe()!=='0')throw Error('Window still visible');
      }catch(e){failure=(failure||'')+' Editor cleanup: '+e.message;}
    }
  }
  if(failure) throw Error(failure+(existsSync(capture)?' Diagnostic: '+capture:''));
  return receipt;
}

export const serumProvider={
  accepts:plugin=>/^Serum 2(?: \(\d+\))?$/.test(plugin),
  list:factory,resolve:resolveFactory,load:loadSerum,
  verify(file,items){
    const comparison=compareMacros(file,items);
    return {...comparison,complete:comparison.expected===8 && comparison.matched===8 && comparison.macroMatch};
  }
};
