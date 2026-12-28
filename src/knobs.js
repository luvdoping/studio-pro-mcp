import { randomUUID } from 'node:crypto';
import { bridgeStatus } from './bridge.js';

const cache = new Map();
const plans = new Map();
const PLAN_TTL_MS = 120000;
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function clearKnobCache() {
  cache.clear();
}

export function clearKnobPlans() {
  plans.clear();
}

export function channelKey(channel) {
  if (typeof channel === 'object' && channel !== null) {
    return `${channel.label}#${channel.index ?? ''}#${channel.kind ?? ''}`;
  }
  return String(channel);
}

function focusMatchesPlugin(focusDevice, pluginName) {
  const target = String(pluginName || '').trim().toLowerCase();
  if (!target) return false;
  const names = [focusDevice?.name, focusDevice?.fullName]
    .filter((v) => typeof v === 'string' && v.trim() !== '')
    .map((v) => v.trim().toLowerCase());
  if (!names.length) return null;
  return names.some((n) => n === target || n.includes(target) || target.includes(n));
}

function isFocusedOnPlugin(status, pluginName) {
  if (!status?.hasGenericMapping || !status?.isFocus) return false;
  const matched = focusMatchesPlugin(status.focusDevice, pluginName);
  if (matched === false) return false;
  return true;
}

function pageSignature(items) {
  return (items || []).map((x) => `${x.knob}:${x.title}`).join('|');
}

function applyFilter(params, filter) {
  if (typeof filter !== 'string' || !filter.trim()) return params;
  const q = filter.toLowerCase();
  return params.filter((p) => String(p.title || '').toLowerCase().includes(q));
}

