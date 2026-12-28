import {scanPluginKnobs} from './knobs.js';

export async function auditRack(call,{channel,fromSlot=0},scan=scanPluginKnobs){
  if(!channel) throw Error('List inserts first, then select a single channel for settings');
  const racks=await call('inserts',{channel});
  if(racks.length!==1) throw Error('Ambiguous channel');
  const rack=racks[0], slots=rack.inserts.filter(x=>x.slot>=fromSlot).sort((a,b)=>a.slot-b.slot);
  const items=[];
  for(const item of slots.slice(0,4)){
    try{
      const r=await scan(call,{channel,slot:item.slot,refresh:true,maxPages:16,allowEditorFallback:false});
      if(r.plugin!==item.name) throw Error('Insert changed during scan');
      const params=r.params.map(({title,text,normalized,page,knob})=>({title,text,normalized,page,knob}));
      items.push({...item,params,coverage:!params.length?'unavailable':r.truncated?'partial':'exposed',
        nextPage:r.truncated?r.scannedPages.end+1:null});
    }catch(e){items.push({...item,coverage:'unavailable',reason:e.message});}
  }
  return {channel,bypassAll:rack.bypassAll,items,nextSlot:slots[4]?.slot??null};
}

export function mixReview(current,previous){
  const m=current.metrics??{}, delta={},checks=[];
  for(const k of ['integratedLufs','truePeakDbtp','crestFactorDb','clippedSamples','low120Correlation']){
    const v=previous?.metrics?.[k];
    if(Number.isFinite(v)&&Number.isFinite(m[k])) delta[k]=+(m[k]-v).toFixed(3);
  }
  if(m.clippedSamples>0||m.truePeakDbtp>=0)
    checks.push('Check output overload. Audition lower limiter input and a true-peak ceiling near -1 dBTP at matched loudness.');
  if(m.low120Correlation<0)
    checks.push('Check bass in mono. Compare dry bass against parallel widening and phase before narrowing below 120 Hz.');
  if(delta.crestFactorDb < -1 && delta.integratedLufs>0)
    checks.push('Louder with less crest. Match loudness and check kick attack before trying 1 dB less limiter drive.');
  if(m.sibilanceCandidates>0)
    checks.push('Solo candidate times by ear before recommending de-essing. Hats can trigger this detector.');
  return {version:current.version,previous:previous?.version??null,delta,checks,
    advice:'Compare matching musical sections at equal loudness. Inspect live_inserts settings before proposing one reversible change per issue. Never apply automatically.'};
}
