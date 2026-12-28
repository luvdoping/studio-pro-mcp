#!/usr/bin/env node
// fender-studio-mcp: MCP server for Fender Studio Pro (formerly PreSonus Studio One).
//
// Two kinds of tools:
//  - song_*  read .song files from disk. Always available; reflect the last save.
//  - live_*  talk to a running Studio One through the MCP Bridge device.
import { readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { readSong, summarizeSong } from './song.js';
import { fileURLToPath } from 'node:url';
import { listSongs, resolveSong, songFolder } from './library.js';
import {preset} from './presets.js';
import { bridgeStatus, call } from './bridge.js';
import { midiPort, openEarly } from './midi.js';
import { pluginParamNames } from './plugins.js';
import { arranger, listMacros, runMacro } from './arranger.js';
import { tempo } from './tempo.js';
import { trackEdit, addBus, trackTask, addInstrumentTrack, addPlugin, addFxSend, addTrack, trackState, MEDIA_TYPE } from './tracks.js';
import { undoRedo } from './settle.js';
import { liveEvents } from './events.js';
import { timeSignature } from './signatures.js';
import { writeAutomation } from './automation.js';
import { toSeconds } from './time.js';
import { liveChanges } from './changes.js';
import { recordSetup } from './record.js';
import { snapshot } from './snapshots.js';
import { mixSnapshot } from './mixsnap.js';
import { bounce } from './bounce.js';
import { diffSongs } from './diff.js';
import { gridBeats } from './grid.js';
import { GROOVE_PRESET_NAMES, applyGrooveToOps, inferCreatePartBounds, resolveGrooveConfig } from './groove.js';
import { allowed, access, parseMode } from './modes.js';
import { demo, liveAudit } from './mix-audit.js';
import {sessionCheck} from './session-check.js';
import { makeReview } from './review.js';
import { collectMeters } from './meters.js';
import { compareWindows } from './compare.js';
import { version } from './version.js';
import { capture, analyze, audioCapabilities, analyzeTrack, latestMixdown } from './audio.js';
import { exportMixdown } from './export.js';
import { mixdownVersions } from './versions.js';
import { scanPluginKnobs, setPluginKnobs } from './knobs.js';
import { writePluginAutomation } from './plugin-automation.js';
import { show, SHOW_ACTIONS } from './show.js';
import { panner } from './panner.js';

const json = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 1) }] });
const fail = (message) => ({ content: [{ type: 'text', text: message }], isError: true });
// Checked on Studio Pro 8.2.2: a third-party plug-in's Device answers findParameter
// to no name (UI titles, indexes, numeric or prefixed ids), and nothing lists them.
const THIRD_PARTY_NOTE =
  'Discovery by internal name covers PreSonus. Explicit VST3 IDs depend on host and vendor. Try live_plugin_knobs_scan in full mode for mapped controls. For PreSonus plug-ins, use the internal names live_plugin_params lists (e.g. "lowcut.lcfreq"), not the titles shown in the UI';
const guard = (fn) => async (args) => {
  try {
    return json(await fn(args));
  } catch (e) {
    return fail(String(e.message || e));
  }
};

// ---- server ---------------------------------------------------------------------

const mode = parseMode(process.env.STUDIO_MCP_MODE);
const server = new McpServer({ name: 'studio-pro-mcp', version });
const catalog = [];
function tool(name, description, schema, run) {
  const enabled = allowed(name,mode);
  catalog.push({name,enabled,access:access(name)});
  if (enabled) server.tool(name,description,schema,run);
}
tool('studio_guide','Start here. Local features, enabled tools, how to get updates and limitations. Does not read the open song.',
  {show_all:z.boolean().optional(), language:z.enum(['ru','en']).optional()},
  guard(({show_all=false,language='en'})=>({
    version,mode, enabled:catalog.filter(t=>t.enabled).length,
    tools:catalog.filter(t=>t.enabled || show_all),
    firstSteps:language==='ru' ? ['studio_demo для тренировки','live_session_check для проверки сеанса','live_mix_audit для проверки маршрутов','audio_compare_windows для A/B двух WAV'] :
      ['Try studio_demo offline','Check live_session_check','Inspect live_mix_audit','Compare two WAVs with audio_compare_windows'],
    limits:language==='ru' ? 'Проверка маршрутов не слушает звук. Для ASIO используй Inspector в full или экспорт WAV. В режиме full прямые команды меняют проект без предпросмотра.' :
      'Routing metadata is not an audio measurement. Use Inspector in full mode or exported WAVs for ASIO. Full mode includes direct editing without preview.',
    project:'https://github.com/luvdoping/studio-pro-mcp',
    updates:language==='ru' ? 'Планы в ROADMAP.md, изменения в CHANGELOG.md. Следи за Releases на GitHub. Автообновления нет.' :
      'See ROADMAP.md and CHANGELOG.md. Watch GitHub Releases. Updates are manual.',
  })));
tool('studio_demo','Run an offline routing example on four synthetic channels. No song or host access.',{},guard(demo));
tool('live_session_check','Check transport, bridge capabilities, armed tracks, automation, Inspector slots and resident heartbeat without audio or project names. Indexes only. No edits.',{},
  guard(()=>withMailbox(()=>sessionCheck(call,bridgeStatus)).catch(() => ({
    connected:null,issues:['session_check_failed'],next:'Repeat live_status and check the active document.'
  }))));
tool('live_mix_audit','Inspect the open mixer for active parallel routes, cycles, duplicate labels, long insert chains, solos, armed tracks and writing automation. No edits. Index-only by default.',
  {include_names:z.boolean().optional()}, guard(a=>withMailbox(()=>liveAudit(call,{includeNames:a.include_names===true}))));
const review = makeReview(call,bridgeStatus);
tool('live_mixer_review','Two-step single channel edit. Read live_channels first. Send preview=true with selector, field, value. Show the plan, wait for user approval, then send only confirm=true and ticket within 90s in this connection. Linear volume, normalized pan, binary mute and solo.',
  {selector:z.object({label:z.string().min(1),index:z.number().int().nonnegative(),kind:z.string()}).strict().optional(),
   field:z.enum(['volume','pan','mute','solo']).optional(),value:z.number().finite().optional(),
   preview:z.boolean().optional(),confirm:z.boolean().optional(),ticket:z.string().optional()},guard(a=>withMailbox(()=>review(a))));
tool('audio_compare_windows','Compare equal length excerpts of two local mono/stereo WAVs. Nine bands, side/mid, mono loss, correlation, LUFS and suggested non-boosting A/B trims. No audio or file paths in results.',
  {file:z.string().min(1),reference:z.string().min(1),from_seconds:z.number().nonnegative().optional(),
   reference_seconds:z.number().nonnegative().optional(),seconds:z.number().min(.5).max(60).optional()},guard(compareWindows));




import {searchEffects,appendChain,checkedBypass,rack} from './inserts.js';
import {withMailbox} from './bridge.js';
import {workflows,windows} from './workflow-api.js';
import {describeChannels,resolveChannel} from './channels.js';

import {auditRack} from './mix-review.js';
import {inspectorTools,points} from './inspector.js';
import {chainAudit} from './chain.js';
import {vocalAnalyze, VOCAL_CHECKS} from './vocal.js';
const reads = new Set(('vocal_analyze audio_detect_key audio_detect_chords audio_detect_notes audio_harmonic_audit inspector_preflight inspector_status inspector_list inspector_analyze inspector_compare audio_mixdown_versions live_routing live_search_effects live_check_slot audio_mixdown live_status live_channels live_song live_tracks live_notes live_markers live_meters live_inserts live_plugins live_sends live_plugin_params live_plugin_knobs_scan live_list_commands live_macros live_changes audio_capabilities').split(' '));
const indexed = new Set(('live_plugin_preset inspector_bind live_check_slot live_set_channel live_set_automation live_inserts live_sends live_set_send live_bypass_insert live_plugin_params live_plugin_knobs_scan live_plugin_knob live_plugin_automation live_set_plugin_param live_plugin_snapshot live_write_automation').split(' '));
const selector = z.object({label:z.string().min(1),index:z.number().int().min(0).optional(),
  kind:z.enum(['track','bus','fx','main','unknown']).optional()}).strict();

async function checkedHistory(op,args) {
  const result = await undoRedo(call,op,args);
  if (!(result?.done > 0)) throw new Error(op+' refused (done=0)');
  return result;
}

function needsConfirm(name,a) {
  if (reads.has(name) || name.startsWith('song_')) return false;
  switch(name) {
    case 'live_plugin_preset': return a.action==='save' || a.preview===false;
    case 'live_command': case 'live_run_macro': return !a.check_only;
    case 'live_route_plan': case 'live_gain_plan':
    case 'live_chain_audit': case 'inspector_bind': case 'live_append_chain': case 'live_plugin_knob': case 'live_plugin_automation': return a.preview === false;
    case 'live_transport': return a.action !== 'stop';
    case 'live_events': case 'live_takes': return !!a.action && a.action !== 'list';
    case 'live_mix_snapshot': return a.action==='save' || (a.action==='restore' && a.preview!==true);
    case 'live_plugin_snapshot': return a.action !== 'list';
    case 'live_time_signature': case 'live_tempo': return a.action !== 'at';
    case 'live_arranger': return a.action !== 'sections';
    case 'live_panner': return a.value !== undefined || a.normalized !== undefined || a.text !== undefined;
    case 'audio_analyze': return a.plot === true;
    case 'audio_latest_mixdown': return a.saveVersion === true;
    case 'live_record_setup': return Object.keys(a).some(k => k !== 'confirm');
    default: return true;
  }
}

