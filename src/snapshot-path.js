import {createHash, randomUUID} from 'node:crypto';
import {writeFileSync, renameSync, rmSync} from 'node:fs';

// Slug for humans, suffix for case-insensitive filesystems, slashes, equal titles.
export function safe(name, scope='') {
  const hint = [...String(name).normalize('NFC').replace(/[^\p{L}\p{N}_-]+/gu,'-')].slice(0,30).join('');
  const key = createHash('sha256').update(JSON.stringify([name,scope])).digest('hex').slice(0,20);
  return 's-' + hint + '-' + key;
}

export function atomicSave(path, json) {
  const tmp = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(tmp,json,{flag:'wx', mode:0o600});
    renameSync(tmp,path);
  } finally { rmSync(tmp,{force:true}); }
}
