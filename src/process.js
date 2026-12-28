import { execFileSync } from 'node:child_process';

export function studioPid({win = process.platform === 'win32', exec = execFileSync} = {}) {
  const run = (cmd, args) => exec(cmd, args, {encoding:'utf8', windowsHide:true, timeout:3000, stdio:['ignore','pipe','ignore']});
  try {
    if (!win) return Number(run('pgrep',['-f','/Contents/MacOS/(studioapp|Studio Pro)( |$)']).trim().split('\n')[0]) || null;
    const match = run('tasklist',['/nh','/fo','csv']).match(/^"(?:Studio Pro|Studio One|studioapp)\.exe","(\d+)"/im);
    if (match) return Number(match[1]);
  } catch { /* limited process visibility */ }
  if (win) try {
    return Number(run('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      "Get-Process -Name 'Studio Pro','Studio One','studioapp' -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Id"]).trim()) || null;
  } catch {}
  return null;
}
