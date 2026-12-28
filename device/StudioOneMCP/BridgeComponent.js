// studio-one-mcp bridge component: owns the mailbox bridge (BridgeCore.js) and
// gives it the mixer through this surface's channel bank.

include_file("resource://com.presonus.musicdevices/sdk/controlsurfacecomponent.js");
include_file("BridgeConfig.js");
include_file("BridgeCore.js");

const AUTOMATION_MODES = ["off", "read", "touch", "latch", "write"];
const kSurfaceClassId = "{3CF4A272-66FD-48F1-9BBD-D223E971506A}";
const kKnobCount = 64;

class BridgeComponent extends PreSonus.ControlSurfaceComponent {
    onInit(hostComponent) {
        super.onInit(hostComponent);
        this.tickParam = hostComponent.paramList.addParam("bridgeTick");
        // An alias parameter can be pointed at any element's parameter to read
        // its display text (a send's destination name, a level in dB), the way
        // the FaderPort script fills its scribble strips.
        this.displayAlias = typeof hostComponent.paramList.addAlias === "function"
            ? hostComponent.paramList.addAlias("bridgeDisplay") : null;
        this.bridge = null;
        try {
            const cfg = bridgeConfig();
            if (cfg) this.bridge = new Bridge(cfg, this);
        } catch (e) {
            Host.Console.writeLine("studio-one-mcp: bridge init failed: " + e);
        }
        // Clock: the client's MIDI CC on the bridgeTick control (see the surface file).
        // Do NOT use Host.GUI.addIdleTask with a script object here: on Studio One
        // 5.5.2 that crashed the app at launch.
        if (this.bridge) this.bridge.beat(true); // publish clockErrors even if no clock fires
    }

    onExit() {
        if (this.bridge) this.bridge.close();
        this.bridge = null;
        super.onExit();
    }

    clockTick(source) {
        if (!this.bridge) return;
        try { this.bridge.tick(source); }
        catch (e) { Host.Console.writeLine("studio-one-mcp: tick failed: " + e); }
    }

    // Driven by the surface <Timer> (see the surface file): polling the mailbox from
    // the timer means the bridge needs no MIDI loopback. Where the host has no
    // surface timer this never fires and the MIDI doorbell (paramChanged) is the clock.
    onTick_bridgePoll(/* time */) {
        this.clockTick("timer");
    }

    onTick_autoRunner(/* time */) {
        if (!this.bridge || typeof this.bridge.autoTick !== "function") return;
        try { this.bridge.autoTick(); }
        catch (e) { Host.Console.writeLine("studio-one-mcp: autoTick failed: " + e); }
    }

    paramChanged(param) {
        if (param === this.tickParam) return this.clockTick("midi");
        super.paramChanged(param);
    }

    // Never throw out of a component method. Studio One wraps calls into the
    // component and turns any escaping exception into a modal "Scripting Error"
    // dialog, even when the caller has a try/catch. Failures are returned as
    // { error } values and BridgeCore.js rethrows them on its own side.
    channelElements() {
        const model = this.hostComponent && this.hostComponent.model;
        if (!model) return { error: "surface model not available" };
        const bank = model.root.find("mixer").find("channels");
        const out = [];
        for (let i = 0; i < 256; i++) {
            const el = bank.getElement(i);
            if (!el || !el.isConnected()) continue;
            const label = el.getParamValue(PreSonus.ParamID.kLabel);
            if (label !== undefined && label !== null && String(label) !== "") out.push({ index: i, el: el, label: String(label) });
        }
        return out;
    }

    readParam(el, id) {
        try { const v = el.getParamValue(id); return v === undefined ? null : v; } catch (_) { return null; }
    }

    channels() {
        const els = this.channelElements();
        if (els.error) return els;
        return els.map(c => ({
            index: c.index,
            label: c.label,
            type: this.readParam(c.el, PreSonus.ParamID.kChannelType),
            volume: this.readParam(c.el, PreSonus.ParamID.kVolume),
            pan: this.readParam(c.el, PreSonus.ParamID.kPan),
            mute: this.readParam(c.el, "mute"),
            solo: this.readParam(c.el, "solo"),
            recordArmed: this.readParam(c.el, PreSonus.ParamID.kRecord),
            automation: AUTOMATION_MODES[this.readParam(c.el, PreSonus.ParamID.kAutoMode)] || null,
            monitor: this.readParam(c.el, "monitor"),
            // Routing is a list index (-1) whose names are only display text, like
            // sendPort. Read-only: fromString with a name did not change it (5.5.2).
            input: this.readParam(c.el, "recordPort") === null ? null : this.displayOf(c.el, "recordPort"),
            output: this.readParam(c.el, "outputPort") === null ? null : this.displayOf(c.el, "outputPort"),
        }));
    }