function validateNotes(ops) {
  if (!ops.length) throw Error('Empty MIDI batch');
  for (const [index,o] of ops.entries()) {
    const f = o.filter;
    const validFilter = !f || (f.from == null || f.to == null || f.from < f.to);
    const valid = {
      transpose: () => Number.isInteger(o.semitones),
      velocity: () => (o.set == null) !== (o.add == null) && (o.set == null || (o.set >= 1 && o.set <= 127)),
      move: () => Number.isFinite(o.beats),
      length: () => (o.set == null) !== (o.scale == null) && (o.set ?? o.scale) > 0,
      quantize: () => gridBeats(o.grid) > 0,
      delete: () => f && (f.pitch != null || f.pitches?.length || f.from != null || f.to != null),
      add: () => o.notes?.length > 0,
    };
    if (!validFilter || !valid[o.op]()) throw Error('Invalid MIDI operation '+(index+1)+' ('+o.op+')');
  }
}

// Factory loading waits on a desktop helper between mailbox transactions.
// Keep all operations that could steal its Control Link focus sequential.
let focusQueue=Promise.resolve();
function serializeFocus(handler) {
  return args => {
    const next=focusQueue.then(()=>handler(args));
    focusQueue=next.catch(()=>{});
    return next;
  };
}

function register(name,description,schema,handler) {
  if (name==='inspector_analyze') schema.confirm=z.boolean().optional();
  if (!reads.has(name) && !name.startsWith('song_') && !schema.confirm)
    schema.confirm = z.boolean().optional().describe('Require explicit user confirmation before changes');
  if (indexed.has(name)) {
    const union = z.union([z.string().min(1),selector]);
    schema.channel = schema.channel.isOptional() ? union.optional() : union;
  }
  const dispatch = async (args) => {
    if (mode!=='full' && name==='audio_analyze') args={...args,plot:false};
    if (mode!=='full' && name==='live_inserts' && args.settings) return fail('Editor scans require full mode.');
    if (name==='inspector_analyze' && args.mode==='capture' && args.confirm!==true)
      return fail('Saving audio requires confirm=true');
    if (name==='audio_analyze') args={...args,plot:args.plot===true};
    if (name==='live_mix_snapshot' && args.action==='restore' && args.preview!==true &&
        (args.preview!==false || !args.planId)) return fail('Restore needs preview=true first, then preview=false, planId and confirm=true');
    if (needsConfirm(name,args) && args.confirm !== true) return fail('Requires confirm=true: '+name);
    const {confirm,...a} = args;
    if (['live_chain_audit','live_mix_snapshot','live_plugin_preset','inspector_bind','live_route_plan','live_gain_plan','live_plugin_knob','live_plugin_automation'].includes(name)) a.confirm=confirm;
    if (a.from_seconds !== undefined && a.from_bars !== undefined) return fail('Specify one start position');
    if (a.position_seconds !== undefined && a.position_bars !== undefined) return fail('Specify one position');
    if (name === 'live_set_loop' && typeof a.start === 'number' && typeof a.end === 'number' && a.end <= a.start)
      return fail('Loop end must be after start');
    // Factory loading releases the mailbox between short bridge transactions.
    if (name==='live_plugin_preset' && a.action==='factory_load') return handler(a);
    const offlineVocal = name === 'vocal_analyze' && !!a.file && (a.doubles || []).every((d) => existsSync(d));
    if (offlineVocal || harmonicTools.includes(name) || (name.startsWith('inspector_') && name !== 'inspector_bind') || name.startsWith('song_') || name === 'audio_mixdown' || name === 'audio_latest_mixdown' || name === 'audio_export_mixdown' || name === 'audio_mixdown_versions' || name === 'audio_capabilities' || name === 'audio_analyze') return handler(a);
    try {
      return await withMailbox(async () => {
        if (name!=='live_chain_audit' && schema.channel && a.channel !== undefined) {
          const {hit,duplicate} = resolveChannel(await call('channels'),a.channel);
          a.channel = indexed.has(name) && (duplicate || typeof a.channel === 'object') ? hit.selector : hit.label;
        }
        if (name === 'live_set_channel') {
          const valid = a.field === 'volume' ? a.value >= 0 && a.value <= 10**0.5 :
            a.field === 'pan' ? a.value >= 0 && a.value <= 1 : [0,1].includes(a.value);
          if (!valid) return fail('Invalid channel value');
        }
        return handler(a);
      });
    } catch (e) { return fail(e.message); }
  };
  const usesFocus = ['live_chain_audit','live_plugin_preset','live_plugin_knobs_scan','live_plugin_knob',
    'live_plugin_automation','live_inserts','inspector_bind'].includes(name);
  tool(name,description,schema,usesFocus ? serializeFocus(dispatch) : dispatch);
}

register(
  'song_list',
  'List Studio One songs on disk (newest first), from ~/Documents/Studio One/Songs or $STUDIO_ONE_SONGS.',
  { query: z.string().optional().describe('Case-insensitive substring of the song title'), limit: z.number().int().optional() },
  guard((a) => listSongs(a)),
);

register(
  'song_read',
  "Read a Studio One song from its .song file: tempo, time signature, markers, arranger sections, tracks with takes/clips (bar, beat and seconds) and instrument notes, mixer channels with volume/pan/mute/solo, automation mode and plug-in inserts (with each plug-in's saved settings in its own units, for PreSonus plug-ins), automation envelopes that have points, the song notes and channel notes, and media files. Reflects the last save, not unsaved edits. Notes, settings and envelope points are in detail=full.",
  {
    song: z.string().describe('Song title, part of one (newest match wins), or absolute path to a .song file'),
    detail: z.enum(['summary', 'full']).optional().describe('summary (default): one line per track. full: every take and clip.'),
    track: z.string().optional().describe('With detail=full, only include tracks whose name contains this'),
  },
  guard(({ song, detail = 'summary', track }) => {
    const { path, otherMatches } = resolveSong(song);
    const s = readSong(path);
    const out = detail === 'summary' ? summarizeSong(s) : s;
    if (detail !== 'summary' && track) out.tracks = out.tracks.filter((t) => t.name.toLowerCase().includes(track.toLowerCase()));
    if (otherMatches.length) out.otherMatches = otherMatches; // picked the newest; these also matched
    return out;
  }),
);

register(
  'song_history',
  "List a song's autosaves and backups in its History folder (newest first). Each path can be passed to song_read to compare versions.",
  { song: z.string().describe('Song title or .song path') },
  guard(({ song }) => {
    const history = join(songFolder(resolveSong(song).path), 'History');
    if (!existsSync(history)) return [];
    return readdirSync(history)
      .filter((f) => f.endsWith('.song'))
      .map((f) => ({ file: join(history, f), modified: statSync(join(history, f)).mtime.toISOString() }))
      .sort((a, b) => b.modified.localeCompare(a.modified));
  }),
);

register(
  'song_diff',
  "What changed between two saves of a song: tempo, meter, markers, sections, tracks (added, removed, renamed, active take, events, notes), mixer (level, pan, mute, solo, automation mode, output, plug-ins and their saved settings) and automation envelopes. Compares `song` with `against` (default: the newest autosave in the song's History folder), older to newer by file time, so by default it answers \"what have I changed since I saved?\" (or, if the save is newer, since the last autosave). Both take a title or a .song path; paths from song_history work.",
  { song: z.string(), against: z.string().optional() },
  guard(({ song, against }) => {
    const main = resolveSong(song).path;
    let other;
    if (against) other = resolveSong(against).path;
    else {
      const history = join(songFolder(main), 'History');
      const saves = existsSync(history)
        ? readdirSync(history).filter((f) => f.endsWith('.song')).map((f) => join(history, f)).filter((p) => p !== main).sort((x, y) => statSync(y).mtimeMs - statSync(x).mtimeMs)
        : [];
      if (!saves.length) throw new Error(`no autosaves to compare ${song} against; pass against`);
      other = saves[0];
    }
    const [from, to] = statSync(other).mtimeMs <= statSync(main).mtimeMs ? [other, main] : [main, other];
    const changes = diffSongs(readSong(from), readSong(to));
    return { from, to, changes: changes.length, diff: changes };
  }),
);

register(
  'live_status',
  'Is a running Studio One reachable through the MCP Bridge device? Explains how to fix it if not.',
  {},
  guard(async () => {
    const s = bridgeStatus();
    if (!s.loaded) return { connected: false, ...s };
    try {
      const ping = await call('ping', {}, { timeoutMs: 2500 });
      return { connected: true, midiPort: midiPort(), ping, ...s };
    } catch (e) {
      return { connected: false, error: e.message, ...s };
    }
  }),
);

register(
  'live_channels',
  'List the mixer channels of the song open in Studio One right now, with live volume, pan, mute, solo, record-arm, input monitoring, automation mode, and routing (input and output names; read-only).',
  {},
  guard(async () => describeChannels(await call('channels'))),
);

register(
  'live_set_channel',
  'Change one mixer channel in the running Studio One. volume is a LINEAR GAIN, not a 0..1 fader position: 1 = 0 dB, 0.5 ≈ -6 dB, 0.316 ≈ -10 dB, 2 ≈ +6 dB, 3.162 = +10 dB, 0 = silence (gain = 10^(dB/20); measured on Studio Pro 8.1.2). pan is 0..1 with 0.5 = centre. mute, solo, recordArmed and monitor are 0 or 1. Returns before/after, and for volume and pan also the value as Studio One displays it (e.g. "-6.0 dB"): check that to confirm the level.',
  {
    channel: z.string().describe('Exact channel label as shown in the console'),
    field: z.enum(['volume', 'pan', 'mute', 'solo', 'recordArmed', 'monitor']),
    value: z.number().describe('volume: linear gain (1 = 0 dB, 0.5 ≈ -6 dB). pan: 0..1, 0.5 = centre. Others: 0 or 1.'),
  },
  guard((a) => call('setChannel', a)),
);

register(
  'live_set_automation',
  "Set a mixer channel's automation mode in the running Studio One: off, read, touch, latch or write (live_channels shows each channel's mode). Touch, latch and write record fader and plug-in moves as automation while the song plays. Returns before/after.",
  { channel: z.string(), mode: z.enum(['off', 'read', 'touch', 'latch', 'write']) },
  guard((a) => call('setAutomation', a)),
);

register(
  'live_song',
  'The song open in Studio One right now: title, transport (playing, recording, loop, position, tempo, loop range, precount, preroll), track count and selected tracks. Unlike song_read this includes unsaved changes.',
  {},
  guard(async () => {
    const song = await call('song');
    return { ...song, file: song.fileUrl ? fileURLToPath(song.fileUrl) : null };
  }),
);

