// Check tracked content in Git and the complete distribution when unpacked.
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync, readdirSync, lstatSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {strict as assert} from 'node:assert';
const root = fileURLToPath(new URL('../',import.meta.url));
process.chdir(root);
const git = (...args) => execFileSync('git',args,{encoding:'utf8',maxBuffer:8*1024*1024});
const entries = readFileSync('scripts/public-files.txt','utf8').trim().split(/\r?\n/);
assert.deepEqual(entries,[...new Set(entries)].sort(),'Manifest must be sorted and unique.');
const allowed = new Set(entries);
const source = /\.(?:md|js|py|sh|swift|device|xml|plist)$/;
const special = new Set(['scripts/SerumHelper.cs','scripts/build-serum.mjs','scripts/export-mixdown-win.ps1','inspector/build.cmd','inspector/CMakeLists.txt','.gitattributes','.gitignore','.npmrc','LICENSE','package.json','package-lock.json','audio/requirements.txt','scripts/public-files.txt','.github/workflows/offline.yml']);
const rules = [
  /(?:^|[\\/])(?:users|home)[\\/]+[^\s\\/]+[\\/]/im,
  /(?:gh[pousr]_|github_pat_|sk-(?:proj-)?)[A-Za-z0-9_-]{18,}/,
  /-----BEGIN [\w ]*PRIVATE KEY-----/,
  /(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /(?:password|client_secret|api[_-]?key|access[_-]?token|_authToken)["']?\s*[:=]\s*["']?[^\s"']{6,}/i,
  /https?:\/\/[^/\s:]+:[^/\s]+@/,
  /[A-Za-z0-9+._%-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/,
];
const ignore = new Set(['node_modules','audio/.venv','audio/__pycache__','audio/bin','inspector/build']);
function walk(dir='') {
  const paths=[];
  for(const entry of readdirSync(dir || '.',{withFileTypes:true})){
    const path = dir ? dir+'/'+entry.name : entry.name;
    if (entry.isSymbolicLink()) throw new Error('Unapproved symlink');
    if (entry.isDirectory() && ignore.has(path)) continue;
    if (entry.isDirectory()) paths.push(...walk(path)); else paths.push(path);
  }
  return paths;
}
// A commit can remove a credential from the current tree while retaining
// the earlier blob. Check every reachable revision of this branch as well.
function inspectHistory(){
  const revisions=git('rev-list','HEAD').trim().split('\n');
  const seen=new Set();
  for(const revision of revisions){
    const message=git('show','-s','--format=%B',revision);
    if(rules.some(re=>re.test(message))) throw new Error('Review commit message at '+revision);
    const tree=git('ls-tree','-r','-z',revision).split('\0').filter(Boolean);
    for(const entry of tree){
      const m=/^100(?:644|755) blob ([a-f0-9]+)\t([\w./-]+)$/.exec(entry);
      if(!m || !(source.test(m[2]) || special.has(m[2]) || /^inspector\/\w+\.(?:cpp|h)$/.test(m[2])))
        throw new Error('Unexpected historical file at '+revision);
      if(seen.has(m[1])) continue;
      seen.add(m[1]);
      const text=git('cat-file','blob',m[1]);
      if(text.includes('\0') || text.includes('\uFFFD') || rules.some(re=>re.test(text)))
        throw new Error('Review historical blob '+m[1]+' (redacted)');
    }
  }
  console.log('History checked:',revisions.length,'commits,',seen.size,'distinct blobs');
}
const fromGit=existsSync('.git');
const actual=fromGit ? git('ls-files','--cached','-z').split('\0').filter(Boolean) : walk();
if (actual.length!==entries.length || actual.some(f=>!allowed.has(f))) throw new Error('Distribution differs from public-files.txt. Review privately before exporting.');
if (fromGit && git('diff','--name-only','-z').length) throw new Error('Unstaged changes. Review and stage the exact release.');
if (fromGit && git('ls-files','-s').split('\n').some(line=>line && !/^100(?:644|755) /.test(line))) throw new Error('Only regular files may be distributed.');
for (const path of entries) {
  if (!/^[\w./-]+$/.test(path) || path.includes('..') || path.startsWith('/') ||
      !(special.has(path)||source.test(path)||/^inspector\/\w+\.(?:cpp|h)$/.test(path)) ||
      /(?:^|\/)(?:\.git|\.env[^/]*|node_modules|\.venv|MCP-data|[Mm]edia|[Ss]ongs|captures|mailbox|BridgeConfig\.js|McpEditConfig\.js)(\/|$)/i.test(path))
    throw new Error('Disallowed release path');
  const st=lstatSync(path);
  if (!st.isFile() || st.size>1024*1024) throw new Error('Check file type or size');
  const contents=readFileSync(path,'utf8');
  if (contents.includes('\0') || contents.includes('\uFFFD') || rules.some(re=>re.test(contents)))
    throw new Error('Unexpected binary or potentially private text in '+path+' (redacted)');
}
if (readFileSync('.npmrc','utf8').trim()!=='registry=https://registry.npmjs.org/') throw new Error('Unexpected local npm settings');
for(const doc of entries.filter(path=>path.endsWith('.md'))){
  for(const [,target] of readFileSync(doc,'utf8').matchAll(/\]\(([^)]+)\)/g)){
    const path=target.split('#')[0];
    if(path && !path.includes('://') && !existsSync(join(doc,'..',path))) throw new Error('Unresolved link in '+doc);
  }
}
if(fromGit && process.argv.includes('--history')){
  if(git('rev-parse','--is-shallow-repository').trim()!=='false') throw new Error('Fetch complete history first.');
  inspectHistory();
}
execFileSync(process.execPath,['scripts/catalog.js','--check'],{stdio:'inherit'});
console.log('Public files checked:',entries.length,fromGit?'(Git index and working tree)':'(unpacked source)');