    // Automation mode is a list parameter on the channel: 0 Off .. 4 Write
    // (checked against its display text on 5.5.2).
    setAutomation(args) {
        const mode = AUTOMATION_MODES.indexOf(args.mode);
        if (mode < 0) return { error: "mode must be one of " + AUTOMATION_MODES.join(", ") };
        const c = this.channelByLabel(args.channel);
        if (c.error) return c;
        const id = PreSonus.ParamID.kAutoMode;
        const before = AUTOMATION_MODES[this.readParam(c.el, id)] || null;
        c.el.setParamValue(id, mode);
        return { channel: args.channel, before: before, after: AUTOMATION_MODES[this.readParam(c.el, id)] || null };
    }

    // Peak meter per channel in dB (-144 is silence), both sides of a stereo strip.
    meters() {
        const els = this.channelElements();
        if (els.error) return els;
        return els.map(c => ({ index:c.index, label: c.label, left: this.readParam(c.el, "level1"), right: this.readParam(c.el, "level2") }));
    }

    // ---- inserts and sends ----------------------------------------------------
    //
    // Each channel strip carries two sub-banks from the surface file. Names come
    // from the bank element (@owner/deviceName, as Studio One's SDK names it);
    // bypass is the channel's own "Inserts/[i]/@bypass" parameter (used by the
    // built-in Mackie script). Every host member is checked before it is called.

    subBank(el, name) {
        if (!el || typeof el.find !== "function") return null;
        const bank = el.find(name);
        return bank && typeof bank.getElement === "function" ? bank : null;
    }

    channelByLabel(label) {
        const els = this.channelElements();
        if (els.error) return els;
        const q = typeof label === "string" ? {label:label} : label;
        const matches = els.filter(c => c.label === q.label && (q.index === undefined || q.index === c.index));
        if (matches.length !== 1) return { error: matches.length ? "channel name is ambiguous: " + label : "no channel named " + label };
        const hit = matches[0];
        if (q.kind) {
            const allChannels = this.channels();
            const row = allChannels.find(c => c.index === hit.index);
            if (!row) return { error: "Channel disappeared" };
            const raw = String(row.type || "").toLowerCase();
            const kind = ["track","bus","fx","main"].indexOf(raw) >= 0 ? raw :
                row.recordArmed != null || row.input != null ? "track" :
                row.output == null && /^(main|master|общ.?выход)/i.test(row.label) ? "main" :
                allChannels.some(c => c.output === row.label) ? "bus" :
                /^fx(?: |$)/i.test(row.label) ? "fx" : "unknown";
            if (kind !== q.kind) return { error: "Channel changed; refresh live_channels" };
        }
        return hit;
    }

    insertsOf(el) {
        const bank = this.subBank(el, "inserts");
        const out = [];
        if (!bank) return out;
        for (let i = 0; i < 16; i++) {
            const slot = bank.getElement(i);
            if (!slot || typeof slot.isConnected !== "function" || !slot.isConnected()) continue;
            const name = this.readParam(slot, PreSonus.ParamID.kInsertName);
            if (name === null || String(name) === "") continue;
            out.push({ slot: i, name: String(name), bypassed: !!this.readParam(el, "Inserts/[" + i + "]/@bypass") });
        }
        return out;
    }

    inserts(args) {
        const els = this.channelElements();
        if (els.error) return els;
        const want = args && args.channel;
        const out = [];
        for (const c of els) {
            if (want && (typeof want === "string" ? c.label !== want : c.index !== want.index || c.label !== want.label)) continue;
            out.push({ channel: c.label, bypassAll: !!this.readParam(c.el, PreSonus.ParamID.kInsertBypass), inserts: this.insertsOf(c.el) });
        }
        if (want && !out.length) return { error: "no channel named " + want };
        return out;
    }

    // slot: number, or "all" for the channel's bypass-all switch.
    setInsertBypass(args) {
        const c = this.channelByLabel(args.channel);
        if (c.error) return c;
        const param = args.slot === "all" ? PreSonus.ParamID.kInsertBypass : "Inserts/[" + args.slot + "]/@bypass";
        if (args.slot !== "all") {
            const slot = this.insertsOf(c.el).find(x => x.slot === args.slot);
            if (!slot) return { error: "no plug-in in slot " + args.slot + " on " + args.channel };
        }
        const before = this.readParam(c.el, param);
        c.el.setParamValue(param, args.bypassed ? 1 : 0);
        return { channel: args.channel, slot: args.slot, before: !!before, after: !!this.readParam(c.el, param) };
    }

    displayOf(el, paramName) {
        const a = this.displayAlias;
        if (!a || !el || typeof el.connectAliasParam !== "function") return null;
        el.connectAliasParam(a, paramName);
        return typeof a.string === "string" ? a.string : null;
    }