register(
  'live_tracks',
  'Tracks of the song open in Studio One right now, with media type, colour, mixer channel, number of takes, selection, and (by default) their events: name, start/end/length in seconds, muted.',
  {
    name: z.string().optional().describe('Only tracks whose name contains this'),
    events: z.boolean().optional().describe('Include events (default true)'),
    max_events: z.number().int().optional().describe('Per track (default 50)'),
  },
  guard(({ name, events, max_events }) => call('tracks', { name, events, maxEvents: max_events })),
);

// Studio One's default note names: middle C (MIDI 60) is C3.
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const noteName = (p) => `${NOTE_NAMES[p % 12]}${Math.floor(p / 12) - 2}`;

register(
  'live_notes',
  "Notes in an instrument track's parts in the running Studio One, unsaved edits included: pitch (MIDI number and name, middle C = C3 as Studio One shows it by default), velocity 0-127, start/end/length in seconds, and start in quarter-note beats. Read-only.",
  { track: z.string().describe('Exact track name'), max_notes: z.number().int().optional().describe('Default 500') },
  guard(async ({ track, max_notes }) => {
    const r = await call('notes', { track, maxNotes: max_notes });
    for (const p of r.parts) for (const n of p.notes) if (typeof n.pitch === 'number') n.note = noteName(n.pitch);
    return r;
  }),
);

const NOTE_FILTER = z
  .object({
    pitch: z.number().int().min(0).max(127).optional(),
    pitches: z.array(z.number().int().min(0).max(127)).nonempty().optional(),
    from: z.number().optional().describe('Start beat, inclusive'),
    to: z.number().optional().describe('Start beat, exclusive'),
  })
  .optional()
  .describe('Which notes (default: all). Beats as live_notes reports them.');

const createPartSchema = z.object({
  start: z.union([z.number().nonnegative(), z.string().regex(/^\d+(\.\d+){0,3}$/)]).describe('Part start in seconds or bars (e.g. "13.1.1.0")'),
  end: z.union([z.number().positive(), z.string().regex(/^\d+(\.\d+){0,3}$/)]).optional().describe('Part end in seconds or bars'),
  lengthBars: z.number().int().positive().optional().describe('Part length in bars (integer >= 1)'),
  lengthBeats: z.number().positive().optional().describe('Part length in quarter-note beats'),
}).strict();

const grooveSchema = z.object({
  preset: z.enum(GROOVE_PRESET_NAMES).optional().describe('Microgroove preset: serum_pluck, laid_back_chords, melody_human, tight_bass, live_drums, or off'),
  swingMs: z.number().min(-60).max(60).optional().describe('Delay weak 8th/16th off-beats in ms (e.g. 10..30)'),
  swingGrid: z.enum(['8th', '16th']).optional().describe('Subdivision grid for swing (default depends on preset)'),
  laybackMs: z.number().min(-40).max(60).optional().describe('Pull back strong accents/backbeats in ms (e.g. 12..25)'),
  strumMs: z.number().min(0).max(60).optional().describe('Spread simultaneous chord notes in ms (e.g. 8..18)'),
  strumDir: z.enum(['up', 'down', 'alternate']).optional().describe('Chord strum direction'),
  timingJitterMs: z.number().min(0).max(30).optional().describe('Human timing jitter +-ms (bar downbeats never pulled negative)'),
  velocityJitter: z.number().min(0).max(40).optional().describe('Human velocity jitter +-amount'),
  weakBeatVelScale: z.number().min(0.3).max(1.2).optional().describe('Velocity multiplier for weak off-beat subdivisions'),
  lengthJitterPct: z.number().min(0).max(40).optional().describe('Note length variation percentage +-pct'),
  seed: z.union([z.number().int(), z.string().min(1)]).optional().describe('Deterministic PRNG seed for repeatable humanization'),
}).strict();

register(
  'live_edit_notes',
  "Edit the notes of an instrument track's parts in the running Studio One, through the MCP Edit task (installed with the device). When writing melodies, chords, or plucks for Serum 2 and other synths, pass groove (e.g. \"serum_pluck\", \"laid_back_chords\", \"melody_human\", \"tight_bass\", \"live_drums\") along with dynamic velocity curves (accents 95-118, main phrases 72-92) and quiet ghost notes (velocity 32-55) instead of a flat quantized grid. Pass createPart {start, end | lengthBars | lengthBeats} to insert an empty instrument part from scratch first (with optional ops to populate it immediately in one call). Operations run in order: transpose {semitones}, velocity {set 1-127 | add}, move {beats}, length {set beats | scale}, quantize {grid like 1/16, 1/8T (triplet) or 1/8. (dotted), strength 0-1; note starts only, Studio One's own quantize setting is left alone}, delete (needs a filter), add {notes: [{pitch, beat, length, velocity}]}. Each can take a filter (pitch, pitches, from/to beats). Beats are the ones live_notes reports. Returns what each operation touched, each part's read and write offsets (regions), grooveApplied summary when groove is used, and the notes afterwards (up to max_notes). One live_undo per operation, usually; check with live_notes.",
  {
    track: z.string(),
    createPart: createPartSchema.optional().describe('Create an empty instrument part before running ops (or standalone when ops is omitted/empty)'),
    groove: grooveSchema.optional().describe('Apply live microgroove humanization (swing, layback, chord strum, jitter, velocity & length feel) to added notes using the song BPM'),
    ops: z.array(
      z.object({
        op: z.enum(['transpose', 'velocity', 'move', 'length', 'quantize', 'delete', 'add']),
        grid: z.union([z.string(), z.number()]).optional().describe('For quantize: "1/16", "1/8T" (triplet), "1/8." (dotted), or beats'),
        strength: z.number().min(0).max(1).optional().describe('For quantize: 0..1 (default 1)'),
        filter: NOTE_FILTER,
        semitones: z.number().int().optional(),
        set: z.number().optional(),
        add: z.number().optional(),
        beats: z.number().optional(),
        scale: z.number().optional(),
        notes: z.array(z.object({ pitch: z.number().int().min(0).max(127), beat: z.number().nonnegative(), length: z.number().positive(), velocity: z.number().int().min(1).max(127).optional() })).optional(),
      }),
    ).optional(),
    max_notes: z.number().int().optional().describe('Notes to return afterwards (default 100; 0 for counts only). notesAfter is always the full count.'),
  },
  guard(async ({ track, createPart, groove, ops = [], max_notes }) => {
    if (!createPart && !ops.length) throw Error('Specify ops or createPart');
    if (createPart) {
      const rangeKeys = ['end', 'lengthBars', 'lengthBeats'].filter((k) => createPart[k] !== undefined);
      if (rangeKeys.length !== 1) throw Error('createPart requires strictly one of end, lengthBars, or lengthBeats');
    }
    if (groove) resolveGrooveConfig(groove);
    if (ops.length) validateNotes(ops);

    let finalOps = ops.map((o) => (o.op === 'quantize' ? { ...o, grid: gridBeats(o.grid) } : o));
    let grooveApplied;
    const hasAddNotes = finalOps.some((o) => o.op === 'add' && o.notes?.length > 0);
    if (groove) {
      if (groove.preset === 'off') {
        grooveApplied = { preset: 'off', applied: false };
      } else if (hasAddNotes) {
        const songInfo = await call('song');
        const bpm = Number(songInfo?.transport?.tempo) || 120;
        const beatsPerBar = Number(songInfo?.timeSignature?.numerator) || 4;
        let bounds = null;
        if (createPart) {
          const cpBounds = inferCreatePartBounds(createPart, bpm, beatsPerBar);
          if (cpBounds) {
            const addedBeats = finalOps.flatMap((o) => (o.op === 'add' && o.notes ? o.notes.map((n) => n.beat) : []));
            const fitsClip = addedBeats.every((b) => b >= cpBounds.startBeat - 0.05 && b <= cpBounds.endBeat + 0.05);
            if (fitsClip) bounds = cpBounds;
          }
        }
        const grooved = applyGrooveToOps(finalOps, groove, { bpm, beatsPerBar, bounds });
        finalOps = grooved.ops;
        grooveApplied = grooved.grooveApplied;
      }
    }

    const r = await call('editNotes', {
      track,
      maxNotes: max_notes,
      ...(createPart ? { createPart } : {}),
      ops: finalOps,
    });
    for (const p of r.parts || []) for (const n of p.notes) if (typeof n.pitch === 'number') n.note = noteName(n.pitch);
    if (grooveApplied) r.grooveApplied = grooveApplied;
    return r;
  }),
);

register(
  'live_select_track',
  'Select a track by exact name in the running Studio One, so that selection-based commands (live_command) act on it. Replaces the selection unless exclusive is false.',
  { name: z.string(), exclusive: z.boolean().optional(), kind: z.enum(['audio', 'instrument']).optional().describe('When two tracks share the name: which one') },
  guard(({ kind, ...a }) => call('selectTrack', { ...a, ...(kind ? { mediaType: MEDIA_TYPE[kind] } : {}) })),
);

register(
  'live_transport',
  'Transport action in the open song. All except stop require confirm=true.',
  {
    action: z.enum(['play', 'stop', 'record', 'togglePlay', 'returnToZero', 'rewind', 'forward', 'loopStart', 'loopEnd', 'toggleLoop', 'toggleClick', 'togglePrecount', 'togglePreroll', 'locateSelection']),
  },
  guard((a) => call('transport', a)),
);

register(
  'live_set_transport',
  'Set transport values in the running Studio One: tempo (bpm), playhead position (seconds), loop / precount / preroll on or off. Returns the resulting transport state.',
  {
    tempo: z.number().optional(),
    position_seconds: z.number().nonnegative().optional(),
    position_bars: z.string().regex(/^\d+(\.\d+){0,3}$/).optional().describe('Bar position like "9.1.1.0" (bar.beat.sixteenth.tick); alternative to position_seconds'),
    loop: z.boolean().optional(),
    precount: z.boolean().optional(),
    preroll: z.boolean().optional(),
  },
  guard(({ position_seconds, position_bars, ...a }) => call('setTransport', { ...a, positionSeconds: position_seconds, positionBars: position_bars })),
);

