import {readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {access} from '../src/modes.js';
import {version} from '../src/version.js';

const client=new Client({name:'catalog',version});
const path=fileURLToPath(new URL('../docs/TOOLS.md',import.meta.url));
try {
  await client.connect(new StdioClientTransport({command:process.execPath,
    args:[fileURLToPath(new URL('../src/server.js',import.meta.url))],
    env:{...process.env,STUDIO_MCP_MODE:'full',STUDIO_ONE_MCP_MIDI_PORT:''}}));
  const tools=(await client.listTools()).tools.sort((a,b)=>a.name.localeCompare(b.name,'en'));
  const lines=['# Tool directory','',version+' · '+tools.length+' MCP tools · [Quick start](../README.md) · [На русском](../README.ru.md)','',
    'Generated from the running server with ' + String.fromCharCode(96)+'npm run catalog'+String.fromCharCode(96)+'. Use the MCP schema for exact input types. Availability also depends on the device, active document and audio setup.',''];
  const count={};
  for (const [mode,title] of [['read','Read · default'],['review','Review · adds one guarded tool'],['full','Full · adds direct operations']]) {
    const group=tools.filter(t=>access(t.name)===mode);
    count[mode]=group.length;
    lines.push('## '+title+' ('+group.length+')','');
    for (const t of group) {
      const fields=Object.keys(t.inputSchema.properties||{}).map(name=>name+((t.inputSchema.required||[]).includes(name)?'':'?'));
      const quote=String.fromCharCode(96);
      lines.push('### '+quote+t.name+quote,'');
      if(fields.length) lines.push(quote+fields.join(', ')+quote,'');
      lines.push(t.description,'');
    }
  }
  const doc=lines.join('\n');
  if (process.argv.includes('--check')) {
    if (doc!==readFileSync(path,'utf8').replace(/\r\n/g,'\n')) throw new Error('Refresh docs with npm run catalog');
  } else writeFileSync(path,doc);
  console.log('Tools by minimum access level', count, 'total',tools.length);
} finally { await client.close(); }