    sendsOf(el) {
        const bank = this.subBank(el, "sends");
        const out = [];
        if (!bank) return out;
        for (let i = 0; i < 8; i++) {
            const send = bank.getElement(i);
            if (!send || typeof send.isConnected !== "function" || !send.isConnected()) continue;
            if (this.readParam(send, PreSonus.ParamID.kSendPort) === null) continue;
            out.push({
                index: i,
                to: this.displayOf(send, PreSonus.ParamID.kSendPort),
                level: this.readParam(send, PreSonus.ParamID.kSendLevel),
                levelDb: this.displayOf(send, PreSonus.ParamID.kSendLevel),
                muted: !!this.readParam(send, PreSonus.ParamID.kSendMute),
            });
        }
        return out;
    }

    sends(args) {
        const els = this.channelElements();
        if (els.error) return els;
        const want = args && args.channel;
        const out = [];
        for (const c of els) {
            if (want && (typeof want === "string" ? c.label !== want : c.index !== want.index || c.label !== want.label)) continue;
            const s = this.sendsOf(c.el);
            if (want || s.length) out.push({ channel: c.label, sends: s });
        }
        if (want && !out.length) return { error: "no channel named " + want };
        return out;
    }

    setSend(args) {
        const c = this.channelByLabel(args.channel);
        if (c.error) return c;
        const bank = this.subBank(c.el, "sends");
        const send = bank ? bank.getElement(args.index) : null;
        if (!send || !this.sendsOf(c.el).some(x => x.index === args.index)) return { error: "no send " + args.index + " on " + args.channel };
        const out = { channel: args.channel, index: args.index };
        if (args.level !== undefined) {
            if (typeof args.level !== "number" || args.level < 0 || args.level > 1) return { error: "level must be 0..1 (Studio One's normalised send level)" };
            send.setParamValue(PreSonus.ParamID.kSendLevel, args.level);
        }
        if (args.muted !== undefined) send.setParamValue(PreSonus.ParamID.kSendMute, args.muted ? 1 : 0);
        out.send = this.sendsOf(c.el).find(x => x.index === args.index);
        return out;
    }

    // ---- channel name and colour ------------------------------------------------
    //
    // A track's own name and colour are read-only to scripts, but setting its
    // channel's label / colour renames and recolours the track too (5.5.2). Colour
    // is ARGB as a signed 32-bit number. Neither change is on the undo stack.

    setChannelLabel(args) {
        const c = this.channelByLabel(args.channel);
        if (c.error) return c;
        if (typeof args.name !== "string" || args.name === "") return { error: "name must be a non-empty string" };
        c.el.setParamValue(PreSonus.ParamID.kLabel, args.name);
        return { before: args.channel, after: String(this.readParam(c.el, PreSonus.ParamID.kLabel)) };
    }

    setChannelColor(args) {
        const c = this.channelByLabel(args.channel);
        if (c.error) return c;
        if (typeof args.argb !== "number") return { error: "argb must be a number" };
        const id = PreSonus.ParamID.kColor || "color";
        const before = this.readParam(c.el, id);
        c.el.setParamValue(id, args.argb);
        return { channel: args.channel, before: before, after: this.readParam(c.el, id) };
    }

    // ---- plug-in parameters -----------------------------------------------------
    //
    // An insert slot's component ("FX01") has a child component "Device": the
    // plug-in itself. Its parameters are found by name ("comp.threshold" on the
    // Fat Channel, "lffreq" on the Pro EQ) and give value, display text, range and
    // a normalised value. The host cannot list them, so the server sends the names
    // (from the plug-in's presets); unknown names come back as null, never throw.

    pluginOf(args) {
        const c = this.channelByLabel(args.channel);
        if (c.error) return c;
        const slot = this.insertsOf(c.el).find(x => x.slot === args.slot);
        if (!slot) return { error: "no plug-in in slot " + args.slot + " on " + args.channel };
        const el = this.subBank(c.el, "inserts").getElement(args.slot);
        const comp = el ? el.component : null;
        const dev = comp && typeof comp.find === "function" ? comp.find("Device") : null;
        if (!dev || typeof dev.findParameter !== "function") return { error: "cannot reach the plug-in in slot " + args.slot + " on " + args.channel };
        return { name: slot.name, device: dev };
    }

    paramInfo(p) {
        return {
            name: p.name,
            value: p.value,
            text: typeof p.string === "string" ? p.string : null,
            min: p.min,
            max: p.max,
            normalized: typeof p.getNormalized === "function" ? p.getNormalized() : null,
        };
    }

    pluginParams(args) {
        const plug = this.pluginOf(args);
        if (plug.error) return plug;
        const names = Array.isArray(args.names) ? args.names : [];
        const params = [];
        const missing = [];
        for (const n of names) {
            const p = plug.device.findParameter(String(n));
            if (p) params.push(this.paramInfo(p));
            else missing.push(String(n));
        }
        return { channel: args.channel, slot: args.slot, plugin: plug.name, params: params, missing: missing };
    }