function normalizeText(s) {
  return String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function parseNumericText(s) {
  const raw = String(s ?? '').trim();
  if (!raw) return null;
  const kShort = raw.match(/^([+-]?\d+)k(\d+)$/i);
  if (kShort) {
    const whole = Number(kShort[1]);
    const sign = whole < 0 || kShort[1].startsWith('-') ? -1 : 1;
    const frac = Number(kShort[2]) * Math.pow(10, 3 - kShort[2].length);
    return { num: sign * (Math.abs(whole) * 1000 + frac), unit: 'hz', family: 'freq' };
  }
  const m = raw.match(/^([+-]?\d+(?:\.\d+)?)\s*([a-z%\/°]+)?$/i);
  if (!m) return null;
  let num = Number(m[1]);
  if (!Number.isFinite(num)) return null;
  let unit = (m[2] || '').toLowerCase();
  let family = unit;
  if (unit === 'khz' || unit === 'k') {
    num *= 1000;
    unit = 'hz';
    family = 'freq';
  } else if (unit === 'hz') {
    family = 'freq';
  } else if (unit === 's' || unit === 'sec') {
    num *= 1000;
    unit = 'ms';
    family = 'time';
  } else if (unit === 'ms') {
    family = 'time';
  } else if (unit === 'db') {
    family = 'db';
  } else if (unit === '%') {
    family = 'pct';
  }
  return { num, unit, family };
}

function textMatchesTarget(actualText, targetText) {
  if (normalizeText(actualText) === normalizeText(targetText)) return true;
  const a = parseNumericText(actualText);
  const t = parseNumericText(targetText);
  if (!a || !t) return false;
  if (a.family && t.family && a.family !== t.family) return false;
  const tol = Math.max(0.01, Math.abs(t.num) * 0.005);
  return Math.abs(a.num - t.num) <= tol;
}

export async function focusSlot(call, { channel, slot, plugin, startPage = 1, allowEditorFallback = true, sleep = defaultSleep, settleMs = 100 }) {
  const diagnostics = {
    focusMethod: null,
    silentFocusWorked: false,
    usedEditorFallback: false,
    editorOpenedByUs: false,
    neededFocusWait: false,
    neededPageWait: false,
    autoFillActive: false,
    focusDevice: null,
    pagingMode: null,
  };

  let focusRes = await call('knobFocus', { channel, slot, openEditor: false, autoFill: true });
  if (!focusRes.hasGenericMapping) {
    throw new Error('MCP Bridge GenericMapping is not active. Close Studio Pro, run npm run setup with the matching device sources, and reopen the project.');
  }

  const editorWasAlreadyFocused = focusMatchesPlugin(focusRes.beforeFocus, plugin) === true;
  diagnostics.focusMethod = focusRes.method || 'selectClient';

  let focused = isFocusedOnPlugin(focusRes, plugin);
  let firstPageRes = null;

  if (!focused) {
    await sleep(settleMs);
    firstPageRes = await call('knobPage', { page: startPage, autoFill: true });
    if (isFocusedOnPlugin(firstPageRes, plugin)) {
      focused = true;
      diagnostics.neededFocusWait = true;
    }
  }

  if (focused) {
    diagnostics.silentFocusWorked = true;
  } else if (allowEditorFallback) {
    diagnostics.usedEditorFallback = true;
    focusRes = await call('knobFocus', { channel, slot, openEditor: true, autoFill: true });
    diagnostics.focusMethod = focusRes.method || 'openEditorAndFocus';
    diagnostics.editorOpenedByUs = !editorWasAlreadyFocused;
    firstPageRes = null;

    if (!isFocusedOnPlugin(focusRes, plugin)) {
      await sleep(settleMs);
      firstPageRes = await call('knobPage', { page: startPage, autoFill: true });
      if (isFocusedOnPlugin(firstPageRes, plugin)) {
        diagnostics.neededFocusWait = true;
        focused = true;
      }
    } else {
      focused = true;
    }
  }

  if (!focused) {
    if (diagnostics.editorOpenedByUs) {
      try {
        await call('knobFocus', { channel, slot, closeEditor: true, autoFill: false });
      } catch {
        // ignore cleanup error
      }
    }
    throw new Error(`Could not focus Control Link on "${plugin}" (channel "${channel}", slot ${slot}). FocusDevice=${JSON.stringify(firstPageRes?.focusDevice || focusRes.focusDevice)}, isFocus=${firstPageRes?.isFocus ?? focusRes.isFocus}`);
  }

  return { diagnostics, firstPageRes, focusRes };
}

/**
 * Read-only Auto-Fill Control Link scan of a plug-in's parameters on (channel, slot).
 * Tries silent focus first, falls back to openEditorAndFocus (+ closeEditor) if needed,
 * and caches full scans per (session, document, channel, slot, plugin).
 */
export async function scanPluginKnobs(call, args, deps = {}) {
  const {
    channel,
    slot,
    filter,
    startPage = 1,
    maxPages = 16,
    refresh = false,
    allowEditorFallback = true,
  } = args;
  const {
    sleep = defaultSleep,
    settleMs = 100,
    statusFn = bridgeStatus,
  } = deps;

  if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 0 || slot > 15) {
    throw new Error('slot must be an integer 0..15');
  }

  const insertsRes = await call('inserts', { channel });
  if (Array.isArray(insertsRes) && insertsRes.length>1) throw new Error('Ambiguous insert rack. Refresh live_channels.');
  const chEntry = Array.isArray(insertsRes) ? insertsRes[0] : null;
  const chLabel = chEntry?.channel ?? (typeof channel === 'object' ? channel.label : channel);
  const slotEntry = chEntry?.inserts?.find((x) => x.slot === slot);
  if (!slotEntry) {
    throw new Error(`No plug-in in slot ${slot} on ${chLabel}`);
  }
  const plugin = slotEntry.name;

  const st = statusFn();
  const key = `${st.session || 'nosess'}:${st.document || 'nodoc'}:${channelKey(channel)}:${slot}:${plugin}`;
  const reqEnd = startPage + maxPages - 1;

  if (!refresh && cache.has(key)) {
    const entry = cache.get(key);
    const coversRange = entry.complete || (entry.startPage <= startPage && entry.endPage >= reqEnd);
    if (coversRange) {
      const sliced = entry.params.filter((p) => p.page >= startPage && p.page <= reqEnd);
      const filtered = applyFilter(sliced, filter);
      return {
        channel: chLabel,
        slot,
        plugin,
        cached: true,
        totalPages: entry.totalPages,
        scannedPages: { start: startPage, end: Math.min(entry.totalPages || reqEnd, reqEnd) },
        truncated: entry.totalPages > Math.min(entry.totalPages, reqEnd),
        totalFound: sliced.length,
        matchedCount: filtered.length,
        diagnostics: { ...entry.diagnostics, fromCache: true },
        params: filtered,
      };
    }
  }

  const focusCtx = await focusSlot(call, {
    channel,
    slot,
    plugin,
    startPage,
    allowEditorFallback,
    sleep,
    settleMs,
  });
  const diagnostics = focusCtx.diagnostics;
  let firstPageRes = focusCtx.firstPageRes;

  const params = [];
  let totalPages = 0;
  let actualEndPage = startPage - 1;

  try {
    if (!firstPageRes || (firstPageRes.paging?.pageNumber !== null && firstPageRes.paging?.pageNumber !== startPage)) {
      firstPageRes = await call('knobPage', { page: startPage, autoFill: true });
      if (firstPageRes.paging?.pageNumber !== null && firstPageRes.paging?.pageNumber !== startPage) {
        await sleep(settleMs);
        firstPageRes = await call('knobPage', { page: startPage, autoFill: true });
        diagnostics.neededPageWait = true;
      }
    }

    diagnostics.autoFillActive = !!firstPageRes.paging?.isAuto;
    diagnostics.focusDevice = firstPageRes.focusDevice;
    diagnostics.pagingMode = firstPageRes.paging?.mode ?? null;

    const knobCount = firstPageRes.knobCount || 64;
    const reportedPages = firstPageRes.paging?.pageCount || 0;
    totalPages = Math.max(reportedPages, firstPageRes.items?.length ? startPage : 0);

    if (totalPages === 0 || !firstPageRes.items?.length) {
      return {
        channel: chLabel,
        slot,
        plugin,
        cached: false,
        totalPages,
        scannedPages: { start: startPage, end: startPage - 1 },
        truncated: false,
        totalFound: 0,
        matchedCount: 0,
        diagnostics,
        params: [],
      };
    }

    const pushPage = (pageNum, items) => {
      for (const item of items) {
        params.push({
          page: pageNum,
          knob: item.knob,
          index: (pageNum - 1) * knobCount + item.knob,
          title: item.title,
          value: item.value,
          raw: item.raw ?? item.value,
          normalized: item.normalized ?? null,
          min: item.min ?? null,
          max: item.max ?? null,
          discrete: !!item.discrete,
          text: item.text,
        });
      }
    };

    pushPage(startPage, firstPageRes.items);
    actualEndPage = startPage;
    let prevSig = pageSignature(firstPageRes.items);

    const targetEnd = Math.min(totalPages, reqEnd);
    for (let p = startPage + 1; p <= targetEnd; p++) {
      let pageRes = await call('knobPage', { page: p, autoFill: true });
      let sig = pageSignature(pageRes.items);
      const wrongNum = pageRes.paging?.pageNumber !== null && pageRes.paging?.pageNumber !== p;
      if (wrongNum || (sig && sig === prevSig)) {
        await sleep(settleMs);
        pageRes = await call('knobPage', { page: p, autoFill: true });
        sig = pageSignature(pageRes.items);
        diagnostics.neededPageWait = true;
      }
      if (pageRes.paging?.pageNumber !== null && pageRes.paging?.pageNumber !== p) {
        break;
      }
      if (!pageRes.items?.length) break;
      pushPage(p, pageRes.items);
      actualEndPage = p;
      prevSig = sig;
    }
  } finally {
    if (diagnostics.editorOpenedByUs) {
      try {
        await call('knobFocus', { channel, slot, closeEditor: true, autoFill: false });
      } catch {
        // Best-effort cleanup
      }
    }
  }

  const complete = startPage === 1 && actualEndPage === totalPages && totalPages > 0;
  if (params.length > 0) {
    cache.set(key, {
      complete,
      startPage,
      endPage: actualEndPage,
      totalPages,
      params,
      diagnostics,
    });
  }

  const filtered = applyFilter(params, filter);
  return {
    channel: chLabel,
    slot,
    plugin,
    cached: false,
    totalPages,
    scannedPages: { start: startPage, end: actualEndPage },
    truncated: actualEndPage < totalPages,
    totalFound: params.length,
    matchedCount: filtered.length,
    diagnostics,
    params: filtered,
  };
}

