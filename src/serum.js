import {closeSync,openSync,readSync,readdirSync,readFileSync,existsSync,lstatSync} from 'node:fs';
import {join,basename} from 'node:path';
import {homedir} from 'node:os';
import * as zlib from 'node:zlib';
import {createHash} from 'node:crypto';

const hash = b=>createHash('sha256').update(b).digest('hex');
function header(path) {
  const fd=openSync(path,'r');
  try {
    const prefix=Buffer.alloc(17);
    if(readSync(fd,prefix)!==17 || prefix.toString('ascii',0,9)!=='XferJson\0') return;
    const size=Number(prefix.readBigUInt64LE(9));
    if(size<2 || size>65536) return;
    const body=Buffer.alloc(size);
    if(readSync(fd,body)!==size) return;
    const h=JSON.parse(body);
    if(h.product!=='Serum2'||h.fileType!=='SerumPreset'||typeof h.presetName!=='string') return;
    return {title:h.presetName,author:String(h.presetAuthor??''),tags:Array.isArray(h.tags)?h.tags.filter(x=>typeof x==='string'):[]};
  } finally { closeSync(fd); }
}

export function factory(a={},documents=join(homedir(),'Documents')) {
  const root=join(documents,'Xfer','Serum 2 Presets','Presets','Factory');
  const items=[];
  let skipped=0;
  function walk(dir) {
    for(const f of readdirSync(join(root,dir),{withFileTypes:true})) {
      if(f.isSymbolicLink()) continue;
      const name=join(dir,f.name);
      if(f.isDirectory()) { walk(name); continue; }
      if(!f.isFile()||!/^.+\.serumpreset$/i.test(f.name)) continue;
      const path=join(root,name);
      let h;
      try { h=header(path); } catch { /* unreadable preset */ }
      if(!h) { skipped++; continue; }
      const search=[name,h.title,h.author,...h.tags].join(' ').toLowerCase();
      if((a.filter??'').toLowerCase().split(/\s+/).every(word=>search.includes(word)))
        items.push({name,id:hash(name),...h});
    }
  }
  if(existsSync(root)&&!lstatSync(root).isSymbolicLink()) walk('');
  items.sort((x,y)=>x.name.localeCompare(y.name,'en'));
  const start=a.offset??0;
  return {matched:items.length,skipped,items:items.slice(start,start+(a.limit??80))};
}

export function resolveFactory(name,documents=join(homedir(),'Documents')) {
  if(!name) throw Error('Use exact factory name or id');
  const rows=factory({limit:Infinity},documents).items;
  const matches=rows.filter(x=>[x.name,x.id,x.title,basename(x.name,'.SerumPreset')].includes(name));
  if(matches.length!==1) throw Error('Unknown or ambiguous factory preset. Use id from factory');
  const item=matches[0];
  const path=join(documents,'Xfer','Serum 2 Presets','Presets','Factory',item.name);
  const bytes=readFileSync(path);
  return {...item,path,sha256:hash(bytes),macros:macroMap(bytes)};
}

// Read only the fixed, named macro records in the factory bank. Unknown encodings
// disable verification. Never write the vendor file or unpack embedded samples to disk.
export function macroMap(bytes) {
  try {
    const offset=25+bytes.readUInt32LE(9);
    const data=zlib.zstdDecompressSync(bytes.subarray(offset),{maxOutputLength:16*1024*1024});
    const result=[];
    for (let i=0;i<8;i++) {
      let prefix=Buffer.from('fMacro'+i+'\xa2dname','latin1');
      let at=data.indexOf(prefix);
      const unnamed=at<0;
      if(unnamed){
        prefix=Buffer.from('fMacro'+i+'\xa1','latin1');
        at=data.indexOf(prefix);
      }
      if (at<0 || data.indexOf(prefix,at+1)>=0) continue;
      at+=prefix.length;
      let title='Macro '+(i+1);
      if(!unnamed){
        const code=data[at++];
        const n=code===120?data[at++]:code-96;
        if (!(n>0 && n<=64 && code<=120)) continue;
        title=data.toString('utf8',at,at+n);
        at+=n;
      }
      if (!title.trim() || data.toString('ascii',at,at+12)!=='kplainParams') continue;
      at+=12;
      let value;
      if(data.toString('ascii',at,at+8)==='gdefault') value=0;
      else if(data[at]===161 && data.toString('ascii',at+1,at+13)==='kkParamValue') {
        at+=13;
        if(data[at]===251) value=data.readDoubleBE(at+1);
        if(data[at]===250) value=data.readFloatBE(at+1);
      }
      if(value>=0 && value<=100) result.push({index:i,title,normalized:value/100});
    }
    return result;
  } catch { return []; }
}

export function compareMacros(file,items) {
  const matches=file.macros.filter(m=>items.some(p=>
    (p.page-1)*64+p.knob===442+m.index && p.title===m.title &&
    Math.abs(p.normalized-m.normalized)<0.00001));
  const distinct=new Set(matches.map(m=>m.title).filter(s=>!/^macro\s*\d+$/i.test(s))).size;
  return {matched:matches.length,expected:file.macros.length,
    macroMatch:distinct>=4 && matches.length===file.macros.length};
}