    // One of: text (display text, e.g. "4.0:1" or "-12 dB"), normalized (0..1), value (raw).
    setPluginParam(args) {
        const plug = this.pluginOf(args);
        if (plug.error) return plug;
        const p = plug.device.findParameter(String(args.param));
        if (!p) return { error: "no parameter " + args.param + " on " + plug.name + " (live_plugin_params lists them)" };
        const before = this.paramInfo(p);
        if (args.text !== undefined) {
            if (typeof p.fromString !== "function") return { error: "parameter " + args.param + " does not take text" };
            p.fromString(String(args.text), true);
        } else if (args.normalized !== undefined) {
            if (typeof args.normalized !== "number" || args.normalized < 0 || args.normalized > 1) return { error: "normalized must be 0..1" };
            if (typeof p.setNormalized !== "function") return { error: "parameter " + args.param + " has no normalised value" };
            p.setNormalized(args.normalized, true);
        } else if (args.value !== undefined) {
            if (typeof p.setValue !== "function") return { error: "parameter " + args.param + " cannot be set" };
            p.setValue(args.value, true);
        } else {
            return { error: "give one of text, normalized or value" };
        }
        return { channel: args.channel, slot: args.slot, plugin: plug.name, param: String(args.param), before: before, after: this.paramInfo(p) };
    }

    setChannel(args) {
        const fields = { volume: PreSonus.ParamID.kVolume, pan: PreSonus.ParamID.kPan, mute: "mute", solo: "solo", recordArmed: PreSonus.ParamID.kRecord, monitor: "monitor" };
        const param = fields[args.field];
        if (!param) return { error: "field must be one of " + Object.keys(fields).join(", ") };
        const target = this.channelByLabel(args.channel);
        if (target.error) return target;
        const el = target.el;
        const before = this.readParam(el, param);
        el.setParamValue(param, args.value);
        const out = { channel: args.channel, field: args.field, before: before, after: this.readParam(el, param) };
        // Volume and pan also as Studio One shows them ("-6.0 dB", "L25"): the
        // normalised fader curve is not documented, so dB are found by reading this.
        if (args.field === "volume" || args.field === "pan") out.text = this.displayOf(el, param);
        return out;
    }

    // ---- Control Link GenericMapping / Auto-Fill (read-only pilot) ------------

    plugBank() {
        const model = this.hostComponent && this.hostComponent.model;
        const root = model ? model.root : null;
        if (!root || typeof root.getGenericMapping !== "function") return null;
        const gm = root.getGenericMapping();
        if (!gm || typeof gm.getElement !== "function") return null;
        return gm.getElement(0) || null;
    }

    pagingComp() {
        if (!this.hostComponent || typeof this.hostComponent.find !== "function") return null;
        const id = (PreSonus.ComponentID && PreSonus.ComponentID.kPaging) || "Paging";
        return this.hostComponent.find(id) || this.hostComponent.find("Editor/Paging") || null;
    }

    editorComp() {
        if (!this.hostComponent || typeof this.hostComponent.find !== "function") return null;
        return this.hostComponent.find("Editor") || null;
    }

    safeFindParam(comp, id) {
        if (!comp || !id || typeof comp.findParameter !== "function") return null;
        return comp.findParameter(id) || null;
    }

    paramString(p) {
        if (!p) return null;
        if (typeof p.string === "string") return p.string;
        if (p.value !== undefined && p.value !== null) return String(p.value);
        return null;
    }

    focusDeviceInfo() {
        const ed = this.editorComp();
        if (!ed) return { name: null, fullName: null };
        const nameP = this.safeFindParam(ed, "focusDeviceName");
        const fullP = this.safeFindParam(ed, "focusDeviceFullName");
        return {
            name: this.paramString(nameP),
            fullName: this.paramString(fullP),
        };
    }

    pagingInfo(setAutoFill) {
        const pc = this.pagingComp();
        if (!pc) return { available: false, mode: null, modeText: null, isAuto: false, pageNumber: null, pageCount: null, pageTitle: null, status: null };
        const pid = PreSonus.ParamID || {};
        const modeP = this.safeFindParam(pc, pid.kPagingMode || "pagingMode");
        const countP = this.safeFindParam(pc, pid.kPagingPageCount || "pageCount");
        const numP = this.safeFindParam(pc, pid.kPagingPageNumber || "pageNumber");
        const titleP = this.safeFindParam(pc, pid.kPagingPageTitle || "pageTitle");
        const statusP = this.safeFindParam(pc, pid.kPagingStatus || "pagingStatus");
        const kAuto = (PreSonus.PagingMode && PreSonus.PagingMode.kAuto !== undefined) ? PreSonus.PagingMode.kAuto : 2;
        if (setAutoFill && modeP && modeP.value !== kAuto && typeof modeP.setValue === "function") {
            modeP.setValue(kAuto, true);
        }
        const mode = modeP && modeP.value !== undefined ? modeP.value : null;
        return {
            available: true,
            mode: mode,
            modeText: this.paramString(modeP),
            isAuto: mode === kAuto,
            pageNumber: numP && typeof numP.value === "number" ? numP.value : null,
            pageCount: countP && typeof countP.value === "number" ? countP.value : null,
            pageTitle: this.paramString(titleP),
            status: this.paramString(statusP),
        };
    }

