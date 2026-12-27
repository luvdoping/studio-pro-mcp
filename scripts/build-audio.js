import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const cwd = fileURLToPath(new URL('../audio/', import.meta.url));
function run(cmd, ...args) {
  const r = spawnSync(cmd, args, {cwd, stdio: 'inherit'});
  if (r.error) throw r.error;
  if (r.status !== 0) process.exit(r.status || 1);
}
if (process.platform === 'darwin') run('sh', 'build.sh');
else {
  const win = process.platform === 'win32';
  const exe = fileURLToPath(new URL(win ? '../audio/.venv/Scripts/python.exe' : '../audio/.venv/bin/python',import.meta.url));
  if (!existsSync(exe)) {
    const choices = process.env.PYTHON ? [[process.env.PYTHON]] : win ? [['py','-3'], ['python'], ['python3']] : [['python3'], ['python']];
    const py = choices.find(([cmd,...args]) => spawnSync(cmd,[...args,'-c','import sys; sys.exit(sys.version_info < (3,10))'],{cwd}).status===0);
    if (!py) throw new Error('Python 3.10+ needed. Set PYTHON to the interpreter path.');
    run(...py, '-m', 'venv', '.venv');
  }
  run(exe,'-m','pip','install','-r','requirements.txt');
}
