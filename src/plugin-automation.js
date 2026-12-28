import { randomUUID } from 'node:crypto';
import { bridgeStatus } from './bridge.js';
import { manyToSeconds } from './time.js';
import {
  applyTextTarget,
  channelKey,
  clearKnobCache,
  focusSlot,
  restoreKnob,
  scanPluginKnobs,
} from './knobs.js';

const plans = new Map();
const PLAN_TTL_MS = 120000;
const CURVE_TYPES = new Set(['linear', 'hold', 'ease', 'exp', 'log']);
const AUTOMATION_MODES = new Set(['latch', 'write']);
const END_MODES = new Set(['read', 'restore']);
const WRITE_STRATEGIES = new Set(['element', 'alias']);
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function clearPluginAutomationPlans() {
  plans.clear();
}

/**
 * Evaluate a piecewise time curve at time `t`, clamping flat past endpoints.
 */
export function evalCurve(points, t) {
  if (!Array.isArray(points) || !points.length) return 0;
  if (t <= points[0].t) return points[0].v;
  for (let i = 1; i < points.length; i++) {
    if (t <= points[i].t) {
      const a = points[i - 1];
      const b = points[i];
      if (b.t === a.t || t === b.t) return b.v;
      const kind = a.curve || 'linear';
      if (kind === 'hold') return a.v;
      const u = (t - a.t) / (b.t - a.t);
      let shaped = u;
      if (kind === 'ease') shaped = u * u * (3 - 2 * u);
      else if (kind === 'exp') shaped = u * u;
      else if (kind === 'log') shaped = 1 - (1 - u) * (1 - u);
      return a.v + shaped * (b.v - a.v);
    }
  }
  return points[points.length - 1].v;
}

function validatePointsShape(points) {
  if (!Array.isArray(points) || points.length < 2 || points.length > 64) {
    throw new Error('points must be an array of 2..64 keyframes { at, normalized | raw | text, curve? }');
  }
  return points.map((pt, idx) => {
    const label = `point[${idx}]`;
    if (!pt || typeof pt !== 'object') throw new Error(`${label} must be an object`);
    const validAt =
      (typeof pt.at === 'number' && Number.isFinite(pt.at) && pt.at >= 0) ||
      (typeof pt.at === 'string' && pt.at.trim().length > 0);
    if (!validAt) throw new Error(`${label}: at must be seconds >= 0 or bar.beat string (e.g. "9.1.1.0")`);

    const modes = ['normalized', 'raw', 'text'].filter((k) => pt[k] !== undefined);
    if (modes.length !== 1) throw new Error(`${label}: specify strictly one of normalized, raw or text`);
    const valueMode = modes[0];
    if (
      valueMode === 'normalized' &&
      (typeof pt.normalized !== 'number' || !Number.isFinite(pt.normalized) || pt.normalized < 0 || pt.normalized > 1)
    ) {
      throw new Error(`${label}: normalized must be 0..1`);
    }
    if (valueMode === 'raw' && (typeof pt.raw !== 'number' || !Number.isFinite(pt.raw))) {
      throw new Error(`${label}: raw must be a finite number`);
    }
    if (valueMode === 'text' && (typeof pt.text !== 'string' || !pt.text.trim())) {
      throw new Error(`${label}: text must be a non-empty string`);
    }

    const curve = pt.curve ?? 'linear';
    if (!CURVE_TYPES.has(curve)) {
      throw new Error(`${label}: invalid curve "${curve}" (use linear, hold, ease, exp, log)`);
    }
    return {
      at: pt.at,
      valueMode,
      requestedValue: pt[valueMode],
      curve,
    };
  });
}