// Marker names, live from the marker track (MCP Track Edit task); if the task is
// not there, from the last save by position.
async function markerNames() {
  try {
    return (await trackTask(call, { op: 'markers' })).markers;
  } catch {
    try {
      const { fileUrl } = await call('song');
      return fileUrl && existsSync(fileURLToPath(fileUrl)) ? readSong(fileURLToPath(fileUrl)).markers : [];
    } catch {
      return [];
    }
  }
}

async function liveMarkers(result) {
  const names = await markerNames();
  return {
    ...result,
    markers: result.markers.map((m) => {
      const hit = names.find((x) => Math.abs(x.seconds - m.seconds) < 0.01);
      return { ...m, name: hit ? hit.name : null };
    }),
  };
}

register(
  'live_markers',
  'Markers of the song open in Studio One right now: number, position (seconds and bar display) and name. Briefly moves the playhead to read them and puts it back; refuses while playing. Only markers 1-20 are visible.',
  {},
  guard(async () => liveMarkers(await call('markers'))),
);

register(
  'live_add_marker',
  'Add a marker in the running Studio One at a position (seconds or bars; default: the playhead), optionally named. The playhead is left where it was.',
  { seconds: z.number().optional(), at: z.union([z.number(), z.string()]).optional().describe('Seconds or bars like "9.1.1.0" (instead of seconds)'), name: z.string().optional() },
  guard(async ({ seconds, at, name }) => {
    const where = at !== undefined ? await toSeconds(call, at) : seconds;
    if (!name) return liveMarkers(await call('addMarker', { seconds: where }));
    // Marker/Insert Named takes its name as an argument (no dialog when given).
    const { transport } = await call('song');
    try {
      if (where !== undefined) await call('setTransport', { positionSeconds: where });
      const r = await call('command', { category: 'Marker', name: 'Insert Named', args: ['Name', name] });
      if (!r.executed) throw new Error('Marker/Insert Named did not run');
    } finally {
      await call('setTransport', { positionSeconds: transport.position.seconds });
    }
    return liveMarkers({ added: true, seconds: where ?? transport.position.seconds, name, markers: (await call('markers')).markers });
  }),
);

register(
  'live_rename_marker',
  'Rename a marker in the running Studio One, by number (as live_markers numbers them) or by its current name. One live_undo reverts it.',
  { marker: z.union([z.number().int(), z.string()]), name: z.string() },
  guard(async ({ marker, name }) => {
    const r = await trackTask(call, { op: 'renameMarker', marker, name });
    return { before: r.before, name, markers: await markerNames() };
  }),
);

register(
  'live_delete_marker',
  'Delete a marker in the running Studio One, by number (from live_markers) or by exact position in seconds.',
  { number: z.number().int().optional(), seconds: z.number().optional() },
  guard(async (a) => liveMarkers(await call('deleteMarker', a))),
);

register(
  'live_select_events',
  'Select all events on the named track(s), or on every track, or clear the event selection. Then use live_command for selection-based edits, e.g. Event/Mute Events, Event/Unmute Events, Event/Toggle Mute, Edit/Split at Cursor, Event/Quantize, Event/Transpose Events Up, Track/Activate Next Layer (switch takes), Edit/Undo.',
  {
    track: z.string().optional(),
    tracks: z.array(z.string()).optional(),
    all: z.boolean().optional(),
    none: z.boolean().optional().describe('Deselect all events'),
  },
  guard((a) => call('selectEvents', a)),
);

const TIME = z.union([z.number().nonnegative(), z.string().regex(/^\d+(\.\d+){0,3}$/)]).describe('Seconds (number) or a bar position string like "9.1.1.0"');

register(
  'live_set_loop',
  'Set the loop range in the running Studio One (start/end in seconds or as bars like "9.1.1.0"), and optionally turn looping on or off. Returns the transport state.',
  { start: TIME.optional(), end: TIME.optional(), enable: z.boolean().optional() },
  guard((a) => call('setLoop', a)),
);

register(
  'live_takes',
  "A track's takes (layers) in the running Studio One: list them (with their names from the last save), switch to the next/previous take or to take N (goto, 1-based), add an empty take or duplicate the active one (each one live_undo), unpack all takes to separate tracks, or recall a retrospective recording (instrument tracks: what you played while not recording). Returns the number of takes and the names of the clips now playing. Takes do not wrap: next on the last take (or previous on the first) changes nothing.",
  {
    track: z.string(),
    action: z.enum(['list', 'next', 'previous', 'goto', 'add', 'duplicate', 'unpack', 'retrospective']).optional(),
    take: z.number().int().optional().describe('For goto: 1-based take number'),
  },
  guard(async (a) => {
    const r = await call('takes', a);
    if ((a.action || 'list') !== 'list') return r;
    try {
      const { fileUrl } = await call('song');
      const saved = fileUrl && existsSync(fileURLToPath(fileUrl)) ? readSong(fileURLToPath(fileUrl)).tracks.find((t) => t.name === a.track) : null;
      if (saved?.layers) r.saved = { takes: saved.layers.map((l) => l.name), active: saved.layers.findIndex((l) => l.active) + 1 };
    } catch {
      // names are a bonus; the live answer stands without them
    }
    return r;
  }),
);

register(
  'live_save',
  'Save the song open in Studio One (File/Save), or save it as a new version (File/Save New Version) to keep the old one.',
  { new_version: z.boolean().optional() },
  guard(({ new_version }) => call('save', { newVersion: !!new_version })),
);

register(
  'live_undo',
  "Undo the last edit(s) in the running Studio One; returns how many ran (a refused undo counts 0). Check the result rather than counting steps: mixer parameter changes (volume, monitor, plug-in parameters, automation mode...) become undo steps that are recorded late and merge, so an undo can land on one of those instead of the edit you just made. Undo again until your edit is gone.",
  { steps: z.number().int().min(1).max(100).optional() },
  guard((a) => checkedHistory('undo', a)),
);

register(
  'live_redo',
  'Redo edit(s) in the running Studio One.',
  { steps: z.number().int().min(1).max(100).optional() },
  guard((a) => checkedHistory('redo', a)),
);

register(
  'live_track_state',
  "Toggle a track's arm / monitor / mute / solo, hide it, or duplicate it, by track name; showAll unhides every track. duplicate copies the track WITH its events (Track/Duplicate (complete)) and returns the new track's name and event count. Returns the track's mixer channel afterwards. The track selection is restored. Mute is not on Studio One's undo stack: revert it by toggling again, since live_undo would undo the edit before it.",
  { track: z.string().optional(), action: z.enum(['arm', 'monitor', 'mute', 'solo', 'hide', 'duplicate', 'showAll']) },
  guard((a) => trackState(call, a)),
);

register(
  'live_edit_events',
  'Edit all events on one track in the running Studio One: mute, unmute, toggleMute, quantize, transposeUp/Down (instrument parts), split / trimStart / trimEnd at a time (seconds or bars), merge, delete. Refuses a track with no events, and split/trim where no event spans `at` (Studio Pro would otherwise apply the edit to every track). The playhead and loop range are put back. Returns the track\'s events afterwards. Use live_undo to revert.',
  {
    track: z.string(),
    action: z.enum(['mute', 'unmute', 'toggleMute', 'quantize', 'transposeUp', 'transposeDown', 'split', 'trimStart', 'trimEnd', 'merge', 'delete']),
    at: TIME.optional().describe('Required for split, trimStart, trimEnd'),
  },
  guard((a) => call('editEvents', a)),
);

register(
  'live_add_track',
  'Add a track to the song open in Studio One: audioMono (default), audioStereo, instrument, folder or automation.',
  { type: z.enum(['audioMono', 'audioStereo', 'instrument', 'folder', 'automation']).optional() },
  guard((a) => addTrack(call, a)),
);

register(
  'audio_capture',
  'Audible playback to WAV. On Windows this is a diagnostic WASAPI device mix with preroll. Analysis blocked even for loud signals. Use audio_mixdown or audio_analyze_track for ASIO.',
  {
    seconds: z.number().positive().max(600).describe('Length, up to 600'),
    device: z.string().min(1).optional().describe('Exact loopback ID from audio_capabilities'),
    sample_rate: z.union([z.literal(44100),z.literal(48000)]).optional(),
    from_seconds: z.number().nonnegative().optional(),
    from_bars: z.string().regex(/^\d+(\.\d+){0,3}$/).optional().describe('Start like "9.1.1.0"; alternative to from_seconds'),
    out: z.string().optional().describe('WAV path to write'),
  },
  guard((a) => capture(call, a)),
);

import { python as harmonyPython, runJson as runHarmony } from './audio.js';
import { fileURLToPath as harmonyPath } from 'node:url';

