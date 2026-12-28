// Finding songs on disk.
import { readdirSync, statSync, existsSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { songRoots } from './paths.js';

const fold=s=>s.normalize('NFC').toLowerCase();
function* folders(root){
  let entries;
  try { entries=readdirSync(root,{withFileTypes:true}); } catch {return;}
  for(const d of entries){
    if(!d.isDirectory()||d.isSymbolicLink()||/^(History|Media|Bounces|Cache|Mixdown)$/i.test(d.name)) continue;
    const path=join(root,d.name);
    yield {name:d.name,path};
    yield* folders(path);
  }
}
export function listSongs({ query, limit = 50 } = {}) {
  const out = [];
  for (const root of songRoots()) {
    for (const dir of folders(root)) {
      const folder = dir.path;
      let files;
      try {
        files = readdirSync(folder).filter((f) => f.endsWith('.song'));
      } catch {
        continue;
      }
      const history = join(folder, 'History');
      const autosaves = existsSync(history) ? readdirSync(history)
            .filter((h) => h.endsWith('.song'))
            .sort((a, b) => statSync(join(history, a)).mtimeMs - statSync(join(history, b)).mtimeMs)
        : [];
      // A song that was never saved by hand only exists as History autosaves.
      if (!files.length && autosaves.length) {
        if (query && !fold(dir.name).includes(fold(query))) continue;
        const path = join(history, autosaves[autosaves.length - 1]);
        out.push({ title: dir.name, path, modified: statSync(path).mtime.toISOString(), autosaves: autosaves.length, unsaved: true });
        continue;
      }
      for (const f of files) {
        const path = join(folder, f);
        const title = basename(f, '.song');
        if (query && !fold(title).includes(fold(query))) continue;
        out.push({ title, path, modified: statSync(path).mtime.toISOString(), autosaves: autosaves.length });
      }
    }
  }
  return out.sort((a, b) => b.modified.localeCompare(a.modified)).slice(0, limit);
}

export function songFolder(path) {
  const d = dirname(path);
  return basename(d) === 'History' ? dirname(d) : d;
}

// Returns { path, otherMatches }. An exact title wins; otherwise the most
// recently modified match (listSongs is newest-first), naming the others so the
// caller can tell the user which song was picked.
export function resolveSong(song) {
  if (song.endsWith('.song') && existsSync(song)) return { path: song, otherMatches: [] };
  const hits = listSongs({ query: song, limit: Infinity });
  if (!hits.length) throw new Error(`No song matching "${song}". Use song_list to see titles, or pass a full .song path.`);
  const matches=hits.filter(h=>fold(h.title)===fold(song));
  if(matches.length>1) throw Error('Ambiguous title. Pass full path: '+JSON.stringify(matches.map(h=>h.path)));
  const exact=matches[0];
  const pick = exact || hits[0];
  return { path: pick.path, otherMatches: exact ? [] : hits.slice(1).map((h) => h.title) };
}
