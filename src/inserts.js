import {readFileSync,readdirSync,statSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {studioOneProfiles} from './paths.js';
import {parseXml,kids,child,byXid} from './xml.js';
import {addPlugin} from './tracks.js';

let cached;
export function catalog(profile=studioOneProfiles()[0]) {
  if (!profile) return [];
  const root=join(profile,'x64');
  if (!existsSync(root)) return [];
  const file=readdirSync(root).filter(n=>/^Plugins-.*\.settings$/i.test(n)).map(n=>join(root,n))
    .sort((a,b)=>statSync(b).mtimeMs-statSync(a).mtimeMs)[0];
  if (!file) return [];
  const key=file+statSync(file).mtimeMs;
  if (cached?.key===key) return cached.rows;
  const rows=[];
  for(const section of kids(parseXml(readFileSync(file,'utf8')),'Section')){
    const attrs=child(section,'Attributes');
    const vendor=child(attrs,'Version')?.attrs.vendor || 'unknown';
    for(const entry of kids(byXid(attrs,'Classes'),'ClassDescription')){
      const {category,name,classID,subCategory=''}=entry.attrs;
      if(category!=='AudioEffect' || !name) continue;
      const path=section.attrs.path || '';
      const format=/\.vst3$/i.test(path)||/^VST3\//.test(subCategory)?'VST3':
        /\.dll$/i.test(path)?'VST2':/Native/.test(subCategory)?'Native':/\.clap$/i.test(path)?'CLAP':'unknown';
      rows.push({name,vendor,format,classID});
    }
  }
  cached={key,rows};
  return rows;
}

export async function searchEffects(call,{vendor='',format,filter='',limit=100},rows=catalog()){
  const names=new Set((await call('plugins',{kind:'effect'})).plugins);
  const match=(s,q)=>s.toLowerCase().includes(q.toLowerCase());
  const hits=rows.filter(p=>names.has(p.name)&&match(p.name,filter)&&match(p.vendor,vendor)&&(!format||p.format===format));
  return {total:hits.length,results:hits.slice(0,limit)};
}

export async function rack(call,channel) {
  const rows=await call('inserts',{channel});
  if(rows.length!==1) throw Error('Expected exactly one rack');
  return rows[0];
}

export async function checkedBypass(call,{channel,slot,bypassed,expected}) {
  const read=async()=>{
    const r=await rack(call,channel);
    if(slot==='all') return r.bypassAll;
    const item=r.inserts.find(i=>i.slot===slot);
    if(!item || (expected && item.name!==expected)) throw Error('Slot absent or changed');
    return item.bypassed;
  };
  const before=await read();
  if(before!==bypassed) await call('setInsertBypass',{channel,slot,bypassed});
  const after=await read();
  if(after!==bypassed) throw Error('Bypass not confirmed by rack');
  return {channel,slot,before,after};
}

export async function appendChain(call,{channel,plugins,preview=true},rows=catalog(),add=addPlugin) {
  const names=new Set((await call('plugins',{kind:'effect'})).plugins);
  for(const name of plugins){
    if (!names.has(name)) throw Error('Missing effect: '+name);
    const variants=rows.filter(p=>p.name===name);
    if(new Set(variants.map(p=>p.format+'/'+p.classID)).size!==1)
      throw Error('Missing or ambiguous format/class for '+name+'. Studio Pro inserts by name only.');
  }
  const original=(await rack(call,channel)).inserts;
  if(original.length+plugins.length>16) throw Error('Surface capacity exceeded');
  if(preview) return {preview,channel,original,plugins};
  const applied=[];
  const signature=xs=>JSON.stringify(xs.map(i=>[i.slot,i.name,i.bypassed]));
  let previous=original;
  try {
    for(const plugin of plugins){
      if(signature((await rack(call,channel)).inserts)!==signature(previous)) throw Error('Rack changed');
      await add(call,{channel,plugin});
      const next=(await rack(call,channel)).inserts;
      if(next.length!==previous.length+1 || next.at(-1)?.name!==plugin ||
        signature(next.slice(0,-1))!==signature(previous)) throw Error('Unexpected slot after '+plugin);
      applied.push(next.at(-1));
      previous=next;
    }
  } catch(e) {throw Error(e.message+'; verified additions: '+JSON.stringify(applied)+'. Inspect rack; no blind Undo.');}
  return {channel,applied};
}
