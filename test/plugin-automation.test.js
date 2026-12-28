import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deviceDir, fakeDocument, fakeHost, fakeMixer, MAILBOX } from './helpers/s1host.js';
import {
  clearKnobCache,
  clearKnobPlans,
} from '../src/knobs.js';
import {
  clearPluginAutomationPlans,
  evalCurve,
  writePluginAutomation,
} from '../src/plugin-automation.js';

const plain = (v) => JSON.parse(JSON.stringify(v));

function loadFullAutoVm({
  channels,
  pages = [],
  focus = null,
  bpm = 120,
  recordEnvelope = false,
  allowElementSetParam = true,
  initialTransport = { positionSeconds: 1.5, loop: true, precount: true, preroll: false },
} = {}) {
  const doc = fakeDocument({ title: 'AutoTest', tempo: bpm });
  const tp = doc.urls['://hostapp/DocumentManager/ActiveDocument/Environment/TransportPanel'];
  const p = (n) => tp.findParameter(n);
  p('primaryTime').setValue(initialTransport.positionSeconds ?? 0);
  p('loop').setValue(initialTransport.loop ? 1 : 0);
  p('precount').setValue(initialTransport.precount ? 1 : 0);
  p('preroll').setValue(initialTransport.preroll ? 1 : 0);

  const envelopePoints = [];
  const sampleEnvelopeAt = (sec) => {
    if (!recordEnvelope || !envelopePoints.length) return;
    if (mixer.elements[0]?.params?.automationMode !== 1) return; // Read mode = 1
    let hit = envelopePoints[0][1];
    if (sec <= envelopePoints[0][0]) {
      hit = envelopePoints[0][1];
    } else if (sec >= envelopePoints[envelopePoints.length - 1][0]) {
      hit = envelopePoints[envelopePoints.length - 1][1];
    } else {
      for (let k = 1; k < envelopePoints.length; k++) {
        if (sec <= envelopePoints[k][0]) {
          const [t0, v0] = envelopePoints[k - 1];
          const [t1, v1] = envelopePoints[k];
          hit = t1 === t0 ? v1 : v0 + ((sec - t0) / (t1 - t0)) * (v1 - v0);
          break;
        }
      }
    }
    const targetEntry = pages[0]?.[0];
    if (targetEntry) {
      targetEntry.value = hit;
      if (targetEntry.format) targetEntry.text = targetEntry.format(hit);
    }
  };
  const ptParam = p('primaryTime');
  const origPtSet = ptParam.setValue.bind(ptParam);
  ptParam.setValue = (v) => {
    origPtSet(v);
    if (!p('start').value) sampleEnvelopeAt(v);
  };
  const origPtFromStr = ptParam.fromString.bind(ptParam);
  ptParam.fromString = (str) => {
    origPtFromStr(str);
    if (!p('start').value) sampleEnvelopeAt(ptParam.value);
  };

  const host = fakeHost({
    document: doc,
    commands: [
      { category: 'Transport', name: 'Start', enabled: true, run: () => p('start').setValue(1) },
      { category: 'Transport', name: 'Stop', enabled: true, run: () => p('start').setValue(0) },
      { category: 'Transport', name: 'Toggle Loop', enabled: true, run: () => p('loop').setValue(p('loop').value ? 0 : 1) },
      { category: 'Transport', name: 'Precount', enabled: true, run: () => p('precount').setValue(p('precount').value ? 0 : 1) },
      { category: 'Transport', name: 'Preroll', enabled: true, run: () => p('preroll').setValue(p('preroll').value ? 0 : 1) },
    ],
  });
  const mixer = fakeMixer(channels);
  let activeFocus = focus;
  let pagingMode = 0;
  let pageNumber = 1;
  const knobHistory = [];
  const autoModeHistory = [];

  for (const ch of mixer.elements) {
    const bank = ch.find('inserts');
    for (let s = 0; s < 16; s++) {
      const slotEl = bank.getElement(s);
      if (!slotEl) continue;
      const pluginName = slotEl.getParamValue('@owner/deviceName');
      slotEl.invokeMethod = (method, cmd) => {
        if (method === 'interpretCommand' && cmd === 'Select Client') {
          activeFocus = pluginName;
        } else if (method === 'openEditor') {
          activeFocus = pluginName;
        } else if (method === 'closeEditor' && activeFocus === pluginName) {
          activeFocus = null;
        }
      };
    }
    const origSetParam = ch.setParamValue.bind(ch);
    ch.setParamValue = (id, v) => {
      if (id === 'automationMode') autoModeHistory.push({ channel: ch.params.label, mode: v });
      return origSetParam(id, v);
    };
  }

  const pagingParams = {
    pagingMode: { value: pagingMode, get string() { return this.value === 2 ? 'Auto-Fill' : 'User'; }, setValue(v) { pagingMode = v; this.value = v; } },
    pageNumber: { value: pageNumber, setValue(v) { pageNumber = v; this.value = v; } },
    pageCount: { get value() { return activeFocus ? pages.length : 0; } },
    pageTitle: { get string() { return activeFocus ? `Page ${pageNumber}` : ''; } },
    pagingStatus: { get string() { return activeFocus ? `${pageNumber} of ${pages.length}` : ''; } },
  };
  const editorParams = {
    focusDeviceName: { get string() { return activeFocus || ''; } },
    focusDeviceFullName: { get string() { return activeFocus ? `VST3/${activeFocus}` : ''; } },
  };

  const recordPoint = (val) => {
    const mode = mixer.elements[0]?.params?.automationMode;
    if (recordEnvelope && p('start').value && (mode === 3 || mode === 4)) {
      envelopePoints.push([p('primaryTime').value, val]);
    }
  };

  const knobStrips = new Map();
  for (let i = 0; i < 64; i++) {
    knobStrips.set(`knob[${i}]`, {
      isConnected: () => !!activeFocus && !!pages[pageNumber - 1]?.[i],
      getParamValue: (id) => {
        const entry = activeFocus ? pages[pageNumber - 1]?.[i] : null;
        if (!entry) return null;
        return id === 'title' ? entry.title : id === 'value' ? entry.value : null;
      },
      setParamValue: allowElementSetParam
        ? (id, v) => {
            const entry = activeFocus ? pages[pageNumber - 1]?.[i] : null;
            if (!entry || id !== 'value') return false;
            entry.value = v;
            if (entry.format) entry.text = entry.format(v);
            const min = entry.min ?? 0;
            const max = entry.max ?? (entry.value > 1 ? 10000 : 1);
            knobHistory.push({ playing: !!p('start').value, posSec: p('primaryTime').value, title: entry.title, value: entry.value, n: (v - min) / (max - min) });
            recordPoint(v);
            return true;
          }
        : () => false,
      connectAliasParam: (alias, id) => {
        const entry = activeFocus ? pages[pageNumber - 1]?.[i] : null;
        if (!entry) {
          alias.string = '';
          delete alias.min;
          delete alias.max;
          delete alias.getNormalized;
          delete alias.setNormalized;
          delete alias.setValue;
          delete alias.fromString;
          return false;
        }
        if (id === 'title') {
          alias.string = entry.title;
          return true;
        }
        const min = entry.min ?? 0;
        const max = entry.max ?? (entry.value > 1 ? 10000 : 1);
        alias.min = min;
        alias.max = max;
        alias.string = entry.format ? entry.format(entry.value) : String(entry.text ?? entry.value);
        alias.getNormalized = () => (max > min ? (entry.value - min) / (max - min) : 0);
        alias.setNormalized = (n) => {
          entry.value = min + n * (max - min);
          if (entry.format) entry.text = entry.format(entry.value);
          alias.string = entry.format ? entry.format(entry.value) : String(entry.text ?? entry.value);
          knobHistory.push({ playing: !!p('start').value, posSec: p('primaryTime').value, title: entry.title, value: entry.value, n });
          recordPoint(entry.value);
        };
        alias.setValue = (v) => {
          entry.value = v;
          if (entry.format) entry.text = entry.format(v);
          alias.string = entry.format ? entry.format(entry.value) : String(entry.text ?? entry.value);
          knobHistory.push({ playing: !!p('start').value, posSec: p('primaryTime').value, title: entry.title, value: entry.value, n: (v - min) / (max - min) });
          recordPoint(entry.value);
        };
        if (entry.fromString) {
          alias.fromString = (str) => {
            const next = entry.fromString(str);
            if (typeof next === 'number') {
              entry.value = next;
              if (entry.format) entry.text = entry.format(next);
              alias.string = entry.format ? entry.format(next) : String(entry.text ?? next);
              knobHistory.push({ playing: !!p('start').value, posSec: p('primaryTime').value, title: entry.title, value: entry.value, n: (next - min) / (max - min) });
            }
          };
        } else {
          delete alias.fromString;
        }
        return true;
      },
    });
  }

  const plugBank = {
    isConnected: () => !!activeFocus,
    get remapHint() { return activeFocus ? 'focus' : 'none'; },
    find: (name) => knobStrips.get(name) || null,
  };
  mixer.model.root.getGenericMapping = () => ({ getElement: (i) => (i === 0 ? plugBank : null) });

  class ControlSurfaceComponent {
    onInit(hc) { this.hostComponent = hc; }
    onExit() {}
    paramChanged() {}
  }

  const ParamID = {
    kLabel: 'label', kVolume: 'volume', kPan: 'pan', kRecord: 'recordArmed', kChannelType: 'channelType',
    kAutoMode: 'automationMode', kColor: 'color', kInsertName: '@owner/deviceName', kInsertBypass: 'Inserts/bypassAll',
    kSendPort: 'sendPort', kSendLevel: 'sendlevel', kSendMute: 'sendMute',
    kTitle: 'title', kValue: 'value', kPagingMode: 'pagingMode', kPagingPageCount: 'pageCount',
    kPagingPageNumber: 'pageNumber', kPagingPageTitle: 'pageTitle', kPagingStatus: 'pagingStatus',
  };

  const ctx = vm.createContext({
    Host: host.Host,
    PreSonus: {
      ParamID,
      PagingMode: { kAuto: 2 },
      RemapHint: { kFocus: 'focus' },
      ComponentID: { kPaging: 'Paging' },
      ControlSurfaceComponent,
    },
    include_file: (path) => {
      if (path.startsWith('resource://')) return;
      if (path === 'BridgeConfig.js') return vm.runInContext(`var BridgeConfig = ${JSON.stringify({ mailbox: MAILBOX })};`, ctx);
      vm.runInContext(readFileSync(join(deviceDir, path), 'utf8'), ctx, { filename: path });
    },
  });
  vm.runInContext(readFileSync(join(deviceDir, 'BridgeComponent.js'), 'utf8'), ctx, { filename: 'BridgeComponent.js' });
  const params = [];
  const hostComponent = {
    model: mixer.model,
    find: (id) => (id === 'Paging' ? { findParameter: (p) => pagingParams[p] || null }
      : id === 'Editor' ? { findParameter: (p) => editorParams[p] || null } : null),
    paramList: {
      addParam: (name) => (params.push({ name }), params[params.length - 1]),
      addAlias: (name) => ({ name, string: '' }),
    },
  };
  const component = vm.runInContext('createBridgeComponent()', ctx);
  component.onInit(hostComponent);

  let reqN = 0;
  const ring = (op, args = {}) => {
    const id = `a${++reqN}`;
    host.client.write('request.json', { id, op, args });
    component.paramChanged(params[0]);
    const res = host.client.read('response.json');
    if (!res.ok) throw new Error(res.error);
    return plain(res.result);
  };

  return {
    ring,
    component,
    advanceSeconds(sec) {
      if (p('start').value) p('primaryTime').setValue(p('primaryTime').value + sec);
    },
    stopTransport() { p('start').setValue(0); },
    getPos: () => p('primaryTime').value,
    isPlaying: () => !!p('start').value,
    getTransportFlags: () => ({
      loop: !!p('loop').value,
      precount: !!p('precount').value,
      preroll: !!p('preroll').value,
      posSec: p('primaryTime').value,
    }),
    knobHistory,
    autoModeHistory,
  };
}

