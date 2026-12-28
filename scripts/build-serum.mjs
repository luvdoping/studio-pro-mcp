import {mkdirSync,readdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const framework=join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319');
const kit=join(process.env['ProgramFiles(x86)'],'Windows Kits','10','UnionMetadata');
const meta=readdirSync(kit).filter(n=>n.startsWith('10.')).sort((a,b)=>b.localeCompare(a,'en',{numeric:true}))
  .map(n=>join(kit,n,'Windows.winmd')).find(p=>existsSync(p));
if(!meta)throw Error('Windows 10/11 SDK metadata not found');
mkdirSync(join(root,'audio','bin'),{recursive:true});
execFileSync(join(framework,'csc.exe'),['/nologo','/utf8output','/target:exe','/platform:x64','/out:audio\\bin\\SerumHelper.exe',
  ...['System.Drawing.dll','System.Windows.Forms.dll','System.Runtime.dll','System.Runtime.WindowsRuntime.dll'].map(n=>'/r:'+join(framework,n)),
  '/r:'+meta,'scripts\\SerumHelper.cs'],{cwd:root,windowsHide:true,stdio:'inherit'});