function normalizeChangesInput(args) {
  const hasArray = Array.isArray(args.changes);
  const hasSingleTarget = args.param !== undefined || args.page !== undefined || args.knob !== undefined || args.knobSlot !== undefined;
  const hasSingleValue = args.normalized !== undefined || args.raw !== undefined || args.text !== undefined;
  if (hasArray && (hasSingleTarget || hasSingleValue)) {
    throw new Error('Specify either changes[] or single-parameter fields, not both');
  }
  const rawList = hasArray ? args.changes : [{
    param: args.param,
    page: args.page,
    knob: args.knob !== undefined ? args.knob : args.knobSlot,
    normalized: args.normalized,
    raw: args.raw,
    text: args.text,
  }];
  if (!rawList.length) throw new Error('changes must not be empty');

  return rawList.map((item, idx) => {
    const label = `change[${idx}]`;
    if (item.knob !== undefined && item.slot !== undefined && item.knob !== item.slot) {
      throw new Error(`${label}: knob and slot disagree`);
    }
    const knobNum = item.knob !== undefined ? item.knob : item.slot;
    const byName = item.param !== undefined;
    const byCoord = item.page !== undefined || knobNum !== undefined;
    if (byName && byCoord) throw new Error(`${label}: specify either param or (page, knob/slot), not both`);
    if (!byName && (item.page === undefined || knobNum === undefined)) {
      throw new Error(`${label}: specify param or both page and knob/slot`);
    }
    if (byName && (!String(item.param).trim())) throw new Error(`${label}: param must be non-empty`);
    if (byCoord && (!Number.isInteger(item.page) || item.page < 1 || !Number.isInteger(knobNum) || knobNum < 0 || knobNum > 63)) {
      throw new Error(`${label}: invalid page (>=1) or knob (0..63)`);
    }

    const modes = ['normalized', 'raw', 'text'].filter((k) => item[k] !== undefined);
    if (modes.length !== 1) throw new Error(`${label}: specify strictly one of normalized, raw or text`);
    const mode = modes[0];
    if (mode === 'normalized' && (typeof item.normalized !== 'number' || !Number.isFinite(item.normalized) || item.normalized < 0 || item.normalized > 1)) {
      throw new Error(`${label}: normalized must be 0..1`);
    }
    if (mode === 'raw' && (typeof item.raw !== 'number' || !Number.isFinite(item.raw))) {
      throw new Error(`${label}: raw must be a finite number`);
    }
    if (mode === 'text' && (typeof item.text !== 'string' || !item.text.trim())) {
      throw new Error(`${label}: text must be a non-empty string`);
    }

    return {
      by: byName ? 'name' : 'coord',
      param: byName ? String(item.param) : undefined,
      page: byName ? undefined : item.page,
      knob: byName ? undefined : knobNum,
      mode,
      requestedValue: item[mode],
    };
  });
}