function resolveSingleTarget(args, scanParams, plugin) {
  const knobNum = args.knob !== undefined ? args.knob : args.knobSlot;
  const byName = args.param !== undefined;
  const byCoord = args.page !== undefined || knobNum !== undefined;
  if (byName && byCoord) {
    throw new Error('Specify either param or (page, knob/knobSlot), not both');
  }
  if (!byName && (args.page === undefined || knobNum === undefined)) {
    throw new Error('Specify param or both page and knob/knobSlot');
  }
  if (byName && !String(args.param).trim()) {
    throw new Error('param must be a non-empty string');
  }
  if (byCoord && (!Number.isInteger(args.page) || args.page < 1 || !Number.isInteger(knobNum) || knobNum < 0 || knobNum > 63)) {
    throw new Error('Invalid page (>=1) or knob/knobSlot (0..63)');
  }

  let hit;
  if (!byName) {
    hit = scanParams.find((p) => p.page === args.page && p.knob === knobNum);
    if (!hit) {
      throw new Error(`No parameter at page ${args.page}, knob ${knobNum} on ${plugin}`);
    }
  } else {
    const needle = String(args.param).toLowerCase();
    const exact = scanParams.filter((p) => String(p.title || '').toLowerCase() === needle);
    if (exact.length === 0) {
      const suggestions = scanParams
        .filter((p) => String(p.title || '').toLowerCase().includes(needle))
        .slice(0, 5)
        .map((p) => `${p.title} (page ${p.page}, knob ${p.knob})`);
      const hint = suggestions.length ? ` Closest matches: ${suggestions.join('; ')}` : '';
      throw new Error(`Exact parameter "${args.param}" not found on ${plugin}.${hint}`);
    }
    if (exact.length > 1) {
      const list = exact
        .map((p) => `"${p.title}" (page ${p.page}, knob ${p.knob}, text=${JSON.stringify(p.text)})`)
        .join('; ');
      throw new Error(`Parameter "${args.param}" is ambiguous on ${plugin}; specify (page, knob). Candidates: ${list}`);
    }
    hit = exact[0];
  }

  return {
    page: hit.page,
    knob: hit.knob,
    index: hit.index,
    title: hit.title,
    min: hit.min,
    max: hit.max,
    discrete: hit.discrete,
    before: {
      raw: hit.raw,
      normalized: hit.normalized,
      text: hit.text,
    },
  };
}

function toNormalizedValue(raw, target) {
  if (target.min !== null && target.max !== null && target.max > target.min) {
    return Math.max(0, Math.min(1, (raw - target.min) / (target.max - target.min)));
  }
  return null;
}

function toRawValue(normalized, target) {
  if (target.min !== null && target.max !== null && target.max > target.min) {
    const raw = target.min + normalized * (target.max - target.min);
    return target.discrete ? Math.round(raw) : raw;
  }
  return null;
}

/**
 * Two-phase real-time automation writer for insert/VST3 plug-in parameters via the
 * StudioOneMCP 20 ms Auto-Fill runner.
 */
