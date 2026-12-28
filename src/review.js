import {describeChannels} from './channels.js';
// Each preview is a short-lived, single-use plan belonging to one MCP process.
// Confirmation still requires an explicit user decision in the MCP client.
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
export const kindOf = c => String(c.kind ?? c.type ?? 'unknown');
const fields = {volume: Math.sqrt(10), pan:1, mute:1, solo:1};
const windowMs = 90000;
export function makeReview(call, status, now = Date.now) {
  const pending = new Map();
  async function inspect(selector, field, session, document) {
    const exec = (op, args = {}) => call(op, args, {session,document});
    const song = await exec('song');
    if (!song?.fileUrl || !song.title) throw new Error('Review requires an already saved document. Do not save it automatically.');
    if (song.transport?.playing !== false || song.transport.recording !== false) throw new Error('Stop playback and recording first.');
    const hits = describeChannels(await exec('channels')).filter(c => c.label === selector.label && c.index === selector.index);
    const c = hits[0];
    if (hits.length !== 1 || c.index !== selector.index || kindOf(c) !== selector.kind)
      throw new Error('Missing, ambiguous or stale selector. Read live_channels again.');
    if (!['off','read'].includes(c.automation) || !Number.isFinite(c[field])) throw new Error('Unsafe automation mode or unreadable value.');
    return {session, document, fileUrl:song.fileUrl, title:song.title, selector:{...selector}, field, before:c[field], automation:c.automation};
  }
  return async function review({selector, field, value, preview, confirm, ticket}) {
    const plan = pending.get(ticket);
    for (const [k,p] of pending) if (p.until <= now()) pending.delete(k);
    if (preview === true && !confirm && !ticket) {
      if (!selector?.label || !Object.hasOwn(fields,field) || !Number.isFinite(value) || value < 0 || value > fields[field] ||
        (['mute','solo'].includes(field) && !Number.isInteger(value))) throw new Error('Invalid selector, field or value.');
      const bridge = status();
      if (!bridge.document || !bridge.loaded || !bridge.scopedRequests || !bridge.session || !bridge.checkedMixer) throw new Error('Updated bridge required for a guarded edit.');
      const state = await inspect(selector,field,bridge.session,bridge.document);
      const token = randomUUID();
      if (pending.size >= 64) pending.delete(pending.keys().next().value);
      pending.set(token,{state, value, until:now()+windowMs});
      return {preview:true,selector,field,before:state.before,after:value,ticket:token,expiresInSeconds:90,
        instruction:'Show before and after to the user. Only after approval call again with just confirm=true and this ticket.'};
    }
    if (confirm !== true || preview || !ticket || selector !== undefined || field !== undefined || value !== undefined)
      throw new Error('Use preview=true with selector, field and value. To confirm, send only confirm=true and ticket.');
    if (!plan || !pending.delete(ticket)) throw new Error('Unknown, used or expired ticket. Preview again.');
    const {state} = plan;
    const active = status();
    if (!active.loaded || !active.checkedMixer || !active.scopedRequests || active.session!==state.session || active.document!==state.document)
      throw new Error('Bridge session changed. Preview again.');
    const fresh = await inspect(state.selector,state.field,state.session,state.document);
    if (!isDeepStrictEqual(state,fresh) || plan.until <= now()) throw new Error('State changed or expired. Preview again.');
    const reply = await call('checkedMixer', {...state, value:plan.value, until:plan.until}, {session:state.session,document:state.document});
    if (!Number.isFinite(reply?.after) || Math.abs(reply.after-plan.value) > .0001)
      throw new Error('Read-back differs. The change may have landed. Inspect live_channels before any retry.');
    return {verified:true, selector:state.selector,field:state.field,before:state.before,after:reply.after};
  };
}