    genericStatus(setAutoFill) {
        const bank = this.plugBank();
        const paging = this.pagingInfo(setAutoFill);
        const focusDevice = this.focusDeviceInfo();
        if (!bank) {
            return {
                hasGenericMapping: false,
                plugBankConnected: false,
                remapHint: null,
                isFocus: false,
                focusDevice: focusDevice,
                paging: paging,
                knobCount: kKnobCount,
            };
        }
        const connected = typeof bank.isConnected === "function" ? !!bank.isConnected() : true;
        const hint = bank.remapHint !== undefined ? bank.remapHint : null;
        const kFocus = PreSonus.RemapHint && PreSonus.RemapHint.kFocus !== undefined ? PreSonus.RemapHint.kFocus : "focus";
        const isFocus = connected && (hint === kFocus || hint === "focus" || hint === 1);
        return {
            hasGenericMapping: true,
            plugBankConnected: connected,
            remapHint: hint,
            isFocus: isFocus,
            focusDevice: focusDevice,
            paging: paging,
            knobCount: kKnobCount,
        };
    }

    insertSlotOf(args) {
        if (!args || args.channel === undefined) return { error: "channel is required" };
        if (typeof args.slot !== "number" || args.slot < 0 || args.slot >= 16) return { error: "slot must be 0..15" };
        const c = this.channelByLabel(args.channel);
        if (c.error) return c;
        const meta = this.insertsOf(c.el).find(x => x.slot === args.slot);
        if (!meta) return { error: "no plug-in in slot " + args.slot + " on " + c.label };
        const bank = this.subBank(c.el, "inserts");
        const slotEl = bank ? bank.getElement(args.slot) : null;
        if (!slotEl) return { error: "insert slot element not available" };
        return { channel: c.label, channelIndex: c.index, slot: args.slot, plugin: meta.name, el: slotEl };
    }

    presetTarget(args) {
        if (args.channel !== undefined) return this.insertSlotOf(args);
        const model = this.hostComponent && this.hostComponent.model;
        const root = model && model.root;
        const music = root && typeof root.find === "function" && root.find("music");
        const bank = this.subBank(music, "instrument");
        const el = bank && bank.getElement(0);
        if (!el || typeof el.isConnected !== "function" || !el.isConnected())
            return { error: "Select one instrument track with an instrument" };
        const name = this.readParam(el, PreSonus.ParamID.kInsertName) || this.readParam(el, "@owner/deviceName");
        return { el: el, plugin: name ? String(name) : null };
    }

    presetControl(args) {
        const target = this.presetTarget(args);
        if (target.error) return target;
        const el = target.el;
        if (!el || typeof el.invokeMethod !== "function") return { error: "No device control" };
        if (args.op === "focus") {
            el.invokeMethod("interpretCommand", "Select Client", kSurfaceClassId);
            return { plugin: target.plugin, status: this.genericStatus(true) };
        }
        const status = this.genericStatus(false);
        const d = status.focusDevice;
        if (!status.isFocus || !d || !args.plugin || d.name !== args.plugin ||
            d.fullName !== args.fullName || target.plugin !== args.targetName)
            return { error: "Device changed" };
        if (args.op === "next" || args.op === "previous") {
            // Never route a preset change through the global active window.
            const result = el.invokeMethod("interpretCommand", "Presets", args.op === "next" ? "Next" : "Previous");
            return { acknowledged: !!result };
        }
        if (args.op !== "set" || typeof args.normalized !== "number" || !isFinite(args.normalized) ||
            args.normalized < 0 || args.normalized > 1) return { error: "Invalid preset operation" };
        const page = this.knobPage({page:args.page,autoFill:true});
        const item = page.items && page.items.find(x => x.knob === args.knob);
        if (!item || !page.isFocus || !page.paging.isAuto || page.paging.pageNumber !== args.page ||
            page.focusDevice.name !== args.plugin || page.focusDevice.fullName !== args.fullName ||
            item.title !== args.title || typeof item.normalized !== "number" ||
            typeof args.before !== "number" || Math.abs(item.normalized - args.before) > 0.000001)
            return { error: "Mapping or parameter changed" };
        return this.knobSet({page:args.page,knob:args.knob,expectedTitle:args.title,
            normalized:args.normalized,autoFill:true});
    }