export async function writePluginAutomation(call, args, deps = {}) {
  const {
    channel,
    slot,
    mode = 'latch',
    endMode = 'read',
    verifyEnvelope = true,
    writeStrategy = 'element',
    preview,
    planId,
    confirm,
    allowEditorFallback = true,
  } = args;
  const {
    now = () => Date.now(),
    sleep = defaultSleep,
    settleMs = 250,
    pollMs = 150,
    statusFn = bridgeStatus,
  } = deps;

  if (typeof preview !== 'boolean') throw new Error('preview (true/false) is required');
  if (!AUTOMATION_MODES.has(mode)) throw new Error('mode must be "latch" or "write"');
  if (!END_MODES.has(endMode)) throw new Error('endMode must be "read" or "restore"');
  if (!WRITE_STRATEGIES.has(writeStrategy)) throw new Error('writeStrategy must be "element" or "alias"');
  if (!Number.isInteger(slot) || slot < 0 || slot > 15) throw new Error('slot must be an integer 0..15');

  const validatedPoints = validatePointsShape(args.points);

  const song = await call('song');
  if (!song?.transport || song.transport.playing || song.transport.recording) {
    throw new Error('Stop playback before automating plug-in parameters');
  }
  const beforePos = song.transport.position?.seconds ?? 0;

  const times = validatedPoints.map((p) => p.at);
  if (new Set(times.map((x) => String(x))).size !== times.length) {
    throw new Error('points must have distinct time positions');
  }
  const seconds = await manyToSeconds(call, times);
  if (
    !Array.isArray(seconds) ||
    seconds.length !== validatedPoints.length ||
    seconds.some((t) => typeof t !== 'number' || !Number.isFinite(t) || t < 0) ||
    new Set(seconds.map((t) => Math.round(t * 1e6))).size !== seconds.length
  ) {
    throw new Error('Invalid or duplicate point times');
  }

  const timedPoints = validatedPoints
    .map((pt, i) => ({ ...pt, t: Math.round(seconds[i] * 1000) / 1000 }))
    .sort((a, b) => a.t - b.t);
  const from = timedPoints[0].t;
  const to = timedPoints[timedPoints.length - 1].t;
  const durationSeconds = Math.round((to - from) * 1000) / 1000;
  if (durationSeconds <= 0) throw new Error('points must span non-zero time');
  if (durationSeconds > 600) throw new Error('At most 600 seconds per pass (real-time playback)');

  const scan = await scanPluginKnobs(
    call,
    { channel, slot, refresh: true, maxPages: 50, allowEditorFallback },
    { sleep, settleMs, statusFn },
  );
  const target = resolveSingleTarget(args, scan.params, scan.plugin);

  for (let i = 0; i < timedPoints.length; i++) {
    const pt = timedPoints[i];
    if (
      pt.valueMode === 'raw' &&
      target.min !== null &&
      target.max !== null &&
      (pt.requestedValue < target.min || pt.requestedValue > target.max)
    ) {
      throw new Error(`point[${i}]: raw ${pt.requestedValue} is outside [${target.min}, ${target.max}]`);
    }
    if (pt.valueMode === 'normalized' && (target.min === null || target.max === null) && target.before.normalized === null) {
      // Allow normalized directly; BridgeComponent uses alias.setNormalized when available.
    }
    if (pt.valueMode === 'raw' && !target.discrete && target.min === null && target.max === null) {
      // Allowed when raw mode is used.
    }
  }

  const { session, document } = statusFn();
  const planKey = JSON.stringify([
    session,
    document,
    channelKey(channel),
    slot,
    scan.plugin,
    target.page,
    target.knob,
    target.title,
    target.before.raw,
    mode,
    endMode,
    writeStrategy,
    timedPoints.map((p) => [p.t, p.valueMode, p.requestedValue, p.curve]),
  ]);

  const currentTime = now();
  for (const [id, entry] of plans) {
    if (entry.until < currentTime) plans.delete(id);
  }

  if (preview === true) {
    const id = randomUUID();
    if (plans.size >= 64) plans.delete(plans.keys().next().value);
    plans.set(id, { key: planKey, until: currentTime + PLAN_TTL_MS });
    return {
      preview: true,
      planId: id,
      expiresInSeconds: PLAN_TTL_MS / 1000,
      channel: scan.channel,
      slot,
      plugin: scan.plugin,
      param: target.title,
      page: target.page,
      knob: target.knob,
      index: target.index,
      discrete: target.discrete,
      min: target.min,
      max: target.max,
      before: target.before,
      mode,
      endMode,
      writeStrategy,
      verifyEnvelope,
      from,
      to,
      durationSeconds,
      points: timedPoints.map((p) => ({
        at: p.at,
        seconds: p.t,
        curve: p.curve,
        [p.valueMode]: p.requestedValue,
      })),
      hasTextPoints: timedPoints.some((p) => p.valueMode === 'text'),
      diagnostics: scan.diagnostics,
      warning: 'Applying will play the song audibly in real time across [from, to] to record automation.',
    };
  }

  if (confirm !== true || !planId || plans.get(planId)?.key !== planKey) {
    throw new Error('Missing or stale preview. Repeat preview=true, then confirm=true with planId.');
  }
  plans.delete(planId);

  const focusCtx = await focusSlot(call, {
    channel,
    slot,
    plugin: scan.plugin,
    startPage: target.page,
    allowEditorFallback,
    sleep,
    settleMs,
  });

  let passStarted = false;
  let passId = null;

  try {
    // Pre-resolve any "text" keyframes once before playback begins, then restore original knob state.
    const textCache = new Map();
    const hasText = timedPoints.some((p) => p.valueMode === 'text');
    if (hasText) {
      try {
        for (const pt of timedPoints) {
          if (pt.valueMode !== 'text' || textCache.has(pt.requestedValue)) continue;
          const resolved = await applyTextTarget(call, {
            ...target,
            mode: 'text',
            requestedValue: pt.requestedValue,
          });
          const after = resolved.result?.after;
          textCache.set(pt.requestedValue, {
            raw: after?.raw ?? null,
            normalized: after?.normalized ?? (after?.raw !== null && after?.raw !== undefined ? toNormalizedValue(after.raw, target) : null),
            text: after?.text ?? null,
            strategy: resolved.strategy,
          });
        }
      } finally {
        await restoreKnob(call, target);
      }
    }

    const useRaw =
      target.discrete ||
      (timedPoints.every((p) => p.valueMode === 'raw') && (target.min === null || target.max === null)) ||
      (target.min === null && target.max === null && timedPoints.some((p) => p.valueMode === 'text' && textCache.get(p.requestedValue)?.normalized === null));
    const valueKind = useRaw ? 'raw' : 'normalized';

    const bridgePoints = timedPoints.map((pt) => {
      let v;
      let resolvedText = null;
      if (pt.valueMode === 'text') {
        const hit = textCache.get(pt.requestedValue);
        resolvedText = hit?.text ?? pt.requestedValue;
        v = valueKind === 'raw' ? hit?.raw : hit?.normalized;
        if ((v === null || v === undefined) && valueKind === 'raw' && hit?.normalized !== null && hit?.normalized !== undefined) {
          v = toRawValue(hit.normalized, target);
        }
        if ((v === null || v === undefined) && valueKind === 'normalized' && hit?.raw !== null && hit?.raw !== undefined) {
          v = toNormalizedValue(hit.raw, target);
        }
      } else if (pt.valueMode === 'normalized') {
        v = valueKind === 'normalized' ? pt.requestedValue : toRawValue(pt.requestedValue, target);
      } else {
        v = valueKind === 'raw' ? pt.requestedValue : toNormalizedValue(pt.requestedValue, target);
      }
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw new Error(`Could not convert point at ${pt.t}s (${pt.valueMode}=${JSON.stringify(pt.requestedValue)}) to ${valueKind}`);
      }
      return {
        t: pt.t,
        v,
        curve: pt.curve,
        at: pt.at,
        requested: { [pt.valueMode]: pt.requestedValue },
        resolvedText,
      };
    });

    const runnerEndMode = verifyEnvelope ? 'read' : endMode;
    const startRes = await call('knobAutoStart', {
      channel,
      page: target.page,
      knob: target.knob,
      expectedTitle: target.title,
      mode,
      endMode: runnerEndMode,
      valueKind,
      writeStrategy,
      points: bridgePoints.map(({ t, v, curve }) => ({ t, v, curve })),
    });
    passStarted = true;
    passId = startRes.id;

    const maxWaitMs = Math.ceil((durationSeconds + 20) * 1000);
    const waitDeadline = Date.now() + maxWaitMs;
    let finalStatus = null;

    for (;;) {
      await sleep(pollMs);
      finalStatus = await call('knobAutoStatus', { id: passId });
      if (finalStatus.state !== 'running') break;
      if (Date.now() > waitDeadline) {
        finalStatus = await call('knobAutoStop', { id: passId });
        throw new Error(`Plug-in automation timed out after ${Math.round(maxWaitMs / 1000)}s`);
      }
    }
    passStarted = false;

    if (finalStatus.state !== 'done' && finalStatus.state !== 'done_with_warnings') {
      const warnSuffix = finalStatus.restoreFailures?.length
        ? ` | restoreFailures: ${finalStatus.restoreFailures.join(', ')}`
        : '';
      throw new Error(`Plug-in automation ${finalStatus.state}: ${finalStatus.error || 'unknown error'}${warnSuffix}`);
    }

    let envelopeRecorded = null;
    let verification = { checked: false, envelopeRecorded: null, probes: [] };
    let finalAutoModeAfter = finalStatus.automationModeAfter;

    if (verifyEnvelope) {
      const curvePts = bridgePoints.map(({ t, v, curve }) => ({ t, v, curve }));
      const tStart = from;
      const tMid = Math.round(((from + to) / 2) * 1000) / 1000;
      const expStart = evalCurve(curvePts, tStart);
      const expMid = evalCurve(curvePts, tMid);
      const expEnd = curvePts[curvePts.length - 1].v;
      const span = Math.max(
        Math.abs(expEnd - expStart),
        Math.abs(expEnd - expMid),
        Math.abs(expMid - expStart),
      );

      try {
        await call('setTransport', { positionSeconds: tStart });
        const startRead = await call('knobInspect', {
          page: target.page,
          knob: target.knob,
          expectedTitle: target.title,
          autoFill: true,
        });
        await call('setTransport', { positionSeconds: tMid });
        const midRead = await call('knobInspect', {
          page: target.page,
          knob: target.knob,
          expectedTitle: target.title,
          autoFill: true,
        });

        const readVal = (meta) => {
          if (!meta) return null;
          if (valueKind === 'raw') return meta.raw ?? null;
          if (typeof meta.normalized === 'number') return meta.normalized;
          return typeof meta.raw === 'number' ? toNormalizedValue(meta.raw, target) : null;
        };
        const actualStart = readVal(startRead);
        const actualMid = readVal(midRead);
        const endVal = Array.isArray(finalStatus.last) && typeof finalStatus.last[1] === 'number'
          ? finalStatus.last[1]
          : expEnd;

        const probes = [
          {
            label: 'start',
            seconds: tStart,
            expected: Math.round(expStart * 100000) / 100000,
            actual: actualStart !== null ? Math.round(actualStart * 100000) / 100000 : null,
            text: startRead?.text ?? null,
          },
          {
            label: 'mid',
            seconds: tMid,
            expected: Math.round(expMid * 100000) / 100000,
            actual: actualMid !== null ? Math.round(actualMid * 100000) / 100000 : null,
            text: midRead?.text ?? null,
          },
        ];

        if (span < 1e-4) {
          envelopeRecorded = null;
          verification = {
            checked: true,
            envelopeRecorded: null,
            reason: 'flat_curve',
            probes,
          };
        } else {
          const tol = target.discrete
            ? 0.5
            : valueKind === 'normalized'
              ? Math.max(0.005, span * 0.05)
              : Math.max(1, span * 0.05);
          const movedFromEnd =
            (actualStart !== null && Math.abs(actualStart - endVal) > tol) ||
            (actualMid !== null && Math.abs(actualMid - endVal) > tol);
          envelopeRecorded = Boolean(movedFromEnd);
          verification = {
            checked: true,
            envelopeRecorded,
            tolerance: Math.round(tol * 100000) / 100000,
            endValue: Math.round(endVal * 100000) / 100000,
            probes,
          };
        }
      } finally {
        try {
          await call('setTransport', { positionSeconds: beforePos });
        } catch {
          // best-effort playhead restore
        }
        if (endMode === 'restore') {
          try {
            const rstMode = await call('setAutomation', {
              channel,
              mode: startRes.beforeAutoMode || 'off',
            });
            if (rstMode?.after) finalAutoModeAfter = rstMode.after;
          } catch {
            // best-effort automation mode restore
          }
        }
      }
    }

    clearKnobCache();

    const resultState = envelopeRecorded === false ? 'no_envelope' : finalStatus.state;
    const warning =
      envelopeRecorded === false
        ? 'Parameter moved in real time, but Studio Pro did not record an automation envelope (Read-mode readback at start and midpoint stayed at the final value). Try mode="write" or check plugin/host automation state.'
        : null;

    return {
      preview: false,
      id: finalStatus.id,
      state: resultState,
      envelopeRecorded,
      verification,
      ...(warning ? { warning } : {}),
      channel: scan.channel,
      slot,
      plugin: scan.plugin,
      param: target.title,
      page: target.page,
      knob: target.knob,
      mode,
      endMode,
      automationModeAfter: finalAutoModeAfter,
      valueKind,
      writeStrategy,
      writeMethod: finalStatus.writeMethod ?? null,
      from,
      to,
      durationSeconds,
      ticks: finalStatus.ticks ?? null,
      writes: finalStatus.writes ?? 0,
      avgStepMs: finalStatus.avgStepMs ?? null,
      first: finalStatus.first ?? null,
      last: finalStatus.last ?? null,
      elapsedMs: finalStatus.elapsedMs ?? null,
      restoreFailures: finalStatus.restoreFailures ?? [],
      resolvedPoints: bridgePoints.map((p) => ({
        at: p.at,
        seconds: p.t,
        curve: p.curve,
        [valueKind]: Math.round(p.v * 100000) / 100000,
        ...(p.resolvedText ? { resolvedText: p.resolvedText } : {}),
      })),
      diagnostics: focusCtx.diagnostics,
      note:
        envelopeRecorded === false
          ? warning
          : 'Recorded live in ' + mode + ' mode via 20ms in-bridge runner (~50 Hz); channel automation set to ' + finalAutoModeAfter + '. live_undo reverts the pass.',
    };
  } catch (err) {
    if (passStarted) {
      try {
        await call('knobAutoStop', passId ? { id: passId } : {});
      } catch {
        // Best-effort abort cleanup
      }
    }
    throw err;
  } finally {
    if (focusCtx.diagnostics.editorOpenedByUs) {
      try {
        await call('knobFocus', { channel, slot, closeEditor: true, autoFill: false });
      } catch {
        // Best-effort editor cleanup
      }
    }
  }
}
