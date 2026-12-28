import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';

// Do not resolve until the play request settles, even if the recorder dies.
export async function armedCapture(cmd,args,timeout,play) {
  const child = spawn(cmd,[...args,'--handshake'],{windowsHide:true,stdio:'pipe'});
  let result,stderr='',playError,started;
  const timer = setTimeout(()=>child.kill(),timeout);
  const closed = new Promise((resolve,reject)=>{
    child.once('error',reject);
    child.once('close',resolve);
  });
  child.stderr.on('data',d=>{stderr=(stderr+d).slice(-4096)});
  child.stdin.on('error',()=>{});
  createInterface({input:child.stdout}).on('line',line=>{
    if (line === 'READY' && !started) {
      started = Promise.resolve().then(play).then(()=>child.stdin.end('PLAYING\n')).catch(e=>{
        playError=e;child.kill();
      });
    } else {
      try { result=JSON.parse(line); } catch {}
    }
  });
  try {
    const code = await closed;
    await started;
    if (playError) throw playError;
    if (code!==0 || !started || !result?.file) throw Error(stderr || 'WASAPI capture failed or timed out');
    return result;
  } finally {clearTimeout(timer);}
}