    knobFocus(args) {
        const target = this.insertSlotOf(args);
        if (target.error) return target;
        const el = target.el;
        const beforeFocus = this.focusDeviceInfo();
        let method = "none";
        if (args.closeEditor === true) {
            if (typeof el.invokeMethod === "function") {
                el.invokeMethod("closeEditor");
                method = "closeEditor";
            }
        } else if (args.openEditor === true) {
            if (PreSonus.HostUtils && typeof PreSonus.HostUtils.openEditorAndFocus === "function") {
                PreSonus.HostUtils.openEditorAndFocus(this, el);
                method = "openEditorAndFocus";
            } else if (typeof el.invokeMethod === "function") {
                el.invokeMethod("openEditor");
                el.invokeMethod("interpretCommand", "Select Client", kSurfaceClassId);
                method = "openEditor+selectClient";
            }
        } else {
            if (typeof el.invokeMethod === "function") {
                el.invokeMethod("interpretCommand", "Select Client", kSurfaceClassId);
                method = "selectClient";
            }
        }
        const status = this.genericStatus(args.autoFill !== false && args.closeEditor !== true);
        return {
            channel: target.channel,
            channelIndex: target.channelIndex,
            slot: target.slot,
            plugin: target.plugin,
            method: method,
            beforeFocus: beforeFocus,
            hasGenericMapping: status.hasGenericMapping,
            plugBankConnected: status.plugBankConnected,
            remapHint: status.remapHint,
            isFocus: status.isFocus,
            focusDevice: status.focusDevice,
            paging: status.paging,
            knobCount: status.knobCount,
        };
    }

    knobMeta(el) {
        if (!el) return null;
        if (typeof el.isConnected === "function" && !el.isConnected()) return null;
        const pid = PreSonus.ParamID || {};
        const kTitle = pid.kTitle || "title";
        const kValue = pid.kValue || "value";
        const title = this.displayOf(el, kTitle);
        const rawTitle = title !== null ? title : this.readParam(el, kTitle);
        if (rawTitle === null || String(rawTitle) === "") return null;
        const raw = this.readParam(el, kValue);
        let text = null;
        let min = null;
        let max = null;
        let normalized = null;
        let hasFromString = false;
        const a = this.displayAlias;
        if (a && typeof el.connectAliasParam === "function") {
            el.connectAliasParam(a, kValue);
            if (typeof a.string === "string") text = a.string;
            if (typeof a.min === "number" && isFinite(a.min)) min = a.min;
            if (typeof a.max === "number" && isFinite(a.max)) max = a.max;
            if (typeof a.getNormalized === "function") {
                const n = a.getNormalized();
                if (typeof n === "number" && isFinite(n)) normalized = n;
            }
            if (normalized === null && typeof raw === "number" && min !== null && max !== null && max > min) {
                normalized = (raw - min) / (max - min);
            }
            hasFromString = typeof a.fromString === "function";
        }
        const discrete = min !== null && max !== null &&
            Math.floor(min) === min && Math.floor(max) === max &&
            max > min && (max - min) <= 64 &&
            (raw === null || (typeof raw === "number" && Math.floor(raw) === raw));
        return {
            title: String(rawTitle),
            value: raw,
            raw: raw,
            normalized: normalized,
            min: min,
            max: max,
            discrete: discrete,
            hasFromString: hasFromString,
            text: text,
        };
    }

    knobPage(args) {
        const bank = this.plugBank();
        if (!bank) return { error: "GenericMapping not available (reinstall MCP Bridge)" };
        const pc = this.pagingComp();
        const pid = PreSonus.ParamID || {};
        this.pagingInfo(args && args.autoFill === true);
        if (args && typeof args.page === "number" && args.page >= 1) {
            const numP = this.safeFindParam(pc, pid.kPagingPageNumber || "pageNumber");
            if (numP && numP.value !== args.page && typeof numP.setValue === "function") {
                numP.setValue(args.page, true);
            }
        }
        const items = [];
        for (let i = 0; i < kKnobCount; i++) {
            const el = typeof bank.find === "function" ? bank.find("knob[" + i + "]") : null;
            const meta = this.knobMeta(el);
            if (!meta) continue;
            items.push({
                knob: i,
                title: meta.title,
                value: meta.value,
                raw: meta.raw,
                normalized: meta.normalized,
                min: meta.min,
                max: meta.max,
                discrete: meta.discrete,
                text: meta.text,
            });
        }
        const status = this.genericStatus(false);
        return {
            hasGenericMapping: status.hasGenericMapping,
            plugBankConnected: status.plugBankConnected,
            remapHint: status.remapHint,
            isFocus: status.isFocus,
            focusDevice: status.focusDevice,
            paging: status.paging,
            knobCount: status.knobCount,
            items: items,
        };
    }