function resolveChangeTargets(changes, scanParams, plugin) {
  const seenCoords = new Set();
  return changes.map((c, idx) => {
    let hit;
    if (c.by === 'coord') {
      hit = scanParams.find((p) => p.page === c.page && p.knob === c.knob);
      if (!hit) {
        throw new Error(`change[${idx}]: no parameter at page ${c.page}, knob ${c.knob} on ${plugin}`);
      }
    } else {
      const needle = c.param.toLowerCase();
      const exact = scanParams.filter((p) => String(p.title || '').toLowerCase() === needle);
      if (exact.length === 0) {
        const suggestions = scanParams
          .filter((p) => String(p.title || '').toLowerCase().includes(needle))
          .slice(0, 5)
          .map((p) => `${p.title} (page ${p.page}, knob ${p.knob})`);
        const hint = suggestions.length ? ` Closest matches: ${suggestions.join('; ')}` : '';
        throw new Error(`change[${idx}]: exact parameter "${c.param}" not found on ${plugin}.${hint}`);
      }
      if (exact.length > 1) {
        const list = exact.map((p) => `"${p.title}" (page ${p.page}, knob ${p.knob}, text=${JSON.stringify(p.text)})`).join('; ');
        throw new Error(`change[${idx}]: parameter "${c.param}" is ambiguous on ${plugin}; specify (page, knob). Candidates: ${list}`);
      }
      hit = exact[0];
    }

    const coordKey = `${hit.page}:${hit.knob}`;
    if (seenCoords.has(coordKey)) {
      throw new Error(`Duplicate target in batch: "${hit.title}" (page ${hit.page}, knob ${hit.knob})`);
    }
    seenCoords.add(coordKey);

    if (c.mode === 'raw' && hit.min !== null && hit.max !== null && (c.requestedValue < hit.min || c.requestedValue > hit.max)) {
      throw new Error(`change[${idx}] (${hit.title}): raw ${c.requestedValue} is outside [${hit.min}, ${hit.max}]`);
    }

    return {
      page: hit.page,
      knob: hit.knob,
      index: hit.index,
      title: hit.title,
      min: hit.min,
      max: hit.max,
      discrete: hit.discrete,
      mode: c.mode,
      requestedValue: c.requestedValue,
      before: {
        raw: hit.raw,
        normalized: hit.normalized,
        text: hit.text,
      },
    };
  });
}