const harmonicTools = ['audio_detect_key','audio_detect_chords','audio_detect_notes','audio_harmonic_audit'];
const harmonicSource = z.object({
  file:z.string().min(1).max(900).describe('Local DAW WAV or Inspector capture, aligned to the same origin'),
  role:z.enum(['mix','instrumental','bass','harmony','vocal','drums']).default('mix'),
  name:z.string().max(80).optional(),
});
for (const name of harmonicTools) {
  const audit = name==='audio_harmonic_audit';
  const schema = {
    ...(audit ? {sources:z.array(harmonicSource).min(1).max(16)} : harmonicSource.shape),
    start:z.number().min(0).optional(), duration:z.number().min(0.5).max(600).optional(),
    ...(audit ? {midi:z.boolean().optional().describe('Preview 4-bar live_edit_notes operations only'),
      overrideKey:z.string().regex(/^(?:[A-G]|[ACDFG]#) (Major|Minor)$/).optional()} : {}),
  };
  register(name, audit ?
    'Compare aligned stems/mix, estimate key, tuning, Auto-Tune, BPM and outside notes. Use drums for tempo only. Check tempoConsensus alternatives, tuningBoundaryAmbiguous and confidence. Key priority instrumental > harmony+bass > mix > bass > vocal. No DAW edits.' :
    name==='audio_detect_key' ? 'Estimate global and section keys, A4 Hz, cents, BPM candidates and Auto-Tune for a file. Role drums is rhythm only.' :
    name==='audio_detect_notes' ? 'Estimate low notes in mix/bass or dominant pitches in isolated vocal/harmony. Seconds, MIDI pitch.' :
    'Estimate major/minor triads with timestamps for a WAV.',
    schema, guard(async ({start,duration,...input}) => {
      const job = {start,duration,...(audit ? input : {sources:[input]})};
      const data = await runHarmony(harmonyPython,[harmonyPath(new URL('../audio/harmony.py',import.meta.url)),JSON.stringify(job)],600000);
      if (audit) return data;
      if (name==='audio_detect_notes') return data.sources[0];
      const {chords=[],chordCount=0,...summary} = data.overall;
      if (name==='audio_detect_chords') return {chords,chordCount};
      return {...summary,tuning:data.sources[0].tuning,tempo:data.sources[0].tempo,autoTune:data.autoTune,caution:data.caution};
    }));
}

register(
  'vocal_analyze',
  'Read-only vocal diagnostics via numpy/scipy DSP (zero DAW edits): pitch (YIN F0, cents off, out-of-scale notes), dynamics (crest, LRA, jump/drop timestamps for clip gain), resonances (mud 180-400, nasal_box 500-1200, harshness 2-4.5 kHz with Q and persistence), sibilance (5-10 kHz bursts), plosives (<140 Hz air hits), breaths (unvoiced segments before phrases), and optional double/backing alignment (+/-120 ms cross-correlation, auto-enabled when doubles are provided). Pass either file (WAV path) or track (audio track name from saved .song).',
  {
    file: z.string().min(1).max(900).optional().describe('Path to lead vocal WAV file'),
    track: z.string().min(1).optional().describe('Lead vocal audio track name in the open song (read-only lookup from saved .song)'),
    doubles: z.array(z.string().min(1).max(900)).max(8).optional().describe('Optional double/backing WAV paths or track names for alignment check'),
    key: z.string().min(1).max(24).optional().describe('Optional song key, e.g. "Dm", "F# minor", "Bb major"'),
    from: z.number().min(0).optional().describe('Optional start offset in seconds'),
    to: z.number().positive().optional().describe('Optional end offset in seconds (max span 600 s)'),
    checks: z.array(z.enum(VOCAL_CHECKS)).min(1).max(7).optional().describe('Modules to run (default: pitch, dynamics, resonances, sibilance, plosives, breaths; alignment auto-enabled with doubles)'),
    maxEvents: z.number().int().min(1).max(100).optional().describe('Max events returned per category (default 20)'),
  },
  guard((a) => vocalAnalyze(call, a)),
);

register(
  'audio_analyze',
  "Use matchedSections for LUFS-matched excerpts, optionally pairing each start/end to referenceStart in seconds. Windows system mixes blocked. Measure a WAV: integrated / short-term / momentary loudness and LRA (EBU R128), sample and true peak, crest factor and PLR, energy per band (sub 20-60, low 60-200, low-mid 200-500, mid 500-2k, presence 2k-6k, air 6k-20k Hz) as dB of the total, low end below 120 Hz (mono or not), L/R correlation over time, stereo width per band, loudness per section, and flags worth acting on. With reference (another WAV, e.g. a capture before a change or a commercial track), also the difference per measure; band differences are loudness-independent. For before/after on a short excerpt use loudnessDeltaLu (ungated): integrated LUFS is gated for whole songs and can hide a change. Repeat captures of the same passage differ by about ±0.2 dB true peak and ±3% width (start timing), so smaller moves are noise. Optional PNG output needs full mode and confirmation.",
  {
    file: z.string(),
    reference: z.string().optional(),
    ...windows,
    plot: z.boolean().optional().describe('Write the PNG (default false, full + confirm only)'),
  },
  guard((a) => analyze(a)),
);

register(
  'audio_capabilities',
  'List exact WASAPI render IDs and readiness. Use bounce or exported WAV on Windows. Device presence does not verify DAW audio.',
  {},
  guard(() => audioCapabilities()),
);

register(
  'audio_analyze_track',
  'Bounce a saved, stopped track to disk, then Undo before analysis unless keepBounce. Requires confirm=true. Render remains on disk. Check the project if restoration fails. Use an exported WAV for full mix or bus processing.',
  {
    track: z.string(),
    mode: z.enum(['inPlace', 'toNewTrack']).optional().describe('How to bounce (default inPlace); both are undone unless keepBounce'),
    reference: z.string().optional().describe('Another WAV to compare against'),
    keepBounce: z.boolean().optional().describe('Leave the bounce in the song instead of undoing it'),
    plot: z.boolean().optional(),
  },
  guard((a) => analyzeTrack(call, a)),
);

register(
  'live_meters',
  'Sample mixer peak meters by strip index. Near-full-scale warnings above -0.1 dB do not prove clipping. Missing readings are null.',
  {duration_ms:z.number().int().min(0).max(60000).optional()},
  guard(({duration_ms})=>collectMeters(call,duration_ms)),
);

register(
  'live_inserts',
  'List all insert racks. For settings use settings=true with one channel selector, including bypassed slots. Reads exposed controls silently via Auto-Fill, changes Control Link focus. Follow nextSlot and truncated pages. Never changes plugin values.',
  { channel: z.string().optional(),settings:z.boolean().optional(),fromSlot:z.number().int().min(0).optional() },
  guard(a=>a.settings?auditRack(call,a):call('inserts',{channel:a.channel})),
);

register(
  'live_plugins',
  'The plug-ins installed in the running Studio One, by name (PreSonus, VST and AU), optionally filtered: audio effects (default; the names live_add_plugin and live_add_send take) or instruments (kind "instrument"; the names live_add_instrument_track takes).',
  { filter: z.string().optional(), kind: z.enum(['effect', 'instrument']).optional() },
  guard((a) => call('plugins', a, { timeoutMs: 10000 })),
);

register(
  'live_add_plugin',
  "Add a plug-in by name (from live_plugins) to a channel's inserts in the running Studio One. Returns the channel's inserts afterwards. One live_undo removes it (the add goes through the MCP Track Edit task).",
  { channel: z.string().describe('Exact channel label'), plugin: z.string().describe('Plug-in name, e.g. "Pro EQ", "Compressor", "Room Reverb"') },
  guard((a) => addPlugin(call, a)),
);

register(
  'live_add_send',
  "Add an effect send to a channel in the running Studio One: Studio One makes a new FX channel with the plug-in (by name, from live_plugins) and a send to it, e.g. a reverb or delay send. Returns the FX channel and the channel's sends (set the level with live_set_send). Sending to an existing bus or FX channel cannot be scripted. Not reliably undone by live_undo, so ask before adding when the user has not clearly asked for it.",
  { channel: z.string().describe('Exact channel label'), plugin: z.string().describe('Effect for the new FX channel, e.g. "Room Reverb", "Analog Delay"') },
  guard((a) => addFxSend(call, a)),
);

register(
  'live_add_instrument_track',
  'Add an instrument track in the running Studio One with a new instance of an instrument (by name, from live_plugins with kind "instrument", e.g. "Mai Tai", "Presence"), optionally named. One live_undo removes the track and the instrument.',
  { instrument: z.string(), name: z.string().optional().describe('Track name (default: the instrument name)') },
  guard((a) => addInstrumentTrack(call, a)),
);

register(
  'live_bypass_insert',
  'Bypass or un-bypass one plug-in slot on a channel in the running Studio One (slot number from live_inserts), or the whole insert rack with slot "all".',
  { channel: z.string(), slot: z.union([z.number().int().min(0).max(15), z.literal('all')]), bypassed: z.boolean(), expected:z.string().optional() },
  guard((a) => checkedBypass(call,a)),
);

register(
  'live_sends',
  'Sends on each mixer channel of the running Studio One (or one channel): destination, level (0..1, Studio One normalised) and mute.',
  { channel: z.string().optional() },
  guard((a) => call('sends', a)),
);

register(
  'live_set_send',
  'Set a send level (0..1) and/or mute on a channel in the running Studio One (index from live_sends).',
  { channel: z.string(), index: z.number().int(), level: z.number().min(0).max(1).optional(), muted: z.boolean().optional() },
  guard((a) => call('setSend', a)),
);

register(
  'live_plugin_preset',
  'Instrument or effect via Control Link. Stop playback. Use track (unique selected instrument track) OR channel + zero-based slot. scan switches focus and returns exact plugin and titles. edit normalized controls, save/list/load named MCP patches (mapped values only). next/previous cycle saved MCP patches from current name in creation order. bank=host attempts device-scoped host steps, not private browsers. factory searches Serum 2 synth bank by tags, folder, author or title. factory_load with name=id, selected instrument track and exact plugin instance from scan uses the Windows helper, preview then plan/confirm like edit. Check verified and matched/expected. Full native replacement, backup only covers knobs. For assisted=true follow awaiting_editor instructions then factory_check with plan. catalog finds other files (discovery only). program selects an exposed discrete index from scan.programs. For edit/load/next/previous/program preview first, repeat with plan, preview=false and confirm=true. Never retry an uncertain step. save needs confirm.',
  {
    action:z.enum(['status','scan','list','save','edit','load','next','previous','catalog','program','factory','factory_load','factory_check']),
    assisted:z.boolean().optional(),bank:z.enum(['mcp','host']).optional(),program:z.number().int().optional(),
    track:z.string().min(1).optional(),channel:z.string().optional(),slot:z.number().int().min(0).max(15).optional(),
    plugin:z.string().min(1).optional(),name:z.string().min(1).max(160).optional(),
    filter:z.string().optional(),offset:z.number().int().nonnegative().optional(),limit:z.number().int().min(1).max(512).optional(),
    changes:z.array(z.object({title:z.string().min(1),page:z.number().int().positive().optional(),
      knob:z.number().int().min(0).max(63).optional(),normalized:z.number().min(0).max(1)})).optional(),
    preview:z.boolean().optional(),plan:z.string().optional()
  },
  guard(a=>preset(call,a)),
);

register(
  'live_plugin_params',
  "Parameters of one plug-in on a channel in the running Studio One (slot from live_inserts): name, value, display text (e.g. \"2.0:1\", \"-12.0 dB\"), range and normalised value. Discovery for PreSonus plug-ins: Studio One cannot list a plug-in's parameters, so names come from its presets and Studio One's remote-control map. For third-party controls use live_plugin_preset or live_plugin_knob.",
  {
    channel: z.string(),
    slot: z.number().int(),
    filter: z.string().optional().describe('Only parameters whose name contains this (e.g. "comp", "freq")'),
    params: z.array(z.string()).optional().describe('Exact internal names to read instead of the discovered ones (e.g. "lowcut.lcfreq" on Pro EQ), not the titles shown in the UI'),
  },
  guard(async ({ channel, slot, filter, params }) => {
    const rack = (await call('inserts', { channel }))[0];
    const plug = rack && rack.inserts.find((i) => i.slot === slot);
    if (!plug) throw new Error(`no plug-in in slot ${slot} on ${channel}`);
    const known = params?.length ? { names: params, sources: ['params'] } : pluginParamNames(plug.name);
    const want = filter ? known.names.filter((n) => n.toLowerCase().includes(filter.toLowerCase())) : known.names;
    if (!want.length) {
      return { channel, slot, plugin: plug.name, params: [], note: known.names.length ? `no parameter name contains "${filter}"` : `no parameter names known for ${plug.name}. ${THIRD_PARTY_NOTE}` };
    }
    const r = await call('pluginParams', { channel, slot, names: want });
    // Discovered names the plug-in does not answer to are noise (other versions, UI state); given ones are not.
    return params?.length ? r : { channel: r.channel, slot: r.slot, plugin: r.plugin, params: r.params };
  }),
);

register(
  'live_set_plugin_param',
  'Set one plug-in parameter on a channel in the running Studio One (PreSonus plug-ins only; names from live_plugin_params). Give exactly one of: text, as Studio One displays it (e.g. "4.0:1", "-12 dB", "Standard"); normalized, 0..1; or value, the raw value within its min..max. Returns before/after; to revert, set the "before" value.',
  {
    channel: z.string(),
    slot: z.number().int(),
    param: z.string(),
    text: z.string().optional(),
    normalized: z.number().min(0).max(1).optional(),
    value: z.number().optional(),
  },
  guard((a) => {
    const given = ['text', 'normalized', 'value'].filter((k) => a[k] !== undefined);
    if (given.length !== 1) throw new Error('give exactly one of text, normalized or value');
    return call('setPluginParam', a).catch((e) => {
      if (/no parameter/.test(e.message)) e.message += `. ${THIRD_PARTY_NOTE}`;
      throw e;
    });
  }),
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

register(
  'live_record',
  'Record in the running Studio One. This writes a new take into the song, so it only runs with confirm: true, which should mean the user asked for it. Optionally arms a track first, starts from a position (seconds or bars), sets precount, and stops after `seconds`; without `seconds` it keeps recording until live_transport stop.',
  {
    confirm: z.literal(true).describe('Must be true: the user asked to record'),
    track: z.string().optional().describe('Arm this track first (left armed afterwards)'),
    from: TIME.optional(),
    precount: z.boolean().optional(),
    seconds: z.number().optional().describe('Stop after this many seconds (max 600)'),
  },
  guard(async ({ track, from, precount, seconds }) => {
    if (seconds !== undefined && (seconds <= 0 || seconds > 600)) throw new Error('seconds must be 0-600');
    const song = await call('song');
    if (song.transport.playing || song.transport.recording) throw new Error('Studio One is already playing or recording; stop first');
    let armed = null;
    if (track) {
      const t = (await call('tracks', { name: track, events: false })).find((x) => x.name === track);
      if (!t) throw new Error(`no track named ${track}`);
      const ch = (await call('channels')).find((c) => c.label === t.channel);
      if (ch && !ch.recordArmed) await call('trackState', { track, action: 'arm' });
      armed = track;
    }
    const setup = {};
    if (typeof from === 'number') setup.positionSeconds = from;
    if (typeof from === 'string') setup.positionBars = from;
    if (precount !== undefined) setup.precount = precount;
    if (Object.keys(setup).length) await call('setTransport', setup);
    const started = await call('transport', { action: 'record' });
    if (seconds === undefined) return { recording: true, armed, transport: started.transport, note: 'Call live_transport with action "stop" to finish.' };
    await sleep(seconds * 1000);
    const stopped = await call('transport', { action: 'stop' });
    const after = armed ? (await call('tracks', { name: armed })).find((x) => x.name === armed) : null;
    return { recorded: seconds, armed, transport: stopped.transport, track: after };
  }),
);

register(
  'live_command',
  'Run any Studio One command by category and name, exactly as listed in Studio One → Keyboard Shortcuts (e.g. Transport/Start, Transport/Stop, Transport/Record, Edit/Undo, File/Save, View/Console). Use live_list_commands to discover names. With check_only, only reports whether the command is currently enabled, without running it.',
  {
    category: z.string(),
    name: z.string(),
    check_only: z.boolean().optional().describe('Report {enabled} without executing'),
    args: z.array(z.any()).optional().describe('Optional flat [key, value, key, value…] command arguments'),
  },
  guard(({ check_only, ...a }) => call('command', { ...a, checkOnly: !!check_only })),
);

register(
  'live_list_commands',
  'List Studio One commands available to live_command (about 1,000 on Studio One 5), optionally filtered by a substring. with_state adds whether each is enabled right now; many need a selection or an open editor.',
  { filter: z.string().optional(), with_state: z.boolean().optional() },
  guard(({ filter, with_state }) => call('listCommands', { filter, withState: !!with_state }, { timeoutMs: 15000 })),
);

register(
  'live_tempo',
  "Tempo map of the running Studio One (stopped). at: tempo at one or more positions. set: change the tempo of the segment containing a position (default: the playhead). insert: add a tempo change at a position with its bpm. Removing one needs live_undo (usually two steps), and Studio One has refused an undo right after a tempo edit, so check with action at afterwards; setting a segment back is exact. Positions are seconds or bars like \"9.1.1.0\"; the playhead is put back. For the whole saved map, and time signatures, use song_read.",
  {
    action: z.enum(['at', 'set', 'insert']),
    at: z.union([TIME, z.array(TIME)]).optional(),
    bpm: z.number().optional(),
  },
  guard((a) => tempo(call, a)),
);

register(
  'live_bounce',
  "Bounce all events on one track in the running Studio One: inPlace renders them into a single new event (with plug-ins), toNewTrack renders them onto a new track of the same name and mutes the originals. No dialogs; one live_undo reverts the edit, but the rendered .wav stays in the song's Bounces folder. Returns wav: the path to that rendered file — pass it to audio_analyze. This is the driver-independent way to measure audio on Windows (an offline render, so it works even with an ASIO output), but it is one track's audio with its own inserts, not the full stereo mix. Exporting a mixdown or stems is not offered: those open dialogs (analyze a manual Export Mixdown WAV if you need the whole mix).",
  { track: z.string(), mode: z.enum(['inPlace', 'toNewTrack']).optional() },
  guard((a) => bounce(call, a)),
);

register(
  'live_show',
  "Drive the Show page (live performance) in the running Studio One: move through the setlist (nextSetlistItem / prevSetlistItem / selectSetlistItem with number 1-10 / loopSetlistItem), manage it (add/remove/enable/disable/duplicateSetlistItem), switch patches (nextPatch / prevPatch / selectPatch 1-10 / selectMutePatch) and players (nextPlayer / prevPlayer / selectPlayer 1-10), set the playback mode (playbackContinue / playbackStopAtEnd / playbackLoop), or Perform. Only works when a Show is open (Song page → Show); otherwise the action reports it did not run.",
  {
    action: z.enum(SHOW_ACTIONS),
    number: z.number().int().min(1).max(10).optional().describe('Slot 1-10 for selectSetlistItem / selectPatch / selectPlayer'),
  },
  guard((a) => show(call, a)),
);

register(
  'live_panner',
  "Read or set a channel's panner in the running Studio One. With just channel, returns the panner type and every parameter it has: a stereo channel has a \"Simple\" panner with pan (0..1), while a surround or Dolby Atmos song gives a surround/object panner with more (e.g. angle, elevation, size). To set, give channel and one of value (raw), text (as Studio One shows it, e.g. \"L25\"), or normalized (0..1), with param (default \"pan\"). Parameter names depend on the panner type, so read first.",
  {
    channel: z.string().describe('Track/channel name'),
    param: z.string().optional().describe('Panner parameter to set (default "pan"); read first to see what exists'),
    value: z.number().optional().describe('Set the raw value'),
    text: z.string().optional().describe('Set from display text, e.g. "L25"'),
    normalized: z.number().min(0).max(1).optional().describe('Set the normalised value (0..1)'),
  },
  guard((a) => panner(call, a)),
);

register(
  'live_mix_snapshot',
  'List, save or diff mix snapshots. Restore requires stopped transport and protocol 2. First use restore with name and preview=true. Show diff, skipped channels, solo and monitor risks. After approval repeat with preview=false, confirm=true and planId within 120s. Check complete and skipped. No automatic rollback. No plug-in, routing, arm or automation restore.',
  { action:z.enum(['save','restore','diff','list']), name:z.string().min(1).optional(),
    preview:z.boolean().optional(), planId:z.string().uuid().optional() },
  async a=>{
    try {
      const result=await mixSnapshot(call,a);
      return result.complete===false ? {...json(result),isError:true} : json(result);
    } catch (e) { return fail(e.message); }
  },
);

register(
  'live_plugin_snapshot',
  "Save a plug-in's current settings under a name, restore them onto the same kind of plug-in (any channel), or list saved snapshots. A stand-in for presets that works remotely: it stores every known parameter's raw value (PreSonus plug-ins; names as in live_plugin_params) in the studio-one-mcp data folder. Restore only sets parameters that differ.",
  {
    action: z.enum(['save', 'restore', 'list']),
    channel: z.string().optional(),
    slot: z.number().int().optional(),
    name: z.string().optional(),
    plugin: z.string().optional().describe('For list: only this plug-in'),
  },
  guard((a) => {
    if (a.action !== 'list' && (a.channel === undefined || a.slot === undefined)) throw new Error(`${a.action} needs channel and slot`);
    return snapshot(call, a);
  }),
);

register(
  'live_record_setup',
  'Recording setup in the running Studio One. With no arguments, reads the metronome: click, precount, precount length in bars, preroll. Set any of those, and/or record modes: replace, loopTakes or loopMix, takesToLayers, inputQuantize, noteErase (true/false). Record modes cannot be read back from Studio One, so they are reported as set, not confirmed. Auto Punch: punch off, in, out or both, and punchFrom/punchTo for the range (seconds or bars; Studio One punches between the loop locators, so this sets the loop range without turning looping on). The result shows punch-in and whether any autopunch is on (punch-out alone cannot be read separately once punch-in is on).',
  {
    punch: z.enum(['off', 'in', 'out', 'both']).optional(),
    punchFrom: TIME.optional(),
    punchTo: TIME.optional(),
    click: z.boolean().optional(),
    precount: z.boolean().optional(),
    precountBars: z.number().int().optional().describe('1-16'),
    preroll: z.boolean().optional(),
    replace: z.boolean().optional(),
    loopTakes: z.boolean().optional(),
    loopMix: z.boolean().optional(),
    takesToLayers: z.boolean().optional(),
    inputQuantize: z.boolean().optional(),
    noteErase: z.boolean().optional(),
  },
  guard((a) => recordSetup(call, a)),
);

register(
  'live_add_bus',
  'Create a bus for some tracks (their outputs are routed into it) or a VCA that controls them, in the running Studio One. Returns the new channel and, for a bus, where each track now goes. One live_undo removes it. The track selection is kept.',
  { tracks: z.array(z.string()).describe('Exact track names'), kind: z.enum(['bus', 'vca']).optional() },
  guard((a) => addBus(call, a)),
);

register(
  'live_track_edit',
  'Edit a track by exact name in the running Studio One: rename (and its mixer channel), color ("#rrggbb"), remove, move (reorder: put it just before or after another track; both at the top level, not inside a folder), route (send its channel\'s output to a bus or output, by channel name), folder (move it into a folder track, creating it with create: true; the folder is expanded so the track stays visible to these tools), or renameEvents (name every event on it, numbered in time order if asked). Rename and colour are not on the undo stack; route checks original and requested outputs via updated MCP Track Edit before changing a stopped session; remove, move, folder and renameEvents undo with live_undo. The track selection is kept. Move, route, folder and renameEvents run through the MCP Track Edit task installed with the device.',
  {
    track: z.string(),
    kind: z.enum(['audio', 'instrument']).optional().describe('When two tracks share the name (an audio stem and its MIDI render): which one'),
    action: z.enum(['rename', 'color', 'remove', 'move', 'route', 'folder', 'renameEvents']),
    name: z.string().optional().describe('For rename and renameEvents'),
    color: z.string().optional().describe('For color: "#rrggbb"'),
    to: z.string().optional().describe('For route: destination channel name, e.g. "Bus 1" or "Main"'),
    folder: z.string().optional().describe('For folder: folder track name'),
    create: z.boolean().optional().describe('For folder: create the folder track if there is none by that name'),
    numbered: z.boolean().optional().describe('For renameEvents: add (01), (02)… in time order'),
    before: z.string().optional().describe('For move: put the track just before this track'),
    after: z.string().optional().describe('For move: put the track just after this track'),
  },
  guard((a) => trackEdit(call, a)),
);

// Sections of the open song: live from the arranger track (MCP Track Edit task),
// or as of the last save if the task is not there.
async function savedSections() {
  try {
    const { sections } = await trackTask(call, { op: 'sections' });
    const live = sections.map((s) => ({ name: s.name, start: { seconds: s.start, bar: null }, end: { seconds: s.end } }));
    return () => live;
  } catch {
    const { fileUrl } = await call('song');
    const path = fileUrl ? fileURLToPath(fileUrl) : null;
    const sections = path && existsSync(path) ? readSong(path).sections : [];
    return () => sections;
  }
}

register(
  'live_arranger',
  "Arranger sections in the running Studio One. sections: list them (numbered in song order). goto: a section by number or name; while playing it jumps at the arranger's sync point, while stopped it moves the playhead to the section's start. next / previous: step while playing. syncMode: when jumps happen (off = immediately, 1bar, 2bars, 4bars, end of section); changing it is an undo step. createFromMarkers: make sections between markers. Editing (each one live_undo): add {start, end, name}, rename {section, name}, resize {section, end}, move {section, start}, remove {section}; these change only the section, not the events under it. With its content, on every track: copy {section, to} inserts a copy at a position (what follows moves later); delete {section} removes it and everything in it, closing the gap; move {section, to, content: true} does both (two undo steps). Positions are seconds or bars like \"9.1.1.0\". The loop range is kept.",
  {
    action: z.enum(['sections', 'goto', 'next', 'previous', 'syncMode', 'createFromMarkers', 'add', 'rename', 'resize', 'move', 'remove', 'copy', 'delete']),
    section: z.union([z.number().int(), z.string()]).optional().describe('Section number or name (goto jumps while playing only to 1-16)'),
    sync: z.enum(['off', '1bar', '2bars', '4bars', 'end']).optional().describe('For syncMode'),
    name: z.string().optional().describe('For add and rename'),
    start: TIME.optional().describe('For add and move'),
    end: TIME.optional().describe('For add and resize'),
    to: TIME.optional().describe('For copy, and move with content: where it goes (best a section boundary)'),
    content: z.boolean().optional().describe('For move: take the events under the section along'),
  },
  guard(async (a) => arranger(call, await savedSections(), a)),
);

register(
  'live_macros',
  "List the macros in the running Studio One (Macros panel: built-in and your own) by title, optionally filtered; with_state adds whether each can run right now (most act on the selection).",
  { filter: z.string().optional(), with_state: z.boolean().optional() },
  guard(({ filter, with_state }) => listMacros(call, { filter, withState: with_state })),
);

register(
  'live_run_macro',
  'Run a Studio One macro by title (from live_macros), e.g. "Normalize Audio & Set Peaks To -12". Macros are chains of commands that usually act on the selected events or tracks (see live_select_events / live_select_track) and can edit the song; most edits undo with live_undo. check_only reports whether it is enabled without running it.',
  { title: z.string(), check_only: z.boolean().optional() },
  guard(({ title, check_only }) => runMacro(call, { title, checkOnly: check_only })),
);

register(
  'live_events',
  "One event (audio clip or instrument part) on a track in the running Studio One. list: the track's events, numbered in time order, with start/end in seconds and, for audio, gain (dB) and fade lengths. edit {event, and any of: to (new start), to_track (move it to another track; it keeps its position unless `to` is given), gain_db (set), add_gain_db, fade_in / fade_out (seconds, audio)}: one live_undo reverts the whole edit. duplicate {event, times}: copies right after it, times times. copy {event, to, to_track?}: pastes a copy at a position (uses the clipboard; fails if nothing landed). The loop range and playhead are put back. Positions are seconds or bars like \"9.1.1.0\".",
  {
    track: z.string(),
    action: z.enum(['list', 'edit', 'duplicate', 'copy']).optional(),
    event: z.union([z.number().int(), z.string()]).optional().describe('Event number (from list) or name'),
    to: TIME.optional(),
    to_track: z.string().optional(),
    gain_db: z.number().optional(),
    add_gain_db: z.number().optional(),
    fade_in: z.number().optional(),
    fade_out: z.number().optional(),
    times: z.number().int().optional(),
  },
  guard((a) => liveEvents(call, a)),
);

register(
  'live_time_signature',
  'Time signatures in the running Studio One. at: the signature in effect at positions (seconds or bars; default the start). insert {bar, numerator, denominator}: a change at the start of a bar. remove {bar}: the change at that bar. Each insert or remove is one live_undo.',
  {
    action: z.enum(['at', 'insert', 'remove']),
    at: z.union([TIME, z.array(TIME)]).optional(),
    bar: z.number().int().optional(),
    numerator: z.number().int().optional(),
    denominator: z.number().int().optional(),
  },
  guard((a) => timeSignature(call, a)),
);

register(
  'live_write_automation',
  "Write volume or pan automation on a channel in the running Studio One, along points [{at, db}] (volume in dB), [{at, pan}] (-1 left .. 1 right) or [{at, value}] (as live_set_channel takes it: for volume a linear gain, 1 = 0 dB, up to the fader's top, +10 dB on Studio Pro 8; for pan 0..1), straight lines between them. Studio One gives scripts no way to add envelope points, so this plays the range once in real time with the channel in Write mode and the fader following the curve (audible, and it replaces that parameter's automation in the range), then leaves the channel in Read. Only runs with confirm: true. For fades inside one clip, prefer live_events fade_in/fade_out.",
  {
    confirm: z.literal(true).describe('Must be true: the user asked for automation to be written'),
    channel: z.string(),
    parameter: z.enum(['volume', 'pan']).optional(),
    points: z.array(z.object({ at: TIME, db: z.number().optional(), pan: z.number().optional(), value: z.number().optional() })),
  },
  guard(({ channel, parameter, points }) => writeAutomation(call, { channel, parameter, points })),
);

register(
  'live_changes',
  "What changed in the song open in Studio One since the previous call: tracks added, removed, renamed or reordered, events added, removed or moved on each track, mixer changes (volume, pan, mute, solo, arm, monitor, automation mode, output, plug-ins), tempo, loop, and markers and arranger sections added, removed, renamed or moved. The first call for a song only takes a look. Changes are net (moved and moved back is no change) and do not say who made them. reset: start over from now.",
  { reset: z.boolean().optional().describe('Forget the previous look and take a new one') },
  guard((a) => liveChanges(call, a)),
);

register('live_search_effects','Windows scan cache intersected with currently available effects.',{
  vendor:z.string().optional(),format:z.enum(['Native','VST2','VST3','CLAP','unknown']).optional(),
  filter:z.string().optional(),limit:z.number().int().min(1).max(500).optional()
},guard(a=>searchEffects(call,a)));

register('live_check_slot','Verify a zero-based slot by name and read bypass.',{
  channel:z.string(),slot:z.number().int().min(0).max(15),expected:z.string().optional()
},guard(async a=>{
  const item=(await rack(call,a.channel)).inserts.find(i=>i.slot===a.slot);
  return {item:item??null,matches:!!item && (!a.expected || item.name===a.expected)};
}));

register('live_append_chain','Preview ordered inserts. Set preview=false and confirm=true to add on a unique channel. Stops on mismatch.',{
  channel:z.string().min(1),plugins:z.array(z.string().min(1)).min(1).max(16),preview:z.boolean().optional()
},guard(a=>appendChain(call,a)));

register('live_plugin_knobs_scan','Scan mapped insert controls (including third-party VST3) via Control Link Auto-Fill. Focuses the slot silently first (with openEditor fallback if needed), reads pages of knobs, and caches results for the active song session.',{
  channel:z.string().min(1),
  slot:z.number().int().min(0).max(15),
  filter:z.string().optional().describe('Case-insensitive substring filter on parameter title'),
  startPage:z.number().int().min(1).optional(),
  maxPages:z.number().int().min(1).max(50).optional(),
  refresh:z.boolean().optional().describe('Bypass the session cache and re-scan from Studio Pro'),
  allowEditorFallback:z.boolean().optional().describe('Open and close the plug-in editor briefly if silent focus fails (default true)')
},guard(a=>scanPluginKnobs(call,a)));

const knobChange = z.object({
  param:z.string().min(1).optional().describe('Exact case-insensitive parameter title'),
  page:z.number().int().min(1).optional().describe('1-based Auto-Fill page number when addressing by coordinate'),
  knob:z.number().int().min(0).max(63).optional().describe('0-based knob index on page (0..63)'),
  slot:z.number().int().min(0).max(63).optional().describe('Alias for knob index on page (0..63)'),
  normalized:z.number().min(0).max(1).optional(),
  raw:z.number().optional(),
  text:z.string().min(1).optional(),
}).strict();

register('live_plugin_knob','Two-phase read/write for plug-in parameters (including third-party VST3) via Control Link GenericMapping. Call preview=true first (supports single change or changes[] batch) to resolve exact parameter names/coordinates and obtain planId, then preview=false with confirm=true and planId.',{
  channel:z.string().min(1),
  slot:z.number().int().min(0).max(15).describe('0-based insert slot on the channel'),
  preview:z.boolean(),
  planId:z.string().optional(),
  changes:z.array(knobChange).min(1).max(32).optional(),
  param:z.string().min(1).optional(),
  page:z.number().int().min(1).optional(),
  knob:z.number().int().min(0).max(63).optional(),
  knobSlot:z.number().int().min(0).max(63).optional(),
  normalized:z.number().min(0).max(1).optional(),
  raw:z.number().optional(),
  text:z.string().min(1).optional(),
  allowEditorFallback:z.boolean().optional(),
},guard(a=>setPluginKnobs(call,a)));

const autoPoint = z.object({
  at:z.union([z.number().min(0), z.string().min(1)]).describe('Time in seconds or bars.beats (e.g. "9.1.1.0")'),
  normalized:z.number().min(0).max(1).optional(),
  raw:z.number().optional(),
  text:z.string().min(1).optional(),
  curve:z.enum(['linear','hold','ease','exp','log']).optional().describe('Interpolation to the next point (default linear)'),
}).strict();

register('live_plugin_automation','Two-phase real-time automation writer for insert/VST3 plug-in parameters over time via Control Link GenericMapping (20ms in-bridge runner). Call preview=true first to validate parameter, resolve bar.beat positions, and get planId, then preview=false with confirm=true and planId (plays audio audibly across [from, to] in Latch or Write mode; live_undo reverts).',{
  channel:z.string().min(1),
  slot:z.number().int().min(0).max(15).describe('0-based insert slot on the channel'),
  preview:z.boolean(),
  planId:z.string().optional(),
  param:z.string().min(1).optional().describe('Exact case-insensitive parameter title'),
  page:z.number().int().min(1).optional().describe('1-based Auto-Fill page number when addressing by coordinate'),
  knob:z.number().int().min(0).max(63).optional().describe('0-based knob index on page (0..63)'),
  knobSlot:z.number().int().min(0).max(63).optional().describe('Alias for knob index on page (0..63)'),
  points:z.array(autoPoint).min(2).max(64).describe('2..64 keyframes { at, normalized|raw|text, curve? }'),
  mode:z.enum(['latch','write']).optional().describe('Default "latch" (preserves other lanes); use "write" to overwrite'),
  endMode:z.enum(['read','restore']).optional().describe('Channel automation mode after pass (default "read")'),
  verifyEnvelope:z.boolean().optional().describe('Probe start & mid positions in Read mode after pass to confirm envelopeRecorded (default true)'),
  writeStrategy:z.enum(['element','alias']).optional().describe('Bridge knob write method: "element" (default, uses setParamValue) or "alias"'),
  allowEditorFallback:z.boolean().optional(),
},guard(a=>writePluginAutomation(call,a)));

register('audio_mixdown','Analyze an exported WAV without transport or plots. Seconds: sections with start/end and optional referenceStart. Use matchedSections for LUFS-matched band RMS and crest, low120, clips and sibilance.',{
  ...windows,file:z.string().regex(/\.wav$/i),reference:z.string().regex(/\.wav$/i).optional()
},guard(a=>analyze({...a,plot:false})));

register('audio_latest_mixdown','Find the newest finished, unlocked WAV in the open song\'s Mixdown folder and analyze it without transport or plots. Reports ageSeconds and stale warning when older than staleAfterSec (default 600s). Set comparePrevious=true to compare against the second-newest export, or saveVersion=true (requires confirm=true) with label/note to archive the WAV into Mixdown/versions/ (copy by default) and compare against previous version or compareTo.',{
  ...windows,
  reference:z.string().regex(/\.wav$/i).optional(),
  comparePrevious:z.boolean().optional(),
  staleAfterSec:z.number().min(0).optional(),
  dir:z.string().min(1).optional(),
  saveVersion:z.boolean().optional(),
  label:z.string().min(1).max(200).optional(),
  note:z.string().min(1).max(200).optional(),
  archiveMode:z.enum(['move','copy']).default('copy').describe('Keep the original by default. Move explicitly removes it after archiving.'),
  compareTo:z.string().min(1).optional(),
},guard(a=>latestMixdown(call,a)));

register('audio_export_mixdown','Trigger Studio Pro Export Mixdown (Ctrl+E -> Enter) via external Windows UIA helper without blocking the JS bridge, wait for the finished WAV, and optionally run audio_latest_mixdown analysis (defaults to saving numbered versions and comparing to the last archived version. Return mixReview for advice only. Use saveVersion=false to opt out). Requires confirm=true and stopped transport. Format and range follow the last Export Mixdown settings; do not touch mouse/keyboard during export.',{
  ...windows,
  analyze:z.boolean().optional(),
  comparePrevious:z.boolean().optional(),
  reference:z.string().regex(/\.wav$/i).optional(),
  timeoutSec:z.number().min(5).max(600).optional(),
  archiveExisting:z.boolean().optional(),
  saveVersion:z.boolean().optional(),
  label:z.string().min(1).max(200).optional(),
  note:z.string().min(1).max(200).optional(),
  archiveMode:z.enum(['move','copy']).default('copy').describe('Keep the original by default. Move explicitly removes it after archiving.'),
  compareTo:z.string().min(1).optional(),
},guard(a=>exportMixdown(call,{saveVersion:a.analyze!==false,...a})));

register('audio_mixdown_versions','List saved mixdown versions in Mixdown/versions/history.json or run a loudness-matched A/B comparison between any two archived versions (from -> to) with optional sections.',{
  ...windows,
  action:z.enum(['list','compare']).optional().describe('Default "list"'),
  from:z.string().min(1).optional().describe('Baseline version ID for compare (e.g. "v1" or "v001")'),
  to:z.string().min(1).optional().describe('Target version ID for compare (e.g. "v3" or "v003")'),
  dir:z.string().min(1).optional(),
},guard(a=>mixdownVersions(call,a)));

workflows(server,register,guard,selector,mode);
inspectorTools(register,guard,z,call);
register('live_chain_audit','Audible, temporary one-slot bypass tests. Use an explicit downstream Inspector and an isolated test song. Never bypass safety limiters. Preview first. Repeat identical inputs with preview=false, confirm=true and planId within 120s. Keep monitor level low. Rechecks the baseline and returns matched high-mid and treble changes with times in song seconds.',{
  channel:z.object({label:z.string().min(1),index:z.number().int().nonnegative(),
    kind:z.enum(['track','bus','fx','main','unknown'])}).strict(),
  slots:z.array(z.number().int().min(0).max(15)).min(1).max(4),
  tap:z.object({id:z.string().min(1).optional(),point:z.enum(points).optional()}).strict()
    .refine(s=>!!(s.id||s.point),'Provide id or point'),
  start:z.number().nonnegative().max(86400),seconds:z.number().min(1).max(4).default(2),
  warmup:z.number().min(.25).max(2).default(.6),
  preview:z.boolean(),planId:z.string().uuid().optional()
},async a=>{
  try {
    const result=await chainAudit(call,a);
    return result.complete===false ? {...json(result),isError:true} : json(result);
  } catch(e) { return fail(e.message); }
});
if (process.platform === 'darwin' || process.env.STUDIO_ONE_MCP_MIDI_PORT) openEarly();
await server.connect(new StdioServerTransport());
