import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,existsSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compareWindows} from '../src/compare.js';
import {python} from '../src/audio.js';

function signal(path, amplitude, polarity=1, channels=2){
  const sr=48000, bytes=channels*2, length=sr*bytes, buf=Buffer.alloc(44+length);
  buf.write('RIFF'); buf.writeUInt32LE(36+length,4); buf.write('WAVEfmt ',8);
  buf.writeUInt32LE(16,16); buf.writeUInt16LE(1,20); buf.writeUInt16LE(channels,22);
  buf.writeUInt32LE(sr,24); buf.writeUInt32LE(sr*bytes,28); buf.writeUInt16LE(bytes,32);
  buf.writeUInt16LE(16,34); buf.write('data',36); buf.writeUInt32LE(length,40);
  for (let i=0;i<sr;i++) {
    const value=i<sr/4 ? 0 : Math.round(amplitude*Math.sin(2*Math.PI*750*i/sr));
    buf.writeInt16LE(value,44+bytes*i);
    if (channels===2) buf.writeInt16LE(value*polarity,46+bytes*i);
  }
  writeFileSync(path,buf);
  return path;
}
test('real WAV comparison measures gain and cancellation without local metadata', {skip:!existsSync(python)},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'two wav-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=signal(join(dir,'private.wav'),16000);
  const reference=signal(join(dir,'other.wav'),8000,-1);
  const opts={file,reference,seconds:.5,from_seconds:.25,reference_seconds:.5};
  const res=await compareWindows(opts);
  assert.ok(Math.abs(res.mixMinusReferenceLu-6.02)<.02);
  assert.ok(Math.abs(res.monitorTrimDb.mix+6.02)<.02);
  assert.equal(res.monitorTrimDb.reference,0);
  assert.equal(res.mix.midrange250to2000.pure,'mid');
  assert.equal(res.mix.stereo.correlation,1);
  assert.equal(res.reference.stereo.correlation,-1);
  assert.equal(res.reference.bands['500-1000'].pure,'side');
  assert.equal(res.reference.stereo.monoDeltaDb,null);
  assert.equal(Object.keys(res.bandDeltas).length,9);
  assert.doesNotMatch(JSON.stringify(res),/private\.wav|other\.wav|two wav/);
  const mono=signal(join(dir,'mono.wav'),8000,1,1);
  assert.equal((await compareWindows({...opts,file:mono})).mix.channels,1);
  assert.equal(readdirSync(dir).length,3);
  await assert.rejects(compareWindows({...opts,seconds:0}), /0.5/);
  await assert.rejects(compareWindows({...opts,seconds:1}), /exceeds WAV length/);
  await assert.rejects(compareWindows({...opts,file:signal(join(dir,'silent.wav'),0)}),/Near-silent/);
});