test('evalCurve handles linear, hold, ease, exp, log and endpoint clamping', () => {
  const pts = [
    { t: 1, v: 0, curve: 'linear' },
    { t: 3, v: 1, curve: 'hold' },
    { t: 5, v: 0, curve: 'ease' },
    { t: 7, v: 1, curve: 'exp' },
    { t: 9, v: 0, curve: 'log' },
  ];
  assert.equal(evalCurve(pts, 0), 0);
  assert.equal(evalCurve(pts, 2), 0.5);
  assert.equal(evalCurve(pts, 4), 1); // hold segment keeps previous value until t=5
  assert.equal(evalCurve(pts, 5), 0);
  assert.equal(evalCurve(pts, 6), 0.5); // ease midpoint is 0.5
  assert.equal(evalCurve(pts, 8), 0.75); // exp u=0.5 -> 0.25 -> v=1 - 0.25 = 0.75
  assert.equal(evalCurve(pts, 10), 0);
});

test('BridgeCore + BridgeComponent 20ms runner drives real-time knob automation, latches cleanly, and rolls back on abort', () => {
  const channels = [{
    label: 'LEAD',
    automation: 1, // "read"
    inserts: [{ slot: 0, name: 'Pro-Q 4', bypassed: false }],
  }];
  const pages = [[
    {
      title: 'Band 1 Gain',
      value: 5000,
      min: 0,
      max: 10000,
      format: (v) => `${(((v - 5000) / 5000) * 12).toFixed(2)} dB`,
      fromString: (s) => {
        const m = /^([+-]?\d+(?:\.\d+)?)\s*dB$/i.exec(String(s).trim());
        return m ? 5000 + (Number(m[1]) / 12) * 5000 : null;
      },
    },
  ]];

  const env = loadFullAutoVm({ channels, pages });
  env.ring('knobFocus', { channel: 'LEAD', slot: 0, openEditor: false, autoFill: true });

  // 1. Complete ramp from 2.0s to 4.0s starting at exact same normalized value (0.5) -> triggers latchKick
  const started = env.ring('knobAutoStart', {
    channel: 'LEAD',
    page: 1,
    knob: 0,
    expectedTitle: 'Band 1 Gain',
    mode: 'latch',
    endMode: 'read',
    valueKind: 'normalized',
    points: [
      { t: 2.0, v: 0.5, curve: 'linear' },
      { t: 4.0, v: 0.75, curve: 'linear' },
    ],
  });
  assert.equal(started.state, 'running');
  assert.equal(env.isPlaying(), true);
  assert.equal(env.getPos(), 2.0);
  assert.equal(env.ring('channels')[0].automation, 'latch');

  // Tick at pos=2.0 before advancing to verify latchKick triggers when targetVal === beforeVal
  env.component.onTick_autoRunner(0);
  for (let i = 0; i < 12; i++) {
    env.advanceSeconds(0.2);
    env.component.onTick_autoRunner(0);
    if (!env.isPlaying()) break;
  }

  const done = env.ring('knobAutoStatus', { id: started.id });
  assert.equal(done.state, 'done');
  assert.equal(done.automationModeAfter, 'read');
  assert.equal(env.ring('channels')[0].automation, 'read');
  assert.equal(env.isPlaying(), false);
  assert.deepEqual(env.getTransportFlags(), { loop: true, precount: true, preroll: false, posSec: 1.5 });
  assert.ok(done.writes >= 10);
  // First write while playing should have been nudged for Latch pickup (~0.5001)
  assert.ok(Math.abs(done.first[1] - 0.5) > 1e-5 && Math.abs(done.first[1] - 0.5) <= 2e-4);
  assert.equal(done.last[1], 0.75);
  assert.equal(Math.round(pages[0][0].value), 7500);

  // 2. Manual transport stop mid-pass aborts cleanly and restores initial knob raw value + mode ("restore")
  env.ring('setAutomation', { channel: 'LEAD', mode: 'off' });
  const abortedStart = env.ring('knobAutoStart', {
    channel: 'LEAD',
    page: 1,
    knob: 0,
    expectedTitle: 'Band 1 Gain',
    mode: 'write',
    endMode: 'restore',
    valueKind: 'normalized',
    points: [
      { t: 0, v: 0.25, curve: 'linear' },
      { t: 5, v: 1.0, curve: 'linear' },
    ],
  });
  assert.equal(env.ring('channels')[0].automation, 'write');
  env.advanceSeconds(1.0);
  env.component.onTick_autoRunner(0);
  env.stopTransport();
  for (let i = 0; i < 16; i++) env.component.onTick_autoRunner(0);

  const aborted = env.ring('knobAutoStatus', { id: abortedStart.id });
  assert.equal(aborted.state, 'aborted');
  assert.match(aborted.error, /Transport stopped/);
  assert.equal(env.ring('channels')[0].automation, 'off'); // restored to "off"
  assert.equal(Math.round(pages[0][0].value), 7500); // restored to pre-pass raw 7500

  // 3. Explicit knobAutoStop + onExit safety cleanup
  const stopTest = env.ring('knobAutoStart', {
    channel: 'LEAD',
    page: 1,
    knob: 0,
    expectedTitle: 'Band 1 Gain',
    mode: 'latch',
    endMode: 'read',
    valueKind: 'normalized',
    points: [
      { t: 0, v: 0.1 },
      { t: 4, v: 0.9 },
    ],
  });
  const stopped = env.ring('knobAutoStop', { id: stopTest.id });
  assert.equal(stopped.state, 'aborted');
  assert.equal(env.isPlaying(), false);
  assert.equal(Math.round(pages[0][0].value), 7500);

  // Active pass during bridge exit is stopped safely
  env.ring('knobAutoStart', {
    channel: 'LEAD',
    page: 1,
    knob: 0,
    expectedTitle: 'Band 1 Gain',
    points: [
      { t: 0, v: 0.2 },
      { t: 3, v: 0.8 },
    ],
  });
  env.component.onExit();
  assert.equal(env.isPlaying(), false);
});

