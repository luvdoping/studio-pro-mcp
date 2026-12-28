import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { python, runJson } from './audio.js';
const script = fileURLToPath(new URL('../audio/compare.py',import.meta.url));
export async function compareWindows({file,reference,from_seconds=0,reference_seconds=0,seconds=6}) {
  if ([file,reference].some(path=>existsSync(path+'.source.json'))) throw Error('Unverified Windows mix. Use an export.');
  if (!existsSync(python)) throw new Error('Run npm run build:audio first.');
  if (![from_seconds,reference_seconds,seconds].every(Number.isFinite) || Math.min(from_seconds,reference_seconds)<0 || seconds < .5 || seconds > 60)
    throw new Error('Specify two non-negative offsets and 0.5 to 60 seconds.');
  return runJson(python, [script,file,reference,String(from_seconds),String(reference_seconds),String(seconds)],120000);
}
