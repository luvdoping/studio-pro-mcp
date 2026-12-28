import {z} from 'zod';
import {routing,routePlan,gainPlan} from './workflows.js';
import {call,withMailbox} from './bridge.js';

export const windows={
  sections:z.array(z.object({name:z.string(),start:z.number().nonnegative(),end:z.number().positive(),
    referenceStart:z.number().nonnegative().optional()}).strict()).min(1).max(100).optional(),
  segment:z.number().min(1).optional()
};

export function workflows(server,register,guard,selector,mode){
  const name=z.string().trim().min(1);
  const channel=z.union([name,selector]);
  const phase={preview:z.boolean(),planId:z.string().optional(),confirm:z.boolean().optional()};
  register('live_routing','Read visible channels, outputs, sends, duplicate names, unresolved links and cycles.',{},
    guard(()=>routing(call)));
  register('live_route_plan','Preview first. Reuse identical inputs and planId within 120s with preview=false and confirm=true. createBuses uses a direct-to-main seed track and reroutes it. Existing buses are reused. Apply requires matching MCP Track Edit with routeCheck to verify original and requested destinations.',{
    ...phase,routes:z.array(z.object({from:channel,to:channel}).strict()).max(64),
    createBuses:z.array(z.object({name,track:name}).strict()).max(16).optional()
  },guard(a=>routePlan(call,a)));
  register('live_gain_plan','Preview gain steps in dB. Supply measuredDb per stage for clips, RMS or stopped playback. Apply identical inputs with planId, preview=false and confirm=true. Reads back gain and meters. Optional verifyWindow plays audible section after confirmed apply and restores cursor.',{
    ...phase,metric:z.enum(['peak','rms']).default('peak'),targetDb:z.number().min(-60).max(0),
    verifyWindow:z.object({start:z.number().nonnegative(),seconds:z.number().min(1).max(30)}).strict().optional(),
    maxStepDb:z.number().min(0.1).max(6).default(3),
    items:z.array(z.object({channel,stage:z.enum(['clip','fader','bus']),event:z.number().int().positive().optional(),
      measuredDb:z.number().min(-144).max(24).optional()}).strict()).min(1).max(64)
  },guard(a=>gainPlan(call,a)));
  for(const [key,read] of Object.entries({
    session:async()=>({song:await call('song'),tracks:await call('tracks',{events:false}),inserts:await call('inserts',{})}),
    routing:()=>routing(call)
  })){
    server.resource(key,'studio://open/'+key,async uri=>({contents:[{uri:uri.href,mimeType:'application/json',
      text:JSON.stringify(await withMailbox(read))}]}));
  }
  if (mode !== 'full') return;
  for(const [key,text] of Object.entries({
    mix_audit:'Read studio://open/session and studio://open/routing. List live_inserts, then use settings=true for each channel by index and kind, follow nextSlot and live_plugin_knobs_scan nextPage with refresh=true and allowEditorFallback=false. Skip unavailable controls and bypassed processing. Use audio_mixdown_versions to find two latest saved versions. Compare identical sections at matched loudness with audio_mixdown_versions action=compare from older to newer. If only one exists, use audio_mixdown on its WAV. Distinguish current knobs from historical WAVs. In Russian give three ranked listening tests with timestamps, measurements, actual slot, current displayed value, proposed small adjustment, expected benefit and tradeoff. Include one creative alternative. Never invent knob values, GR or individual track attribution from the master. No export or changes.',
    compare_reference:'Ask for mix and reference WAV paths and paired chorus times. Use audio_mixdown with referenceStart. Interpret matched sections, low mono, band crest and sibilance candidates.',
    vocal_routing:'Read studio://open/routing. Resolve duplicate labels. Prepare live_route_plan preview=true for leads, doubles, backs and FX returns into ALL VOX. Show changes and cycles.',
    gain_staging:'Read channels. Ask for measured levels and headroom. Use live_gain_plan preview=true, one stage per channel. Show exclusions and a table of changes in dB.'
  })) server.prompt(key,()=>({messages:[{role:'user',content:{type:'text',text:text+' Read only. Do not apply edits, start playback or save.'}}]}));
  server.prompt('serum_compose',()=>({messages:[{role:'user',content:{type:'text',text:
    'Compose an expressive MIDI part for Serum 2 (or any synth) using live microgroove instead of a flat quantized grid:\n'
    + '1. Check open song tempo, time signature, key, and harmony with live_song (and audio_detect_key / audio_detect_chords when audio is present).\n'
    + '2. Select or verify the Serum 2 sound with live_plugin_preset (factory, then factory_load with preview=true first; confirm with user before applying).\n'
    + '3. Create the instrument part and write chords/melody/plucks via live_edit_notes using createPart + ops + groove:\n'
    + '   - Bass/sub stays tight to the kick: groove { preset: "tight_bass" }.\n'
    + '   - Chords get laid-back pocket and micro-strum: groove { preset: "laid_back_chords" }.\n'
    + '   - Serum 2 plucks and top melodies get 16th swing, gentle accent layback, and natural variation: groove { preset: "serum_pluck" } or { preset: "melody_human" }.\n'
    + '   - Sculpt dynamic velocity curves (accents 95-118, main phrases 72-92, quiet ghost notes 32-55) and subtle note-length contrast instead of uniform grid hits.\n'
    + '4. Always require explicit user confirmation (confirm=true) before writing to DAW tracks, never save .song automatically, and read back written notes with live_notes to verify grooveApplied and actual timing/velocity.'
  }}]}));
}