test('writePluginAutomation executes two-phase preview/confirm, bar.beat times, text resolution + restore, and poll runner', async () => {
  clearKnobCache();
  clearKnobPlans();
  clearPluginAutomationPlans();

  const channels = [{
    label: 'LEAD',
    automation: 1,
    inserts: [{ slot: 0, name: 'Pro-Q 4', bypassed: false }],
  }];
  const pages = [[
    {
      title: 'Band 1 Freq',
      value: 5000,
      min: 0,
      max: 10000,
      format: (v) => `${Math.round(20 + (v / 10000) * 19980)} Hz`,
      fromString: (s) => {
        const m = /^([+-]?\d+(?:\.\d+)?)\s*Hz$/i.exec(String(s).trim());
        if (!m) return null;
        return Math.round(((Number(m[1]) - 20) / 19980) * 10000);
      },
    },
  ]];

  const env = loadFullAutoVm({ channels, pages, bpm: 120, recordEnvelope: true });
  const asyncCall = async (op, args = {}) => {
    const out = env.ring(op, args);
    if (op === 'knobAutoStart') {
      // Simulate real playback ticking in background (starting at pos=from, then advancing)
      queueMicrotask(() => {
        env.component.onTick_autoRunner(0);
        for (let i = 0; i < 6; i++) {
          env.advanceSeconds(0.5);
          env.component.onTick_autoRunner(0);
          if (!env.isPlaying()) break;
        }
      });
    }
    return out;
  };
  const statusFn = () => ({ loaded: true, session: 's1', document: 'd1' });

  // Preview resolves bar.beat times ("1.1.1.0" = 0s, "2.1.1.0" = 2s at 120 BPM) without writing knob
  const preview = await writePluginAutomation(
    asyncCall,
    {
      channel: 'LEAD',
      slot: 0,
      param: 'Band 1 Freq',
      endMode: 'restore',
      preview: true,
      points: [
        { at: '1.1.1.0', text: '20 Hz', curve: 'ease' },
        { at: '2.1.1.0', text: '10010 Hz' },
      ],
    },
    { statusFn, settleMs: 1, pollMs: 1 },
  );

  assert.equal(preview.preview, true);
  assert.ok(preview.planId);
  assert.equal(preview.from, 0);
  assert.equal(preview.to, 2);
  assert.equal(preview.hasTextPoints, true);
  assert.equal(pages[0][0].value, 5000); // preview never mutates

  // Stale/wrong planId is rejected
  await assert.rejects(
    writePluginAutomation(
      asyncCall,
      {
        channel: 'LEAD',
        slot: 0,
        param: 'Band 1 Freq',
        endMode: 'restore',
        preview: false,
        confirm: true,
        planId: 'wrong-id',
        points: [
          { at: '1.1.1.0', text: '20 Hz', curve: 'ease' },
          { at: '2.1.1.0', text: '10010 Hz' },
        ],
      },
      { statusFn, settleMs: 1, pollMs: 1 },
    ),
    /Missing or stale preview/,
  );

  // Confirm resolves text targets (~0 and ~0.5), restores before playing, records via element.setParamValue, and verifies envelope
  const applied = await writePluginAutomation(
    asyncCall,
    {
      channel: 'LEAD',
      slot: 0,
      param: 'Band 1 Freq',
      endMode: 'restore',
      preview: false,
      confirm: true,
      planId: preview.planId,
      points: [
        { at: '1.1.1.0', text: '20 Hz', curve: 'ease' },
        { at: '2.1.1.0', text: '10010 Hz' },
      ],
    },
    { statusFn, settleMs: 1, pollMs: 1 },
  );

  assert.equal(applied.preview, false);
  assert.equal(applied.state, 'done');
  assert.equal(applied.envelopeRecorded, true);
  assert.equal(applied.writeMethod, 'element.setParamValue');
  assert.equal(applied.automationModeAfter, 'off'); // endMode='restore' restored initial 'off' mode after Read probes
  assert.equal(env.ring('channels')[0].automation, 'off');
  assert.equal(applied.verification.checked, true);
  assert.equal(applied.verification.probes[0].actual, 0);
  assert.ok(applied.verification.probes[1].actual > 0.1 && applied.verification.probes[1].actual < 0.4);
  assert.equal(env.getPos(), 1.5); // initial playhead restored after Read probes
  assert.equal(applied.resolvedPoints[0].normalized, 0);
  assert.equal(applied.resolvedPoints[1].normalized, 0.5);
  assert.ok(applied.writes > 0);
});

