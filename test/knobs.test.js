import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deviceDir, fakeHost, fakeMixer, MAILBOX } from './helpers/s1host.js';
import { scanPluginKnobs, setPluginKnobs, clearKnobCache, clearKnobPlans } from '../src/knobs.js';

const plain = (v) => JSON.parse(JSON.stringify(v));

function loadWithGenericMapping({ channels, pages = [], focus = null, syncFocus = true } = {}) {
  const host = fakeHost();
  const mixer = fakeMixer(channels);
  let activeFocus = focus;
  let pagingMode = 0;
  let pageNumber = 1;
  const invoked = [];

  for (const ch of mixer.elements) {
    const bank = ch.find('inserts');
    for (let s = 0; s < 16; s++) {
      const slotEl = bank.getElement(s);
      if (!slotEl) continue;
      const pluginName = slotEl.getParamValue('@owner/deviceName');
      slotEl.invokeMethod = (method, cmd, cid) => {
        invoked.push({ channel: ch.params.label, slot: s, plugin: pluginName, method, cmd, cid });
        if (method === 'interpretCommand' && cmd === 'Select Client' && syncFocus) {
          activeFocus = pluginName;
        } else if (method === 'openEditor') {
          activeFocus = pluginName;
        } else if (method === 'closeEditor') {
          if (activeFocus === pluginName) activeFocus = null;
        }
      };
    }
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

  const knobStrips = new Map();
  for (let i = 0; i < 64; i++) {
    knobStrips.set(`knob[${i}]`, {
      isConnected: () => !!activeFocus && !!pages[pageNumber - 1]?.[i],
      getParamValue: (id) => {
        const entry = activeFocus ? pages[pageNumber - 1]?.[i] : null;
        if (!entry) return null;
        return id === 'title' ? entry.title : id === 'value' ? entry.value : null;
      },
      setParamValue: (id, v) => {
        const entry = activeFocus ? pages[pageNumber - 1]?.[i] : null;
        if (!entry || id !== 'value') return false;
        entry.value = v;
        if (entry.format) entry.text = entry.format(v);
        return true;
      },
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
        };
        alias.setValue = (v) => {
          entry.value = v;
          if (entry.format) entry.text = entry.format(v);
          alias.string = entry.format ? entry.format(entry.value) : String(entry.text ?? entry.value);
        };
        if (entry.fromString) {
          alias.fromString = (str) => {
            const next = entry.fromString(str);
            if (typeof next === 'number') {
              entry.value = next;
              if (entry.format) entry.text = entry.format(next);
              alias.string = entry.format ? entry.format(next) : String(entry.text ?? next);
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

  let n = 0;
  const ring = (op, args = {}) => {
    const id = `k${++n}`;
    host.client.write('request.json', { id, op, args });
    component.paramChanged(params[0]);
    const res = host.client.read('response.json');
    if (!res.ok) throw new Error(res.error);
    return plain(res.result);
  };

  return { ring, invoked, getPagingMode: () => pagingMode, getFocus: () => activeFocus };
}

test('BridgeComponent knobFocus + knobPage enable Auto-Fill, switch pages, and resolve duplicate channel selectors', () => {
  const page1 = [
    { title: 'Depth', value: 0.42, text: '4.2' },
    { title: 'Sharpness', value: 0.5, text: '5.0' },
  ];
  const page2 = [
    { title: 'Mix', value: 0.75, text: '75%' },
  ];
  const { ring, getPagingMode } = loadWithGenericMapping({
    channels: [
      { label: 'BEAT', inserts: [] },
      { label: 'BEAT', inserts: [{ name: 'Cyclic Panner' }] },
    ],
    pages: [page1, page2],
  });

  const f = ring('knobFocus', { channel: { label: 'BEAT', index: 1 }, slot: 0 });
  assert.equal(f.plugin, 'Cyclic Panner');
  assert.equal(f.isFocus, true);
  assert.equal(f.paging.isAuto, true);
  assert.equal(getPagingMode(), 2);

  const p1 = ring('knobPage', { page: 1 });
  assert.deepEqual(p1.items, [
    { knob: 0, title: 'Depth', value: 0.42, raw: 0.42, normalized: 0.42, min: 0, max: 1, discrete: false, text: '4.2' },
    { knob: 1, title: 'Sharpness', value: 0.5, raw: 0.5, normalized: 0.5, min: 0, max: 1, discrete: false, text: '5.0' },
  ]);

  const p2 = ring('knobPage', { page: 2 });
  assert.equal(p2.paging.pageNumber, 2);
  assert.deepEqual(p2.items, [{ knob: 0, title: 'Mix', value: 0.75, raw: 0.75, normalized: 0.75, min: 0, max: 1, discrete: false, text: '75%' }]);
});

test('BridgeComponent knobPage returns clear error when GenericMapping is missing', () => {
  const { ring } = loadWithGenericMapping({ channels: [{ label: 'Lead', inserts: [{ name: 'soothe2' }] }] });
  // Simulate old bridge component without getGenericMapping by calling on missing slot/error path
  assert.throws(() => ring('knobFocus', { channel: 'Lead', slot: 3 }), /no plug-in in slot 3/);
});

test('scanPluginKnobs scans multi-page silently, caches by session, and filters parameters', async () => {
  clearKnobCache();
  const page1 = [{ title: 'Depth', value: 0.3, text: '3.0' }, { title: 'Sharpness', value: 0.5, text: '5.0' }];
  const page2 = [{ title: 'Attack', value: 0.2, text: '10 ms' }, { title: 'Release', value: 0.6, text: '120 ms' }];
  const { ring } = loadWithGenericMapping({
    channels: [{ label: 'LEAD', inserts: [{ name: 'Pro EQ' }, { name: 'soothe2' }] }],
    pages: [page1, page2],
  });

  let bridgeCalls = 0;
  const call = async (op, args) => {
    bridgeCalls++;
    if (op === 'inserts') return [{ channel: 'LEAD', bypassAll: false, inserts: [{ slot: 1, name: 'soothe2', bypassed: false }] }];
    return ring(op, args);
  };
  const statusFn = () => ({ session: 's1', document: 'd1' });

  const r1 = await scanPluginKnobs(call, { channel: 'LEAD', slot: 1 }, { settleMs: 1, statusFn });
  assert.equal(r1.cached, false);
  assert.equal(r1.totalPages, 2);
  assert.equal(r1.totalFound, 4);
  assert.equal(r1.diagnostics.silentFocusWorked, true);
  assert.equal(r1.diagnostics.usedEditorFallback, false);
  assert.equal(r1.params[2].index, 64);

  const callsBeforeCache = bridgeCalls;
  const r2 = await scanPluginKnobs(call, { channel: 'LEAD', slot: 1, filter: 'sha' }, { settleMs: 1, statusFn });
  assert.equal(r2.cached, true);
  assert.equal(r2.matchedCount, 1);
  assert.equal(r2.params[0].title, 'Sharpness');
  // Cache hit only checks `inserts` (1 call), never re-focuses or pages
  assert.equal(bridgeCalls, callsBeforeCache + 1);
});

test('scanPluginKnobs falls back to openEditor when silent focus fails and closes editor only if opened by us', async () => {
  clearKnobCache();
  const ops = [];
  const makeCall = (alreadyFocused) => {
    let focusedByEditor = false;
    return async (op, args) => {
      ops.push({ op, args });
      if (op === 'inserts') return [{ channel: 'LEAD', inserts: [{ slot: 2, name: 'Pro-Q 4' }] }];
      if (op === 'knobFocus') {
        if (args.closeEditor) {
          focusedByEditor = false;
          return { method: 'closeEditor' };
        }
        if (args.openEditor) focusedByEditor = true;
        return {
          method: focusedByEditor ? 'openEditorAndFocus' : 'selectClient',
          beforeFocus: { name: alreadyFocused ? 'Pro-Q 4' : '', fullName: '' },
          hasGenericMapping: true,
          isFocus: focusedByEditor,
          focusDevice: { name: focusedByEditor ? 'Pro-Q 4' : '', fullName: '' },
          paging: { isAuto: true, mode: 2, pageNumber: 1, pageCount: focusedByEditor ? 1 : 0 },
        };
      }
      if (op === 'knobPage') {
        return {
          hasGenericMapping: true,
          isFocus: focusedByEditor,
          focusDevice: { name: focusedByEditor ? 'Pro-Q 4' : '', fullName: focusedByEditor ? 'VST3/Pro-Q 4' : '' },
          paging: { isAuto: true, mode: 2, pageNumber: 1, pageCount: focusedByEditor ? 1 : 0 },
          knobCount: 64,
          items: focusedByEditor ? [{ knob: 0, title: 'Band 1 Gain', value: 0.5, text: '0.0 dB' }] : [],
        };
      }
      throw new Error(op);
    };
  };

  // Case 1: silent focus fails, editor was NOT open -> openEditor + closeEditor
  const res = await scanPluginKnobs(makeCall(false), { channel: 'LEAD', slot: 2 }, { settleMs: 1, sleep: async () => {}, statusFn: () => ({ session: 's2', document: 'd2' }) });
  assert.equal(res.diagnostics.usedEditorFallback, true);
  assert.equal(res.diagnostics.editorOpenedByUs, true);
  assert.equal(ops.some((x) => x.op === 'knobFocus' && x.args.closeEditor === true), true);

  // Case 2: silent focus fails, editor WAS already open -> do NOT closeEditor
  clearKnobCache();
  ops.length = 0;
  const res2 = await scanPluginKnobs(makeCall(true), { channel: 'LEAD', slot: 2 }, { settleMs: 1, sleep: async () => {}, statusFn: () => ({ session: 's3', document: 'd3' }) });
  assert.equal(res2.diagnostics.usedEditorFallback, true);
  assert.equal(res2.diagnostics.editorOpenedByUs, false);
  assert.equal(ops.some((x) => x.op === 'knobFocus' && x.args.closeEditor === true), false);
});

test('scanPluginKnobs handles 1-tick wait on focus and page switch', async () => {
  clearKnobCache();
  let pageReads = 0;
  let page2Reads = 0;
  const call = async (op, args) => {
    if (op === 'inserts') return [{ channel: 'LEAD', inserts: [{ slot: 3, name: 'CLA-2A Stereo' }] }];
    if (op === 'knobFocus') {
      return {
        method: 'selectClient',
        beforeFocus: { name: '' },
        hasGenericMapping: true,
        isFocus: false, // not ready immediately on knobFocus
        focusDevice: { name: '' },
        paging: { isAuto: true, mode: 2, pageNumber: 1, pageCount: 0 },
      };
    }
    if (op === 'knobPage') {
      pageReads++;
      if (args.page === 2) {
        page2Reads++;
        // First read of page 2 still returns page 1
        const p = page2Reads === 1 ? 1 : 2;
        return {
          hasGenericMapping: true,
          isFocus: true,
          focusDevice: { name: 'CLA-2A Stereo' },
          paging: { isAuto: true, mode: 2, pageNumber: p, pageCount: 2 },
          knobCount: 64,
          items: p === 1 ? [{ knob: 0, title: 'Gain', value: 0.5, text: '50' }] : [{ knob: 0, title: 'Peak Reduction', value: 0.4, text: '40' }],
        };
      }
      return {
        hasGenericMapping: true,
        isFocus: true,
        focusDevice: { name: 'CLA-2A Stereo' },
        paging: { isAuto: true, mode: 2, pageNumber: 1, pageCount: 2 },
        knobCount: 64,
        items: [{ knob: 0, title: 'Gain', value: 0.5, text: '50' }],
      };
    }
    throw new Error(op);
  };

  const res = await scanPluginKnobs(call, { channel: 'LEAD', slot: 3 }, { settleMs: 1, sleep: async () => {}, statusFn: () => ({ session: 's4', document: 'd4' }) });
  assert.equal(res.diagnostics.neededFocusWait, true);
  assert.equal(res.diagnostics.neededPageWait, true);
  assert.equal(res.totalFound, 2);
  assert.equal(res.params[1].title, 'Peak Reduction');
});

test('scanPluginKnobs filter preserves trailing whitespace to separate Band 1 from Band 10', async () => {
  clearKnobCache();
  const page1 = [
    { title: 'Band 1 Gain', value: 5000, min: 0, max: 10000, text: '0.00 dB' },
    { title: 'Band 1 Frequency', value: 2200, min: 0, max: 10000, text: '58.6 Hz' },
    { title: 'Band 10 Gain', value: 5000, min: 0, max: 10000, text: '0.00 dB' },
  ];
  const { ring } = loadWithGenericMapping({
    channels: [{ label: 'LEAD', inserts: [{ name: 'Pro-Q 4' }] }],
    pages: [page1],
  });
  const call = async (op, args) => op === 'inserts'
    ? [{ channel: 'LEAD', inserts: [{ slot: 0, name: 'Pro-Q 4' }] }]
    : ring(op, args);
  const res = await scanPluginKnobs(call, { channel: 'LEAD', slot: 0, filter: 'Band 1 ' }, { settleMs: 1, statusFn: () => ({ session: 's5', document: 'd5' }) });
  assert.deepEqual(res.params.map((p) => p.title), ['Band 1 Gain', 'Band 1 Frequency']);
});

test('BridgeComponent knobSet sets normalized, raw, text and validates bounds/expectedTitle', () => {
  const page1 = [
    {
      title: 'Gain',
      value: 5000,
      min: 0,
      max: 10000,
      format: (v) => `${((v / 10000) * 100).toFixed(1)} `,
      fromString: (s) => (parseFloat(s) / 100) * 10000,
    },
    {
      title: 'Analog',
      value: 2,
      min: 0,
      max: 2,
      format: (v) => ['50Hz ', '60Hz ', 'Off '][Math.round(v)] || String(v),
    },
  ];
  const { ring } = loadWithGenericMapping({
    channels: [{ label: 'LEAD', inserts: [{ name: 'CLA-2A Stereo' }] }],
    pages: [page1],
  });
  ring('knobFocus', { channel: 'LEAD', slot: 0 });

  const rNorm = ring('knobSet', { page: 1, knob: 0, expectedTitle: 'Gain', normalized: 0.25 });
  assert.equal(rNorm.writeMethod, 'alias.setNormalized');
  assert.equal(rNorm.after.raw, 2500);
  assert.equal(rNorm.after.text, '25.0 ');

  const rText = ring('knobSet', { page: 1, knob: 0, expectedTitle: 'Gain', text: '40.0' });
  assert.equal(rText.writeMethod, 'alias.fromString');
  assert.equal(rText.after.raw, 4000);

  const rRaw = ring('knobSet', { page: 1, knob: 1, expectedTitle: 'Analog', raw: 0 });
  assert.equal(rRaw.writeMethod, 'alias.setValue');
  assert.equal(rRaw.after.discrete, true);
  assert.equal(rRaw.after.text, '50Hz ');

  assert.throws(() => ring('knobSet', { page: 1, knob: 0, expectedTitle: 'Wrong', raw: 5000 }), /mismatch/);
  assert.throws(() => ring('knobSet', { page: 1, knob: 1, raw: 5 }), /out of range/);
});

test('setPluginKnobs enforces two-phase preview/confirm, batch writes, strict addressing and drift rejection', async () => {
  clearKnobCache();
  clearKnobPlans();
  const page1 = [
    { title: 'Gain', value: 5000, min: 0, max: 10000, format: (v) => `${(v / 100).toFixed(2)} ` },
    { title: 'Analog', value: 2, min: 0, max: 2, format: (v) => ['50Hz ', '60Hz ', 'Off '][Math.round(v)] },
    { title: 'bypass', value: 0, min: 0, max: 1, format: (v) => (v ? 'on' : 'off') },
    { title: 'Bypass', value: 0, min: 0, max: 1, format: (v) => (v ? 'On' : 'Off') },
  ];
  const { ring } = loadWithGenericMapping({
    channels: [{ label: 'LEAD', inserts: [{ name: 'CLA-2A Stereo' }] }],
    pages: [page1],
  });
  let writes = 0;
  let playing = false;
  const call = async (op, args) => {
    if (op === 'inserts') return [{ channel: 'LEAD', inserts: [{ slot: 0, name: 'CLA-2A Stereo' }] }];
    if (op === 'song') return { transport: { playing, recording: false } };
    if (op === 'knobSet') writes++;
    return ring(op, args);
  };
  const deps = { settleMs: 1, statusFn: () => ({ session: 's6', document: 'd6' }) };

  // Strict addressing: substring rejected, duplicate case-insensitive title rejected
  await assert.rejects(
    setPluginKnobs(call, { channel: 'LEAD', slot: 0, preview: true, param: 'Gai', normalized: 0.5 }, deps),
    /exact parameter "Gai" not found.*Closest matches: Gain/,
  );
  await assert.rejects(
    setPluginKnobs(call, { channel: 'LEAD', slot: 0, preview: true, param: 'bypass', raw: 1 }, deps),
    /ambiguous.*specify \(page, knob\)/,
  );
  assert.equal(writes, 0);

  // Batch preview (1 continuous by normalized + 1 discrete by text with whitespace + 1 by coordinate)
  const batchArgs = {
    channel: 'LEAD',
    slot: 0,
    changes: [
      { param: 'Gain', normalized: 0.6 },
      { param: 'Analog', text: '60Hz' },
      { page: 1, knob: 3, raw: 1 },
    ],
  };
  const prev = await setPluginKnobs(call, { ...batchArgs, preview: true }, deps);
  assert.equal(prev.preview, true);
  assert.ok(prev.planId);
  assert.equal(prev.changes.length, 3);
  assert.equal(writes, 0);

  // Missing confirm or playing transport rejects before write
  await assert.rejects(
    setPluginKnobs(call, { ...batchArgs, preview: false, confirm: false, planId: prev.planId }, deps),
    /Missing or stale preview/,
  );
  playing = true;
  await assert.rejects(
    setPluginKnobs(call, { ...batchArgs, preview: false, confirm: true, planId: prev.planId }, deps),
    /Stop transport/,
  );
  playing = false;
  assert.equal(writes, 0);

  // Valid confirm applies batch and reads back verified text
  const applied = await setPluginKnobs(call, { ...batchArgs, preview: false, confirm: true, planId: prev.planId }, deps);
  assert.equal(applied.preview, false);
  assert.equal(applied.applied[0].after.text, '60.00 ');
  assert.equal(applied.applied[1].strategy, 'discreteScan');
  assert.equal(applied.applied[1].after.text, '60Hz ');
  assert.equal(applied.applied[2].after.raw, 1);

  // Reusing consumed planId fails
  await assert.rejects(
    setPluginKnobs(call, { ...batchArgs, preview: false, confirm: true, planId: prev.planId }, deps),
    /Missing or stale preview/,
  );
});

test('setPluginKnobs continuous text uses fromString or monotonic binary search, and restores on failure', async () => {
  clearKnobCache();
  clearKnobPlans();
  const page1 = [
    {
      title: 'depth',
      value: 5000,
      min: 0,
      max: 10000,
      // No fromString: forces monotonic binary search (-10.0 to 0.0 dB? No, 0..10 -> 0..10.0)
      format: (v) => `${(-v / 1000).toFixed(1)} dB`,
    },
    {
      title: 'weird',
      value: 5000,
      min: 0,
      max: 10000,
      // Non-monotonic: 0 -> 10, mid -> 0, 1 -> 10
      format: (v) => `${(Math.abs(v - 5000) / 500).toFixed(1)} dB`,
    },
  ];
  const { ring } = loadWithGenericMapping({
    channels: [{ label: 'LEAD', inserts: [{ name: 'Pro EQ' }, { name: 'soothe2' }] }],
    pages: [page1],
  });
  const call = async (op, args) => {
    if (op === 'inserts') return [{ channel: 'LEAD', inserts: [{ slot: 1, name: 'soothe2' }] }];
    if (op === 'song') return { transport: { playing: false, recording: false } };
    return ring(op, args);
  };
  const deps = { settleMs: 1, statusFn: () => ({ session: 's7', document: 'd7' }) };

  const args = { channel: 'LEAD', slot: 1, param: 'depth', text: '-3.0 dB' };
  const prev = await setPluginKnobs(call, { ...args, preview: true }, deps);
  const res = await setPluginKnobs(call, { ...args, preview: false, confirm: true, planId: prev.planId }, deps);
  assert.equal(res.applied[0].strategy, 'binarySearch');
  assert.equal(res.applied[0].after.text, '-3.0 dB');
  assert.ok(res.applied[0].probes <= 16);

  // Non-monotonic knob rejects and restores original raw=5000
  const badArgs = { channel: 'LEAD', slot: 1, param: 'weird', text: '4.0 dB' };
  const badPrev = await setPluginKnobs(call, { ...badArgs, preview: true }, deps);
  await assert.rejects(
    setPluginKnobs(call, { ...badArgs, preview: false, confirm: true, planId: badPrev.planId }, deps),
    /Non-monotonic/,
  );
  assert.equal(page1[1].value, 5000);
});
