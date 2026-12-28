// Surface type is null on some Windows builds. Keep inferred roles explicit.
export function describeChannels(rows) {
  const destinations = new Set(rows.map(c => c.output).filter(Boolean));
  return rows.map(c => {
    const raw = String(c.type ?? '').toLowerCase();
    const known = ['track','bus','fx','main'].includes(raw);
    const kind = known ? raw :
      c.recordArmed != null || c.input != null ? 'track' :
      c.output == null && /^(main|master|общ.?выход)/i.test(c.label) ? 'main' :
      destinations.has(c.label) ? 'bus' :
      /^fx(?: |$)/i.test(c.label) ? 'fx' : 'unknown';
    return {...c,kind,kindSource:known?'host':'inferred',selector:{label:c.label,index:c.index,kind}};
  });
}

export function resolveChannel(rows, arg) {
  const q = typeof arg === 'string' ? {label:arg} : arg;
  const named = describeChannels(rows).filter(c => c.label === q.label);
  const hits = named.filter(c => (q.index == null || c.index === q.index) && (!q.kind || c.kind === q.kind));
  if (hits.length !== 1) throw new Error('Канал '+q.label+': '+(hits.length?'неоднозначное имя':'нет совпадения')+
    '. Кандидаты: '+JSON.stringify(named.map(c => c.selector)));
  return {hit:hits[0],duplicate:named.length>1};
}