test('writePluginAutomation falls back to alias when element.setParamValue is a no-op and reports no_envelope honestly', async () => {
  clearKnobCache();
  clearKnobPlans();
  clearPluginAutomationPlans();

  const channels = [{
    label: 'LEAD',
    automation: 0, // off
    inserts: [{ slot: 0, name: 'CLA-2A Stereo', bypassed: false }],
  }];
  const pages = [[
    { title: 'Gain', value: 5351, min: 0, max: 10000, format: (v) => `${v}` },
  ]];

  // allowElementSetParam: false simulates a parameter that rejects setParamValue; recordEnvelope: false leaves value flat
  const env = loadFullAutoVm({ channels, pages, bpm: 120, allowElementSetParam: false, recordEnvelope: false });
  const asyncCall = async (op, args = {}) => {
    const out = env.ring(op, args);
    if (op === 'knobAutoStart') {
      queueMicrotask(() => {
        for (let i = 0; i < 6; i++) {
          env.advanceSeconds(0.5);
          env.component.onTick_autoRunner(0);
          if (!env.isPlaying()) break;
        }
      });
    }
    return out;
  };
  const statusFn = () => ({ loaded: true, session: 's1', document: 'd1' });

  const prev = await writePluginAutomation(
    asyncCall,
    {
      channel: 'LEAD',
      slot: 0,
      param: 'Gain',
      preview: true,
      points: [
        { at: 0, normalized: 0.4 },
        { at: 2, normalized: 0.8 },
      ],
    },
    { statusFn, settleMs: 1, pollMs: 1 },
  );

  const res = await writePluginAutomation(
    asyncCall,
    {
      channel: 'LEAD',
      slot: 0,
      param: 'Gain',
      preview: false,
      confirm: true,
      planId: prev.planId,
      points: [
        { at: 0, normalized: 0.4 },
        { at: 2, normalized: 0.8 },
      ],
    },
    { statusFn, settleMs: 1, pollMs: 1 },
  );

  assert.equal(res.state, 'no_envelope');
  assert.equal(res.envelopeRecorded, false);
  assert.match(res.warning, /did not record an automation envelope/);
  assert.equal(res.writeMethod, 'alias.setNormalized');
  assert.equal(res.verification.probes[0].actual, 0.8);
  assert.equal(res.verification.probes[1].actual, 0.8);
});