    knobSet(args) {
        if (!args || typeof args.knob !== "number" || Math.floor(args.knob) !== args.knob || args.knob < 0 || args.knob >= kKnobCount) {
            return { error: "knob must be 0.." + (kKnobCount - 1) };
        }
        const bank = this.plugBank();
        if (!bank) return { error: "GenericMapping not available (reinstall MCP Bridge)" };
        const pc = this.pagingComp();
        const pid = PreSonus.ParamID || {};
        this.pagingInfo(args.autoFill !== false);
        if (typeof args.page === "number" && args.page >= 1) {
            const numP = this.safeFindParam(pc, pid.kPagingPageNumber || "pageNumber");
            if (numP && numP.value !== args.page && typeof numP.setValue === "function") {
                numP.setValue(args.page, true);
            }
        }
        const el = typeof bank.find === "function" ? bank.find("knob[" + args.knob + "]") : null;
        const before = this.knobMeta(el);
        if (!before) return { error: "knob " + args.knob + " is not assigned" };
        if (args.expectedTitle && before.title.toLowerCase() !== String(args.expectedTitle).toLowerCase()) {
            return { error: "knob " + args.knob + " mismatch: expected " + args.expectedTitle + ", got " + before.title };
        }
        const kValue = pid.kValue || "value";
        const currentPage = this.pagingInfo(false).pageNumber;
        const a = this.displayAlias;
        const aliasOk = !!(a && typeof el.connectAliasParam === "function" && el.connectAliasParam(a, kValue) !== false);
        let writeMethod = "none";
        if (args.text !== undefined) {
            if (aliasOk && typeof a.fromString === "function") {
                a.fromString(String(args.text), true);
                writeMethod = "alias.fromString";
            } else {
                return {
                    knob: args.knob,
                    page: currentPage,
                    title: before.title,
                    writeMethod: "none",
                    unsupportedFromString: true,
                    before: before,
                    after: before,
                };
            }
        } else if (args.normalized !== undefined) {
            if (typeof args.normalized !== "number" || !isFinite(args.normalized) || args.normalized < 0 || args.normalized > 1) {
                return { error: "normalized must be 0..1" };
            }
            if (aliasOk && typeof a.setNormalized === "function") {
                a.setNormalized(args.normalized, true);
                writeMethod = "alias.setNormalized";
            } else {
                const targetVal = (before.min !== null && before.max !== null && before.max > before.min)
                    ? before.min + args.normalized * (before.max - before.min)
                    : args.normalized;
                if (aliasOk && typeof a.setValue === "function") {
                    a.setValue(targetVal, true);
                    writeMethod = "alias.setValue";
                } else if (typeof el.setParamValue === "function") {
                    el.setParamValue(kValue, targetVal);
                    writeMethod = "element.setParamValue";
                } else {
                    return { error: "cannot write knob " + args.knob };
                }
            }
        } else if (args.raw !== undefined) {
            if (typeof args.raw !== "number" || !isFinite(args.raw)) {
                return { error: "raw must be a finite number" };
            }
            if (before.min !== null && before.max !== null && (args.raw < before.min || args.raw > before.max)) {
                return { error: "raw " + args.raw + " out of range " + before.min + ".." + before.max };
            }
            if (aliasOk && typeof a.setValue === "function") {
                a.setValue(args.raw, true);
                writeMethod = "alias.setValue";
            } else if (typeof el.setParamValue === "function") {
                el.setParamValue(kValue, args.raw);
                writeMethod = "element.setParamValue";
            } else {
                return { error: "cannot write knob " + args.knob };
            }
        } else {
            return { error: "give one of normalized, raw or text" };
        }
        const after = this.knobMeta(el);
        return {
            knob: args.knob,
            page: currentPage,
            title: before.title,
            writeMethod: writeMethod,
            unsupportedFromString: false,
            before: before,
            after: after,
        };
    }

    knobInspect(args) {
        if (!args || typeof args.knob !== "number" || Math.floor(args.knob) !== args.knob || args.knob < 0 || args.knob >= kKnobCount) {
            return { error: "knob must be 0.." + (kKnobCount - 1) };
        }
        const bank = this.plugBank();
        if (!bank) return { error: "GenericMapping not available (reinstall MCP Bridge)" };
        const pc = this.pagingComp();
        const pid = PreSonus.ParamID || {};
        this.pagingInfo(args.autoFill !== false);
        if (typeof args.page === "number" && args.page >= 1) {
            const numP = this.safeFindParam(pc, pid.kPagingPageNumber || "pageNumber");
            if (numP && numP.value !== args.page && typeof numP.setValue === "function") {
                numP.setValue(args.page, true);
            }
        }
        const el = typeof bank.find === "function" ? bank.find("knob[" + args.knob + "]") : null;
        const meta = this.knobMeta(el);
        if (!meta) return { error: "knob " + args.knob + " is not assigned" };
        if (args.expectedTitle && meta.title.toLowerCase() !== String(args.expectedTitle).toLowerCase()) {
            return { error: "knob " + args.knob + " mismatch: expected " + args.expectedTitle + ", got " + meta.title };
        }
        const currentPage = this.pagingInfo(false).pageNumber;
        return {
            knob: args.knob,
            page: currentPage,
            title: meta.title,
            raw: meta.raw,
            normalized: meta.normalized,
            min: meta.min,
            max: meta.max,
            discrete: meta.discrete,
            text: meta.text,
        };
    }