export async function restoreKnob(call, target) {
  if (target.before.raw === null || target.before.raw === undefined) return;
  try {
    await call('knobSet', {
      page: target.page,
      knob: target.knob,
      expectedTitle: target.title,
      raw: target.before.raw,
      autoFill: true,
    });
  } catch {
    // best-effort restore
  }
}

export async function applyTextTarget(call, target) {
  let probes = 0;

  // 1. Always try native Studio One alias.fromString first.
  const nativeRes = await call('knobSet', {
    page: target.page,
    knob: target.knob,
    expectedTitle: target.title,
    text: target.requestedValue,
    autoFill: true,
  });
  probes++;
  if (!nativeRes.unsupportedFromString && textMatchesTarget(nativeRes.after?.text, target.requestedValue)) {
    return { result: nativeRes, strategy: 'fromString', probes };
  }

  // 2. Discrete small integer switches: exact step scan without binary search.
  if (target.discrete && target.min !== null && target.max !== null) {
    const seenOptions = [];
    for (let v = target.min; v <= target.max; v++) {
      const stepRes = await call('knobSet', {
        page: target.page,
        knob: target.knob,
        expectedTitle: target.title,
        raw: v,
        autoFill: true,
      });
      probes++;
      const label = stepRes.after?.text ?? String(v);
      seenOptions.push(`${v}: ${JSON.stringify(label)}`);
      if (textMatchesTarget(label, target.requestedValue)) {
        return { result: stepRes, strategy: 'discreteScan', probes };
      }
    }
    const targetNum = parseNumericText(target.requestedValue);
    if (!(target.max - target.min === 1 && targetNum)) {
      await restoreKnob(call, target);
      throw new Error(`Discrete parameter "${target.title}" has no option matching ${JSON.stringify(target.requestedValue)}. Options: ${seenOptions.join(', ')}`);
    }
  }

  // 3. Continuous fallback: monotonic binary search on normalized 0..1.
  const wanted = parseNumericText(target.requestedValue);
  if (!wanted) {
    await restoreKnob(call, target);
    throw new Error(`Cannot parse numeric target from ${JSON.stringify(target.requestedValue)} for "${target.title}", and native fromString returned ${JSON.stringify(nativeRes.after?.text)}`);
  }

  const probeNorm = async (n) => {
    const clamped = Math.max(0, Math.min(1, n));
    const res = await call('knobSet', {
      page: target.page,
      knob: target.knob,
      expectedTitle: target.title,
      normalized: clamped,
      autoFill: true,
    });
    probes++;
    const parsed = parseNumericText(res.after?.text);
    return { res, parsed, n: clamped };
  };

  const p0 = await probeNorm(0);
  const p1 = await probeNorm(1);
  const pMid = await probeNorm(0.5);

  if (!p0.parsed || !p1.parsed || !pMid.parsed) {
    await restoreKnob(call, target);
    throw new Error(`Cannot run binary search on "${target.title}": non-numeric display values (${JSON.stringify([p0.res.after?.text, pMid.res.after?.text, p1.res.after?.text])})`);
  }
  if ((p0.parsed.family && wanted.family && p0.parsed.family !== wanted.family) ||
      (p1.parsed.family && wanted.family && p1.parsed.family !== wanted.family)) {
    await restoreKnob(call, target);
    throw new Error(`Unit mismatch for "${target.title}": wanted ${JSON.stringify(target.requestedValue)}, got ${JSON.stringify([p0.res.after?.text, p1.res.after?.text])}`);
  }

  const v0 = p0.parsed.num;
  const vM = pMid.parsed.num;
  const v1 = p1.parsed.num;
  const eps = 1e-6;
  const inc = v1 > v0 && vM >= v0 - eps && v1 >= vM - eps;
  const dec = v0 > v1 && vM <= v0 + eps && v1 <= vM + eps;
  if (!inc && !dec) {
    await restoreKnob(call, target);
    throw new Error(`Non-monotonic parameter "${target.title}" (${v0}, ${vM}, ${v1}); set by normalized or raw instead`);
  }

  const loBound = Math.min(v0, v1);
  const hiBound = Math.max(v0, v1);
  const tol = Math.max(0.01, Math.abs(wanted.num) * 0.005);
  if (wanted.num < loBound - tol || wanted.num > hiBound + tol) {
    await restoreKnob(call, target);
    throw new Error(`Target ${JSON.stringify(target.requestedValue)} is outside "${target.title}" range [${p0.res.after?.text} .. ${p1.res.after?.text}]`);
  }

  let best = [p0, pMid, p1].reduce((a, b) =>
    Math.abs(b.parsed.num - wanted.num) < Math.abs(a.parsed.num - wanted.num) ? b : a);
  if (textMatchesTarget(best.res.after?.text, target.requestedValue)) {
    const finalRes = best.n === pMid.n ? pMid.res : (await probeNorm(best.n)).res;
    return { result: finalRes, strategy: 'binarySearch', probes };
  }

  let lo = 0;
  let hi = 1;
  if (inc) {
    if (wanted.num < vM) hi = 0.5;
    else lo = 0.5;
  } else {
    if (wanted.num > vM) hi = 0.5;
    else lo = 0.5;
  }

  for (let iter = 0; iter < 12; iter++) {
    const mid = (lo + hi) / 2;
    const cur = await probeNorm(mid);
    if (!cur.parsed) {
      await restoreKnob(call, target);
      throw new Error(`Binary search aborted on "${target.title}": non-numeric text ${JSON.stringify(cur.res.after?.text)}`);
    }
    if (Math.abs(cur.parsed.num - wanted.num) < Math.abs(best.parsed.num - wanted.num)) {
      best = cur;
    }
    if (textMatchesTarget(cur.res.after?.text, target.requestedValue)) {
      return { result: cur.res, strategy: 'binarySearch', probes };
    }
    if (inc ? cur.parsed.num < wanted.num : cur.parsed.num > wanted.num) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const finalCheck = best.res;
  if (finalCheck.after?.raw !== best.res.after?.raw || !textMatchesTarget(best.res.after?.text, target.requestedValue)) {
    // Re-apply best exact position found so the knob lands on the closest point
    const settled = await probeNorm(best.n);
    return { result: settled.res, strategy: 'binarySearch', probes };
  }
  return { result: finalCheck, strategy: 'binarySearch', probes };
}

function sameRawValue(a, b) {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-6;
  return (a ?? null) === (b ?? null);
}

async function readTargetPages(call, targets, firstPageRes = null) {
  const byCoord = new Map();
  const uniquePages = [...new Set(targets.map((t) => t.page))];
  for (const p of uniquePages) {
    let pageData = null;
    if (firstPageRes && (firstPageRes.paging?.pageNumber === p || (uniquePages.length === 1 && firstPageRes.items?.length))) {
      pageData = firstPageRes;
    } else {
      pageData = await call('knobPage', { page: p, autoFill: true });
    }
    for (const item of pageData?.items || []) {
      byCoord.set(`${p}:${item.knob}`, {
        title: item.title,
        raw: item.raw ?? item.value,
        normalized: item.normalized ?? null,
        text: item.text,
      });
    }
  }
  return byCoord;
}

/**
 * Two-phase batch/single parameter writer for plug-ins via Control Link GenericMapping.
 */
export async function setPluginKnobs(call, args, deps = {}) {
  const {
    channel,
    slot,
    preview,
    planId,
    confirm,
    allowEditorFallback = true,
  } = args;
  const {
    now = () => Date.now(),
    sleep = defaultSleep,
    settleMs = 100,
    statusFn = bridgeStatus,
  } = deps;

  if (typeof preview !== 'boolean') throw new Error('preview (true/false) is required');
  const changes = normalizeChangesInput(args);
  const { session, document } = statusFn();
  const chKey = channelKey(channel);
  const normalizedInputs = changes.map((c) => [c.by, c.param ?? [c.page, c.knob], c.mode, c.requestedValue]);
  const currentTime = now();
  for (const [id, entry] of plans) {
    if (entry.until < currentTime) plans.delete(id);
  }

  if (preview === true) {
    let scan = await scanPluginKnobs(
      call,
      { channel, slot, refresh: false, maxPages: 50, allowEditorFallback },
      { sleep, settleMs, statusFn },
    );
    let resolved = resolveChangeTargets(changes, scan.params, scan.plugin);

    // On cache hit, refresh only the target pages/knobs instead of re-scanning all pages.
    if (scan.cached) {
      let focusCtx = null;
      let needsFullRefresh = false;
      try {
        focusCtx = await focusSlot(call, {
          channel,
          slot,
          plugin: scan.plugin,
          startPage: resolved[0].page,
          allowEditorFallback,
          sleep,
          settleMs,
        });
        const liveByCoord = await readTargetPages(call, resolved, focusCtx.firstPageRes);
        for (const r of resolved) {
          const live = liveByCoord.get(`${r.page}:${r.knob}`);
          if (!live || String(live.title || '').toLowerCase() !== String(r.title || '').toLowerCase()) {
            needsFullRefresh = true;
            break;
          }
          r.before = { raw: live.raw, normalized: live.normalized, text: live.text };
        }
        scan = { ...scan, diagnostics: focusCtx.diagnostics };
      } finally {
        if (focusCtx?.diagnostics?.editorOpenedByUs) {
          try {
            await call('knobFocus', { channel, slot, closeEditor: true, autoFill: false });
          } catch {
            // best-effort cleanup
          }
        }
      }
      if (needsFullRefresh) {
        scan = await scanPluginKnobs(
          call,
          { channel, slot, refresh: true, maxPages: 50, allowEditorFallback },
          { sleep, settleMs, statusFn },
        );
        resolved = resolveChangeTargets(changes, scan.params, scan.plugin);
      }
    }

    const beforeState = resolved.map((r) => [r.page, r.knob, r.title, r.before.raw]);
    const key = JSON.stringify([session, document, chKey, slot, scan.plugin, normalizedInputs, beforeState]);
    const id = randomUUID();
    if (plans.size >= 64) plans.delete(plans.keys().next().value);
    plans.set(id, {
      key,
      session,
      document,
      channelKey: chKey,
      channelLabel: scan.channel,
      slot,
      plugin: scan.plugin,
      normalizedInputs,
      resolved,
      until: currentTime + PLAN_TTL_MS,
    });
    return {
      preview: true,
      planId: id,
      expiresInSeconds: PLAN_TTL_MS / 1000,
      channel: scan.channel,
      slot,
      plugin: scan.plugin,
      diagnostics: scan.diagnostics,
      changes: resolved.map((r) => ({
        page: r.page,
        knob: r.knob,
        index: r.index,
        param: r.title,
        discrete: r.discrete,
        min: r.min,
        max: r.max,
        before: r.before,
        requested: { [r.mode]: r.requestedValue },
      })),
    };
  }

  const plan = planId ? plans.get(planId) : null;
  const inputsKey = JSON.stringify(normalizedInputs);
  if (
    confirm !== true ||
    !plan ||
    plan.until < currentTime ||
    plan.session !== session ||
    plan.document !== document ||
    plan.channelKey !== chKey ||
    plan.slot !== slot ||
    JSON.stringify(plan.normalizedInputs) !== inputsKey
  ) {
    throw new Error('Missing or stale preview. Repeat preview=true, then confirm=true with planId.');
  }

  const song = await call('song');
  if (!song?.transport || song.transport.playing || song.transport.recording) {
    throw new Error('Stop transport before editing');
  }

  const insertsRes = await call('inserts', { channel });
  if (Array.isArray(insertsRes) && insertsRes.length>1) throw new Error('Ambiguous insert rack. Refresh live_channels.');
  const chEntry = Array.isArray(insertsRes) ? insertsRes[0] : null;
  const slotEntry = chEntry?.inserts?.find((x) => x.slot === slot);
  if (!slotEntry || slotEntry.name !== plan.plugin) {
    throw new Error('Missing or stale preview. Repeat preview=true, then confirm=true with planId.');
  }

  const resolved = plan.resolved;
  const focusCtx = await focusSlot(call, {
    channel,
    slot,
    plugin: plan.plugin,
    startPage: resolved[0].page,
    allowEditorFallback,
    sleep,
    settleMs,
  });

  const applied = [];
  const touchedPages = new Set();

  try {
    // Targeted drift check on only the planned pages/knobs inside the same focus session.
    const liveByCoord = await readTargetPages(call, resolved, focusCtx.firstPageRes);
    for (const target of resolved) {
      const live = liveByCoord.get(`${target.page}:${target.knob}`);
      if (
        !live ||
        String(live.title || '').toLowerCase() !== String(target.title || '').toLowerCase() ||
        !sameRawValue(live.raw, target.before.raw)
      ) {
        throw new Error('Missing or stale preview. Repeat preview=true, then confirm=true with planId.');
      }
    }

    plans.delete(planId);

    for (const target of resolved) {
      let writeRes;
      let strategy;
      let probes = 1;
      if (target.mode === 'text') {
        const out = await applyTextTarget(call, target);
        writeRes = out.result;
        strategy = out.strategy;
        probes = out.probes;
      } else {
        writeRes = await call('knobSet', {
          page: target.page,
          knob: target.knob,
          expectedTitle: target.title,
          [target.mode]: target.requestedValue,
          autoFill: true,
        });
        strategy = target.mode;
      }
      touchedPages.add(target.page);
      applied.push({
        page: target.page,
        knob: target.knob,
        index: target.index,
        param: target.title,
        mode: target.mode,
        strategy,
        writeMethod: writeRes.writeMethod,
        probes,
        before: target.before,
        after: writeRes.after,
      });
    }

    // Read back final state per modified page to verify values stuck cleanly
    const verifiedByCoord = new Map();
    for (const p of touchedPages) {
      const pageData = await call('knobPage', { page: p, autoFill: true });
      for (const item of pageData.items || []) {
        verifiedByCoord.set(`${p}:${item.knob}`, {
          raw: item.raw ?? item.value,
          normalized: item.normalized ?? null,
          text: item.text,
        });
      }
    }
    for (const row of applied) {
      const readback = verifiedByCoord.get(`${row.page}:${row.knob}`);
      if (readback) row.after = readback;
    }
  } finally {
    if (focusCtx.diagnostics.editorOpenedByUs) {
      try {
        await call('knobFocus', { channel, slot, closeEditor: true, autoFill: false });
      } catch {
        // best-effort cleanup
      }
    }
  }

  const cachePrefix = `${session || 'nosess'}:${document || 'nodoc'}:${chKey}:${slot}:${plan.plugin}`;
  cache.delete(cachePrefix);

  return {
    preview: false,
    channel: plan.channelLabel,
    slot,
    plugin: plan.plugin,
    diagnostics: focusCtx.diagnostics,
    applied,
  };
}