    knobWriteDirect(args) {
        if (!args || typeof args.knob !== "number" || Math.floor(args.knob) !== args.knob || args.knob < 0 || args.knob >= kKnobCount) {
            return { error: "knob must be 0.." + (kKnobCount - 1) };
        }
        const bank = this.plugBank();
        if (!bank) return { error: "GenericMapping not available (reinstall MCP Bridge)" };
        const pc = this.pagingComp();
        const pid = PreSonus.ParamID || {};
        if (typeof args.page === "number" && args.page >= 1) {
            const numP = this.safeFindParam(pc, pid.kPagingPageNumber || "pageNumber");
            if (numP && numP.value !== args.page && typeof numP.setValue === "function") {
                numP.setValue(args.page, true);
            }
        }
        const el = typeof bank.find === "function" ? bank.find("knob[" + args.knob + "]") : null;
        if (!el || (typeof el.isConnected === "function" && !el.isConnected())) {
            return { error: "knob " + args.knob + " is not assigned" };
        }
        if (args.expectedTitle) {
            const kTitle = pid.kTitle || "title";
            const t = this.displayOf(el, kTitle);
            const rawTitle = t !== null ? t : this.readParam(el, kTitle);
            if (!rawTitle || String(rawTitle).toLowerCase() !== String(args.expectedTitle).toLowerCase()) {
                return { error: "knob " + args.knob + " mismatch: expected " + args.expectedTitle + ", got " + rawTitle };
            }
        }
        const kValue = pid.kValue || "value";
        const a = this.displayAlias;
        const aliasOk = !!(a && typeof el.connectAliasParam === "function" && el.connectAliasParam(a, kValue) !== false);
        const preferElement = args.writeStrategy !== "alias";
        const aMin = typeof args.min === "number" && isFinite(args.min) ? args.min
            : (aliasOk && typeof a.min === "number" && isFinite(a.min) ? a.min : null);
        const aMax = typeof args.max === "number" && isFinite(args.max) ? args.max
            : (aliasOk && typeof a.max === "number" && isFinite(a.max) ? a.max : null);
        let writeMethod = "none";
        let value = null;
        if (args.normalized !== undefined) {
            if (typeof args.normalized !== "number" || !isFinite(args.normalized) || args.normalized < 0 || args.normalized > 1) {
                return { error: "normalized must be 0..1" };
            }
            value = args.normalized;
            const targetVal = (aMin !== null && aMax !== null && aMax > aMin) ? aMin + value * (aMax - aMin) : value;
            if (preferElement && typeof el.setParamValue === "function" && el.setParamValue(kValue, targetVal) !== false) {
                writeMethod = "element.setParamValue";
            } else if (aliasOk && typeof a.setNormalized === "function") {
                a.setNormalized(value, true);
                writeMethod = "alias.setNormalized";
            } else if (aliasOk && typeof a.setValue === "function") {
                a.setValue(targetVal, true);
                writeMethod = "alias.setValue";
            } else if (typeof el.setParamValue === "function") {
                el.setParamValue(kValue, targetVal);
                writeMethod = "element.setParamValue";
            } else {
                return { error: "cannot write knob " + args.knob };
            }
        } else if (args.raw !== undefined) {
            if (typeof args.raw !== "number" || !isFinite(args.raw)) {
                return { error: "raw must be a finite number" };
            }
            value = args.raw;
            if (preferElement && typeof el.setParamValue === "function" && el.setParamValue(kValue, value) !== false) {
                writeMethod = "element.setParamValue";
            } else if (aliasOk && typeof a.setValue === "function") {
                a.setValue(value, true);
                writeMethod = "alias.setValue";
            } else if (typeof el.setParamValue === "function") {
                el.setParamValue(kValue, value);
                writeMethod = "element.setParamValue";
            } else {
                return { error: "cannot write knob " + args.knob };
            }
        } else {
            return { error: "give normalized or raw" };
        }
        return { ok: true, writeMethod: writeMethod, value: value };
    }
}

function createBridgeComponent() {
    return new BridgeComponent();
}
