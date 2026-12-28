// studio-one-mcp bridge core, shared by the device and component scripts.
//
// Studio One's script engine has no sockets, so the bridge talks to the outside
// world through a mailbox folder (path set in BridgeConfig.js at install time):
//
//   status.json    written by us: {protocol, session, startedAt, heartbeat, component}
//   request.json   written by the client (atomically): {id, op, args}
//   response.json  written by us: {id, session, ok, result | error, ms}
//
// Runs in the component script, the only one of the two with a Host object.
// Studio One 5 has no usable script timer, so the bridge is event-driven: after
// writing request.json the client sends a MIDI CC that the surface maps to the
// component's bridgeTick parameter, and each change calls tick().

const kProtocol = 2;
const kHeartbeatMs = 2000;

function newSession() {
    let s = "";
    for (let i = 0; i < 4; i++)
        s += ("00000000" + Math.floor(Math.random() * 4294967296).toString(16)).slice(-8);
    return s;
}

// JSON-safe view of anything, including host objects that JSON.stringify chokes on.
function describe(value, depth) {
    if (depth === undefined) depth = 2;
    if (value === null || value === undefined) return value === undefined ? "<undefined>" : null;
    const t = typeof value;
    if (t === "number" || t === "boolean" || t === "string") return value;
    if (t === "function") return "<function>";
    if (Array.isArray(value)) return depth <= 0 ? "<array " + value.length + ">" : value.slice(0, 200).map(v => describe(v, depth - 1));
    try {
        const json = JSON.stringify(value);
        if (json !== undefined && json !== "{}") return JSON.parse(json);
    } catch (_) {}
    if (depth <= 0) return "<object>";
    const out = {};
    let keys = [];
    try { keys = Object.getOwnPropertyNames(value); } catch (_) {}
    try { for (const k in value) if (keys.indexOf(k) < 0) keys.push(k); } catch (_) {}
    for (const k of keys.slice(0, 200)) {
        try { out[k] = describe(value[k], depth - 1); } catch (e) { out[k] = "<error " + e + ">"; }
    }
    if (!keys.length) { try { out["<string>"] = String(value); } catch (_) {} }
    return out;
}

class Mailbox {
    constructor(dirUrl) { this.dir = dirUrl.slice(-1) === "/" ? dirUrl : dirUrl + "/"; }
    url(name) { return Host.Url(this.dir + name); }
    read(name) {
        let f = null;
        try {
            if (!Host.IO.File(this.url(name)).exists()) return null;
            f = Host.IO.openTextFile(this.url(name), "utf-8");
            if (!f) return null;
            // The client always writes a single line of JSON.
            const text = f.readLine();
            return typeof text === "string" && text ? JSON.parse(text.replace(/^﻿/, "")) : null;
        } catch (_) {
            return null; // half-written or not JSON yet; try again next tick
        } finally { if (f) f.close(); }
    }
    write(name, value) {
        let f = null;
        try {
            f = Host.IO.createTextFile(this.url(name), "utf-8");
            if (!f) return false;
            f.writeString(JSON.stringify(value) + "\n");
            return true;
        } finally { if (f) f.close(); }
    }
}

class Bridge {
    constructor(config, component) {
        this.config = config;
        this.component = component;
        this.mailbox = new Mailbox(config.mailbox);
        this.session = newSession();
        this.startedAt = Date.now();
        this.seen = new Map();
        this.document = null;
        this.lastBeat = 0;
        this.clocks = {};       // tick counts per clock source, for diagnostics
        this.clockErrors = {};
        this.autoPass = null;
        this.lastAutoPass = null;
        this.beat(true);
    }

    close() {
        if (this.autoPass) {
            try { this.finishAutoPass("aborted", "Bridge closing"); } catch (_) {}
        }
        try { this.mailbox.write("status.json", { protocol: kProtocol, session: this.session, closed: true, heartbeat: Date.now() }); } catch (_) {}
    }

    documentKey() {
        const dm = appObject("DocumentManager");
        const doc = dm && has(dm, "activeDocument", "object") ? dm.activeDocument : null;
        const path = doc && has(doc,"path","object") && has(doc.path,"url","string") ? doc.path.url : "";
        if (!this.docToken || this.docRef !== doc || this.docPath !== path) {
            this.docRef = doc;
            this.docPath = path;
            this.docToken = newSession();
        }
        return this.docToken;
    }

    beat(force) {
        const key = this.documentKey();
        if (key !== this.document) { this.document = key; force = true; }
        const now = Date.now();
        if (!force && now - this.lastBeat < kHeartbeatMs) return;
        this.lastBeat = now;
        this.mailbox.write("status.json", {
            protocol: kProtocol, session: this.session, startedAt: this.startedAt, heartbeat: now,
            document: this.document, allowEval: false, scopedRequests: true, checkedMixer: true, clocks: this.clocks, clockErrors: this.clockErrors,
        });
    }

    tick(source) {
        if (source) this.clocks[source] = (this.clocks[source] || 0) + 1;
        const now = Date.now();
        this.beat(false);
        const req = this.mailbox.read("request.json");
        for (const [id, expiry] of this.seen) if (expiry <= now) this.seen.delete(id);
        if (!req || typeof req.id !== "string" || this.seen.has(req.id) ||
            req.session !== this.session || req.document !== this.document ||
            !Number.isFinite(req.expires) || req.expires <= now || req.expires > now + 60000) return;
        this.seen.set(req.id, req.expires);
        let result;
        try {
            result = this.handle(req.op, req.args || {});
        } catch (e) {
            result = fail(e && e.message || e); // only reachable for plain-JS errors
        }
        const reply = isFail(result)
            ? { id: req.id, session: this.session, ok: false, error: result.bridgeError }
            : { id: req.id, session: this.session, ok: true, result: result };
        reply.document = this.document;
        reply.ms = Date.now() - now;
        this.mailbox.write("response.json", reply);
    }

    // ---- operations -------------------------------------------------------------
    //
    // Nothing in the device scripts uses `throw`: failures are fail() values.
    // Studio One turns exceptions raised while it is calling into a script (and
    // any TypeError on a host object, caught or not) into a modal "Scripting
    // Error" dialog, and while one is open some edits (mute, solo) silently do
    // not apply. So also: check that a host member exists before calling it.

    handle(op, args) {
        switch (op) {
            case "ping": return { pong: true, session: this.session, time: Date.now() };
            case "channels": return this.fromComponent(c => c.channels());
            case "setChannel": return this.fromComponent(c => c.setChannel(args));
            case "command": return this.command(args);
            case "editorCommand": return this.editorCommand(args);
            case "listCommands": return this.listCommands(args);
            case "song": return this.song();
            case "tracks": return this.tracks(args);
            case "selectTrack": return this.selectTrack(args);
            case "notes": return this.notes(args);
            case "createPart": return this.createPart(args);
            case "editNotes": return this.editNotes(args);
            case "trackTask": return this.trackTask(args);
            case "plugins": return this.plugins(args);
            case "addPlugin": return this.addPlugin(args);
            case "metronome": return this.metronome(args);
            case "transport": return this.transport(args);
            case "setTransport": return this.setTransport(args);
            case "markers": return this.markers();
            case "addMarker": return this.addMarker(args);
            case "deleteMarker": return this.deleteMarker(args);
            case "selectEvents": return this.selectEvents(args);
            case "setLoop": return this.setLoop(args);
            case "takes": return this.takes(args);
            case "save": return this.run("File", args.newVersion ? "Save New Version" : "Save");
            case "undo": return this.repeat("Edit", "Undo", args.steps);
            case "redo": return this.repeat("Edit", "Redo", args.steps);
            case "trackState": return this.trackState(args);
            case "editEvents": return this.editEvents(args);
            case "addTrack": return this.addTrack(args);
            case "meters": return this.fromComponent(c => c.meters());
            case "inserts": return this.fromComponent(c => c.inserts(args));
            case "setInsertBypass": return this.fromComponent(c => c.setInsertBypass(args));
            case "sends": return this.fromComponent(c => c.sends(args));
            case "setSend": return this.fromComponent(c => c.setSend(args));
            case "setChannelLabel": return this.fromComponent(c => c.setChannelLabel(args));
            case "setChannelColor": return this.fromComponent(c => c.setChannelColor(args));
            case "setAutomation": return this.fromComponent(c => c.setAutomation(args));
            case "pluginParams": return this.fromComponent(c => c.pluginParams(args));
            case "setPluginParam": return this.fromComponent(c => c.setPluginParam(args));
            case "knobFocus": return this.fromComponent(c => c.knobFocus(args));
            case "knobPage": return this.fromComponent(c => c.knobPage(args));
            case "presetControl": {
                const state = this.song();
                if (!args || isFail(state) || !state.transport || state.transport.playing ||
                    state.transport.recording || this.autoPass) return fail("Stop transport and automation first");
                if (args.channel === undefined && (!state.selectedTracks || state.selectedTracks.length !== 1 ||
                    !args.track || state.selectedTracks[0] !== args.track)) return fail("Select the requested instrument track only");
                return this.fromComponent(c => c.presetControl(args));
            }
            case "knobSet": return this.fromComponent(c => c.knobSet(args));
            case "knobInspect": return this.fromComponent(c => c.knobInspect(args));
            case "knobAutoStart": return this.knobAutoStart(args);
            case "knobAutoStatus": return this.knobAutoStatus(args);
            case "knobAutoStop": return this.knobAutoStop(args);
            case "panner": return this.panner(args);
            case "eval": return fail("eval is disabled");
            case "checkedMixer": return this.checkedMixer(args);
            default: return fail("unknown op: " + op);
        }
    }

    // Validate in the same host tick as the write, after any mailbox delays.
    checkedMixer(a) {
        const s = this.song();
        if (isFail(s) || !s.fileUrl || s.fileUrl !== a.fileUrl || s.title !== a.title ||
            !s.transport || s.transport.playing !== false || s.transport.recording !== false ||
            this.document !== a.document || this.session !== a.session || !(a.until > Date.now())) return fail("document, session or transport changed");
        if (!a.selector || ["volume", "pan", "mute", "solo"].indexOf(a.field) < 0 ||
            typeof a.value !== "number" || !(a.value >= 0 && a.value <= (a.field === "volume" ? Math.sqrt(10) : 1)) ||
            ((a.field === "mute" || a.field === "solo") && a.value !== 0 && a.value !== 1)) return fail("invalid mixer change");
        const rows = this.fromComponent(c => c.channels());
        if (!Array.isArray(rows)) return fail("no mixer");
        const hits = rows.filter(c => c.label === a.selector.label && c.index === a.selector.index);
        const row = hits[0];
        if (hits.length !== 1 || row.index !== a.selector.index ||
            !a.selector.kind ||
            row.automation !== a.automation || ["off","read"].indexOf(row.automation) < 0 ||
            typeof row[a.field] !== "number" || row[a.field] !== a.before) return fail("mixer changed, preview again");
        return this.fromComponent(c => c.setChannel({channel: a.selector, field:a.field, value:a.value}));
    }

    // Component methods report failure as { error } (see BridgeComponent.js).
    fromComponent(fn) {
        if (!this.component) return fail("mixer not available (no control-surface component)");
        const r = fn(this.component);
        if (r && !Array.isArray(r) && typeof r.error === "string") return fail(r.error);
        return r;
    }

    // ---- real-time VST3 / insert knob automation runner -----------------------

    knobAutoStart(args) {
        if (this.autoPass) return fail("Another knob automation pass is already running (" + this.autoPass.id + ")");
        if (!this.component) return fail("mixer not available (no control-surface component)");
        if (!args || args.channel === undefined || args.channel === null) return fail("channel is required");
        if (typeof args.page !== "number" || Math.floor(args.page) !== args.page || args.page < 1) return fail("page must be >= 1");
        if (typeof args.knob !== "number" || Math.floor(args.knob) !== args.knob || args.knob < 0 || args.knob >= 64) return fail("knob must be 0..63");

        const mode = args.mode || "latch";
        if (mode !== "latch" && mode !== "write") return fail("mode must be latch or write");
        const endMode = args.endMode || "read";
        if (endMode !== "read" && endMode !== "restore") return fail("endMode must be read or restore");
        const valueKind = args.valueKind || "normalized";
        if (valueKind !== "normalized" && valueKind !== "raw") return fail("valueKind must be normalized or raw");

        if (!Array.isArray(args.points) || args.points.length < 2) return fail("points must have at least 2 entries");
        const pts = [];
        for (let i = 0; i < args.points.length; i++) {
            const pt = args.points[i];
            if (!pt || typeof pt.t !== "number" || !isFinite(pt.t) || pt.t < 0 || typeof pt.v !== "number" || !isFinite(pt.v)) {
                return fail("invalid point at index " + i);
            }
            if (valueKind === "normalized" && (pt.v < 0 || pt.v > 1)) {
                return fail("normalized point value out of 0..1 at index " + i);
            }
            pts.push({ t: pt.t, v: pt.v, curve: pt.curve || "linear" });
        }
        pts.sort((a, b) => a.t - b.t);
        const from = pts[0].t;
        const to = pts[pts.length - 1].t;
        if (to <= from) return fail("points must span non-zero time");
        if (to - from > 600) return fail("at most 600 seconds at a time (real-time pass)");

        const tpState = this.transportState();
        if (isFail(tpState)) return tpState;
        if (tpState.playing || tpState.recording) return fail("stop playback first");

        const chCheck = this.component.channelByLabel(args.channel);
        if (chCheck && chCheck.error) return fail(chCheck.error);

        const inspect = this.component.knobInspect({
            page: args.page,
            knob: args.knob,
            expectedTitle: args.expectedTitle,
            autoFill: true,
        });
        if (inspect && inspect.error) return fail(inspect.error);

        const beforeTransport = {
            positionSeconds: tpState.position && typeof tpState.position.seconds === "number" ? Math.max(0, tpState.position.seconds) : 0,
            loop: !!tpState.loop,
            precount: !!tpState.precount,
            preroll: !!tpState.preroll,
        };

        const initVal = inspect.discrete ? Math.round(pts[0].v) : pts[0].v;
        let writeStrategy = args.writeStrategy === "alias" ? "alias" : "element";
        let initWrite = this.component.knobWriteDirect({
            page: args.page,
            knob: args.knob,
            expectedTitle: args.expectedTitle,
            min: inspect.min,
            max: inspect.max,
            writeStrategy: writeStrategy,
            [valueKind]: initVal,
        });
        if (initWrite && initWrite.error) return fail(initWrite.error);

        // Verify element.setParamValue actually moves the plug-in knob; if unchanged on a
        // non-trivial delta, automatically fall back to alias writes.
        if (writeStrategy === "element" && initWrite.writeMethod === "element.setParamValue") {
            const expectedInitRaw = valueKind === "raw"
                ? initVal
                : (inspect.min !== null && inspect.max !== null && inspect.max > inspect.min
                    ? inspect.min + initVal * (inspect.max - inspect.min)
                    : initVal);
            if (typeof inspect.raw === "number" && Math.abs(expectedInitRaw - inspect.raw) > 1e-3) {
                const checkAfter = this.component.knobInspect({
                    page: args.page,
                    knob: args.knob,
                    expectedTitle: args.expectedTitle,
                    autoFill: false,
                });
                if (checkAfter && !checkAfter.error && typeof checkAfter.raw === "number" && Math.abs(checkAfter.raw - inspect.raw) < 1e-4) {
                    writeStrategy = "alias";
                    initWrite = this.component.knobWriteDirect({
                        page: args.page,
                        knob: args.knob,
                        expectedTitle: args.expectedTitle,
                        min: inspect.min,
                        max: inspect.max,
                        writeStrategy: "alias",
                        [valueKind]: initVal,
                    });
                    if (initWrite && initWrite.error) return fail(initWrite.error);
                }
            }
        }

        const seekRes = this.setTransport({
            positionSeconds: from,
            loop: false,
            precount: false,
            preroll: false,
        });
        if (isFail(seekRes)) {
            if (inspect.raw !== null && inspect.raw !== undefined) {
                this.component.knobWriteDirect({ page: args.page, knob: args.knob, expectedTitle: args.expectedTitle, raw: inspect.raw });
            }
            this.setTransport(beforeTransport);
            return seekRes;
        }

        const autoRes = this.component.setAutomation({ channel: args.channel, mode: mode });
        if (autoRes && autoRes.error) {
            if (inspect.raw !== null && inspect.raw !== undefined) {
                this.component.knobWriteDirect({ page: args.page, knob: args.knob, expectedTitle: args.expectedTitle, raw: inspect.raw });
            }
            this.setTransport(beforeTransport);
            return fail(autoRes.error);
        }
        const beforeAutoMode = autoRes.before || "off";

        const playRes = this.transport({ action: "play" });
        if (isFail(playRes)) {
            this.component.setAutomation({ channel: args.channel, mode: beforeAutoMode });
            if (inspect.raw !== null && inspect.raw !== undefined) {
                this.component.knobWriteDirect({ page: args.page, knob: args.knob, expectedTitle: args.expectedTitle, raw: inspect.raw });
            }
            this.setTransport(beforeTransport);
            return playRes;
        }

        const id = newSession();
        const now = Date.now();
        this.autoPass = {
            id: id,
            document: this.document,
            channel: args.channel,
            page: args.page,
            knob: args.knob,
            expectedTitle: args.expectedTitle || inspect.title,
            mode: mode,
            endMode: endMode,
            valueKind: valueKind,
            writeStrategy: writeStrategy,
            discrete: !!inspect.discrete,
            min: inspect.min,
            max: inspect.max,
            beforeRaw: inspect.raw,
            beforeNormalized: inspect.normalized,
            beforeVal: valueKind === "normalized" ? inspect.normalized : inspect.raw,
            beforeAutoMode: beforeAutoMode,
            beforeTransport: beforeTransport,
            points: pts,
            from: from,
            to: to,
            startedAt: now,
            lastTickAt: now,
            deadlineAt: now + Math.ceil((to - from + 10) * 1000),
            ticks: 0,
            writes: 0,
            stepMsSum: 0,
            stepMsCount: 0,
            latchKicked: false,
            lastDiscreteWritten: inspect.discrete ? initVal : null,
            firstWrite: null,
            lastWrite: null,
            writeMethod: initWrite.writeMethod || null,
        };

        return {
            id: id,
            state: "running",
            channel: args.channel,
            page: args.page,
            knob: args.knob,
            title: inspect.title,
            mode: mode,
            endMode: endMode,
            valueKind: valueKind,
            from: from,
            to: to,
            beforeAutoMode: beforeAutoMode,
            beforeRaw: inspect.raw,
            beforeNormalized: inspect.normalized,
        };
    }

    autoTick() {
        const p = this.autoPass;
        if (!p) return;
        const now = Date.now();
        if (p.ticks > 0) {
            p.stepMsSum += Math.max(0, now - p.lastTickAt);
            p.stepMsCount += 1;
        }
        p.lastTickAt = now;
        p.ticks += 1;

        if (this.documentKey() !== p.document) {
            this.finishAutoPass("aborted", "Active song changed during automation pass");
            return;
        }

        const tp = this.transportPanel();
        if (!tp) {
            this.finishAutoPass("aborted", "Transport panel unavailable");
            return;
        }

        const pt = tp.findParameter("primaryTime");
        const st = tp.findParameter("start");
        const pos = pt && typeof pt.value === "number" ? pt.value : null;
        const playing = st ? !!st.value : false;

        if (pos === null) {
            this.finishAutoPass("aborted", "Could not read transport position");
            return;
        }
        if (now > p.deadlineAt) {
            this.finishAutoPass("aborted", "Automation pass timed out");
            return;
        }
        if (!playing && (p.ticks > 15 || now - p.startedAt > 1500)) {
            if (pos >= p.to) {
                const finalV = p.discrete ? Math.round(p.points[p.points.length - 1].v) : p.points[p.points.length - 1].v;
                this.component.knobWriteDirect({
                    page: p.page,
                    knob: p.knob,
                    expectedTitle: p.expectedTitle,
                    min: p.min,
                    max: p.max,
                    writeStrategy: p.writeStrategy,
                    [p.valueKind]: finalV,
                });
                this.finishAutoPass("done", null);
                return;
            }
            this.finishAutoPass("aborted", "Transport stopped before reaching end time");
            return;
        }

        if (pos >= p.to) {
            const endV = p.discrete ? Math.round(p.points[p.points.length - 1].v) : p.points[p.points.length - 1].v;
            const endWr = this.component.knobWriteDirect({
                page: p.page,
                knob: p.knob,
                expectedTitle: p.expectedTitle,
                min: p.min,
                max: p.max,
                writeStrategy: p.writeStrategy,
                [p.valueKind]: endV,
            });
            if (endWr && !endWr.error) {
                p.writes += 1;
                p.lastWrite = [Math.round(pos * 1000) / 1000, Math.round(endV * 100000) / 100000];
                if (!p.firstWrite) p.firstWrite = p.lastWrite;
            }
            this.finishAutoPass("done", null);
            return;
        }

        if (!playing) return;

        let targetVal = evalAutoCurve(p.points, pos);
        if (p.discrete) {
            targetVal = Math.round(targetVal);
            if (p.latchKicked && p.lastDiscreteWritten === targetVal) return;
        } else if (!p.latchKicked && p.mode === "latch" && typeof p.beforeVal === "number" && Math.abs(targetVal - p.beforeVal) < 1e-4) {
            if (p.valueKind === "normalized") {
                targetVal = targetVal + 1e-4 <= 1 ? targetVal + 1e-4 : targetVal - 1e-4;
            } else {
                const span = (p.max !== null && p.min !== null && p.max > p.min) ? (p.max - p.min) * 1e-4 : 1e-4;
                const hi = p.max !== null ? p.max : Infinity;
                targetVal = targetVal + span <= hi ? targetVal + span : targetVal - span;
            }
        }

        const wr = this.component.knobWriteDirect({
            page: p.page,
            knob: p.knob,
            expectedTitle: p.expectedTitle,
            min: p.min,
            max: p.max,
            writeStrategy: p.writeStrategy,
            [p.valueKind]: targetVal,
        });
        if (wr && wr.error) {
            this.finishAutoPass("aborted", wr.error);
            return;
        }
        p.latchKicked = true;
        if (p.discrete) p.lastDiscreteWritten = targetVal;
        p.writes += 1;
        if (wr && wr.writeMethod) p.writeMethod = wr.writeMethod;
        const rec = [Math.round(pos * 1000) / 1000, Math.round(targetVal * 100000) / 100000];
        if (!p.firstWrite) p.firstWrite = rec;
        p.lastWrite = rec;
    }

    finishAutoPass(finalState, errMsg) {
        const p = this.autoPass;
        if (!p) return null;
        this.autoPass = null;
        const failures = [];

        const stopRes = this.transport({ action: "stop" });
        if (isFail(stopRes)) failures.push("transport.stop: " + stopRes.bridgeError);

        const targetAutoMode = (finalState === "done" && p.endMode !== "restore") ? "read" : (p.beforeAutoMode || "off");
        const autoRes = this.component ? this.component.setAutomation({ channel: p.channel, mode: targetAutoMode }) : { error: "no component" };
        if (autoRes && autoRes.error) failures.push("setAutomation: " + autoRes.error);

        if (finalState !== "done" && p.beforeRaw !== null && p.beforeRaw !== undefined && this.component) {
            const rst = this.component.knobWriteDirect({
                page: p.page,
                knob: p.knob,
                expectedTitle: p.expectedTitle,
                min: p.min,
                max: p.max,
                writeStrategy: p.writeStrategy,
                raw: p.beforeRaw,
            });
            if (rst && rst.error) failures.push("restoreKnob: " + rst.error);
        }

        const tpRes = this.setTransport(p.beforeTransport);
        if (isFail(tpRes)) failures.push("setTransport: " + tpRes.bridgeError);

        const summary = {
            id: p.id,
            state: failures.length && finalState === "done" ? "done_with_warnings" : finalState,
            error: errMsg || null,
            channel: p.channel,
            page: p.page,
            knob: p.knob,
            title: p.expectedTitle,
            mode: p.mode,
            endMode: p.endMode,
            automationModeAfter: autoRes && autoRes.after ? autoRes.after : targetAutoMode,
            valueKind: p.valueKind,
            writeMethod: p.writeMethod,
            from: p.from,
            to: p.to,
            ticks: p.ticks,
            writes: p.writes,
            avgStepMs: p.stepMsCount > 0 ? Math.round((p.stepMsSum / p.stepMsCount) * 10) / 10 : null,
            first: p.firstWrite,
            last: p.lastWrite,
            elapsedMs: Date.now() - p.startedAt,
            restoreFailures: failures,
        };
        this.lastAutoPass = summary;
        return summary;
    }

    knobAutoStatus(args) {
        const reqId = args && args.id ? String(args.id) : null;
        if (this.autoPass && (!reqId || this.autoPass.id === reqId)) {
            const p = this.autoPass;
            const tpState = this.transportState();
            const pos = !isFail(tpState) && tpState.position ? tpState.position.seconds : null;
            return {
                id: p.id,
                state: "running",
                pos: pos,
                from: p.from,
                to: p.to,
                ticks: p.ticks,
                writes: p.writes,
                elapsedMs: Date.now() - p.startedAt,
            };
        }
        if (this.lastAutoPass && (!reqId || this.lastAutoPass.id === reqId)) {
            return this.lastAutoPass;
        }
        return { id: reqId, state: "idle" };
    }

    knobAutoStop(args) {
        if (!this.autoPass) {
            return this.lastAutoPass || { id: args && args.id ? args.id : null, state: "idle" };
        }
        if (args && args.id && this.autoPass.id !== args.id) {
            return fail("Active automation pass id mismatch: " + this.autoPass.id);
        }
        return this.finishAutoPass("aborted", "Cancelled by client");
    }

    // An edit command sent to the song's arrangement editor itself. Edit/Copy and
    // Edit/Paste through Host.GUI.Commands go to whichever view has the keyboard
    // focus: after a song was reopened, Paste "ran" and pasted nothing (5.5.2).
    // The editor object takes them whatever is focused.
    editorCommand(args) {
        if (!args.category || !args.name) return fail("category and name are required");
        const ed = docObject("Editor");
        if (!ed || !has(ed, "interpretCommand", "function")) return this.command(args);
        return { executed: !!ed.interpretCommand(String(args.category), String(args.name)), via: "editor" };
    }

    // checkOnly asks whether the command is currently enabled without running it
    // (the same query Studio One makes to grey out menu items).
    command(args) {
        if (!args.category || !args.name) return fail("category and name are required");
        const cmds = Host.GUI.Commands;
        if (!cmds.findCommand(String(args.category), String(args.name)))
            return fail("unknown command: " + args.category + "/" + args.name + " (see listCommands)");
        if (args.checkOnly) return { enabled: !!cmds.interpretCommand(args.category, args.name, true) };
        const ok = args.args
            ? cmds.interpretCommand(args.category, args.name, false, Host.Attributes(args.args))
            : cmds.interpretCommand(args.category, args.name);
        return { executed: !!ok };
    }

    listCommands(args) {
        const it = Host.GUI.Commands.newCommandIterator();
        const out = [];
        const filter = args.filter ? String(args.filter).toLowerCase() : null;
        while (it && !it.done()) {
            const c = it.next();
            if (!c) break;
            const entry = { category: String(c.category), name: String(c.name) };
            if (filter && (entry.category + " " + entry.name).toLowerCase().indexOf(filter) < 0) continue;
            if (args.withState) entry.enabled = !!Host.GUI.Commands.interpretCommand(entry.category, entry.name, true);
            out.push(entry);
        }
        return out;
    }

    // ---- song, tracks, transport (document object model) ----------------------

    transportPanel() {
        const tp = docObject("Environment/TransportPanel");
        return tp && has(tp, "findParameter", "function") ? tp : null;
    }

    transportState() {
        const tp = this.transportPanel();
        if (!tp) return fail("no song open");
        const param = n => tp.findParameter(n) || null;
        const val = n => { const p = param(n); return p ? p.value : null; };
        const time = n => { const p = param(n); return p ? { seconds: p.value, display: String(p.string) } : null; };
        return {
            playing: !!val("start"), recording: !!val("record"), loop: !!val("loop"),
            precount: !!val("precount"), preroll: !!val("preroll"),
            tempo: val("tempo"),
            position: time("primaryTime"),
            timeFormat: param("primaryTimeFormat") ? String(param("primaryTimeFormat").string) : null,
            loopRange: { start: time("loopStart"), end: time("loopEnd") },
            // Auto Punch records between the loop locators. "punchIn" is punch-in;
            // "punch" is on whenever any autopunch is (5.5.2), so punch-out alone
            // cannot be told apart once punch-in is on.
            autopunch: param("punchIn") ? { punchIn: !!val("punchIn"), any: !!val("punch") } : null,
        };
    }

    // Track edits through the "MCP Track Edit" task (device/EditTasks): routing,
    // folders, event names. Request in track-edit-request.json, result in
    // track-edit-result.json; the task needs no selection.
    trackTask(args) {
        if (!Array.isArray(args.ops) || !args.ops.length) return fail("ops: one or more track edit operations");
        if (!Host.GUI.Commands.findCommand("Track", "MCP Track Edit")) return fail("the MCP Track Edit task is not installed: reinstall the device, then restart Studio One");
        const id = newSession();
        this.mailbox.write("track-edit-result.json", { id: null });
        this.mailbox.write("track-edit-request.json", { id: id, ops: args.ops });
        const r = this.run("Track", "MCP Track Edit");
        if (isFail(r)) return r;
        const res = this.mailbox.read("track-edit-result.json");
        if (!res || res.id !== id) return fail("the track edit task did not report back");
        if (res.error) return fail(res.error);
        return { results: res.results };
    }

    song() {
        const transport = this.transportState();
        if (isFail(transport)) return transport;
        const dm = appObject("DocumentManager");
        const doc = dm && has(dm, "activeDocument", "object") ? dm.activeDocument : null;
        const list = trackList();
        const path = doc && has(doc, "path", "object") && has(doc.path, "url", "string") ? doc.path.url : null;
        return {
            title: doc ? String(doc.title) : null,
            fileUrl: path,
            transport: transport,
            trackCount: list ? uniqueTracks(list).length : null,
            selectedTracks: list ? selectedTracks(list).map(t => String(t.name)) : [],
        };
    }

    tracks(args) {
        const list = trackList();
        if (!list) return fail("no song open");
        const withEvents = args.events !== false;
        const maxEvents = args.maxEvents === undefined ? 50 : args.maxEvents;
        const filter = args.name ? String(args.name).toLowerCase() : null;
        const selected = selectedTracks(list);
        const out = [];
        for (const t of uniqueTracks(list)) {
            const name = String(t.name);
            if (filter && name.toLowerCase().indexOf(filter) < 0) continue;
            const entry = {
                index: has(t, "trackIndex", "number") ? t.trackIndex : out.length,
                name: name,
                mediaType: has(t, "mediaType", "string") ? t.mediaType : null,
                color: has(t, "color", "number") ? "#" + ("000000" + (t.color & 0xffffff).toString(16)).slice(-6) : null,
                channel: t.channel && has(t.channel, "label", "string") ? t.channel.label : null,
                takes: t.layers && has(t.layers, "count", "number") ? t.layers.count : null,
                selected: selected.indexOf(t) >= 0,
            };
            if (withEvents) {
                const events = trackEvents(t);
                entry.eventCount = events.length;
                entry.events = events.slice(0, maxEvents);
            }
            out.push(entry);
        }
        return out;
    }

    // Metronome settings: the document's Environment/Metronome parameters
    // (clickOn, precount, preroll, bars = precount length 1..16), read and set.
    metronome(args) {
        const m = docObject("Environment/Metronome");
        if (!m || !has(m, "findParameter", "function")) return fail("metronome not available (no song open?)");
        const fields = { click: "clickOn", precount: "precount", preroll: "preroll", precountBars: "bars" };
        for (const key in fields) {
            if (args[key] === undefined) continue;
            const p = m.findParameter(fields[key]);
            if (!p || !has(p, "setValue", "function")) return fail(key + " not available");
            const v = typeof args[key] === "boolean" ? (args[key] ? 1 : 0) : args[key];
            if (typeof v !== "number" || v < p.min || v > p.max) return fail(key + " must be from " + p.min + " to " + p.max);
            p.setValue(v, true);
        }
        const out = {};
        for (const key in fields) {
            const p = m.findParameter(fields[key]);
            out[key] = p ? (key === "precountBars" ? p.value : !!p.value) : null;
        }
        return out;
    }

    // Notes of an instrument track's parts. A part's createSequenceIterator()
    // walks its notes with done()/next() (its createIterator() gives nothing):
    // pitch, velocity 0..1, startTime/endTime in song seconds, startTime.musical
    // in quarter-note beats. Read-only: editing notes needs an edit task.
    notes(args) {
        const list = trackList();
        if (!list) return fail("no song open");
        const matches = uniqueTracks(list).filter(t => String(t.name) === String(args.track));
        if (matches.length !== 1) return fail(matches.length ? "track name is ambiguous: " + args.track : "no track named " + args.track);
        const t = matches[0];
        const max = args.maxNotes === undefined ? 500 : args.maxNotes;
        const parts = [];
        let total = 0;
        let skipped = 0;
        const it = has(t, "createIterator", "function") ? t.createIterator() : null;
        let ev;
        while (it && (ev = it.next())) {
            if (!has(ev, "createSequenceIterator", "function")) continue;
            const part = {
                name: has(ev, "name", "string") ? ev.name : "", start: seconds(ev.startTime), end: seconds(ev.endTime),
                startBeat: ev.startTime && has(ev.startTime, "musical", "number") ? Math.round(ev.startTime.musical * 1000) / 1000 : null,
                muted: !!ev.isMuted, notes: [], noteCount: 0,
            };
            const ni = ev.createSequenceIterator();
            while (ni && has(ni, "done", "function") && !ni.done()) {
                const n = ni.next();
                if (!n) break;
                part.noteCount++;
                if (total >= max) { skipped++; continue; }
                total++;
                const start = seconds(n.startTime), end = seconds(n.endTime);
                part.notes.push({
                    pitch: has(n, "pitch", "number") ? n.pitch : null,
                    velocity: has(n, "velocity", "number") ? Math.round(n.velocity * 127) : null,
                    start: start, end: end,
                    length: start !== null && end !== null ? Math.round((end - start) * 1000) / 1000 : null,
                    beat: n.startTime && has(n.startTime, "musical", "number") ? Math.round(n.startTime.musical * 1000) / 1000 : null,
                    muted: !!n.isMuted,
                });
            }
            parts.push(part);
        }
        const mediaType = has(t, "mediaType", "string") ? t.mediaType : null;
        return { track: String(t.name), mediaType: mediaType, parts: parts, truncated: skipped > 0 };
    }

    // ---- plug-ins by name ------------------------------------------------------
    //
    // Studio One's plug-in picker (Host:PlugInMenuParam, as its Add Tracks script
    // uses) lists installed effects: set a category, step through the values, read
    // each name from .string, and getSelectedClass() gives the class id. A channel's
    // Inserts folder takes that id in insertDeviceClass (checked on 5.5.2: it adds
    // the plug-in). Added this way it is not on the undo stack, and scripts have no
    // way to remove a plug-in, so removing one is by hand.

    // category: "AudioEffect" (default) or "AudioSynth" (instruments).
    pluginMenu(category) {
        if (!Host.Classes || !has(Host.Classes, "createInstance", "function")) return null;
        const menu = Host.Classes.createInstance("Host:PlugInMenuParam");
        if (!menu || !has(menu, "setCategory", "function") || !has(menu, "setValue", "function") || !has(menu, "getSelectedClass", "function")) return null;
        menu.setCategory(category || "AudioEffect");
        return menu;
    }

    plugins(args) {
        const menu = this.pluginMenu(args.kind === "instrument" ? "AudioSynth" : "AudioEffect");
        if (!menu) return fail("the plug-in list is not available");
        const names = [];
        for (let i = menu.min; i <= menu.max; i++) {
            menu.setValue(i, true);
            const n = String(menu.string);
            if (names.indexOf(n) < 0) names.push(n);
        }
        const f = args.filter ? String(args.filter).toLowerCase() : null;
        return { plugins: f ? names.filter(n => n.toLowerCase().indexOf(f) >= 0) : names };
    }

    mixerChannel(label) {
        const con = docObject("Environment/MixerConsole");
        if (!con || !has(con, "getChannelList", "function")) return fail("the mixer console is not available");
        const list = con.getChannelList(1);
        if (!list || !has(list, "getChannel", "function")) return fail("the mixer console is not available");
        // Studio Pro 8 also lists each instrument track's note channel (mediaType
        // "Music") under the same label as its audio channel; the audio one is meant.
        let hits = [];
        for (let i = 0; i < list.numChannels; i++) {
            const c = list.getChannel(i);
            if (c && c.label === label) hits.push(c);
        }
        const audio = hits.filter(c => c.mediaType === "Audio");
        if (hits.length > 1 && audio.length === 1) hits = audio;
        if (hits.length !== 1) return fail(hits.length ? "channel name is ambiguous: " + label : "no channel named " + label);
        return hits[0];
    }

    addPlugin(args) {
        const menu = this.pluginMenu();
        if (!menu) return fail("the plug-in list is not available");
        const want = String(args.plugin || "");
        let exact = -1, loose = -1;
        for (let i = menu.min; i <= menu.max; i++) {
            menu.setValue(i, true);
            const n = String(menu.string);
            if (n === want && exact < 0) exact = i;
            if (n.toLowerCase() === want.toLowerCase() && loose < 0) loose = i;
        }
        const at = exact >= 0 ? exact : loose;
        if (at < 0) return fail("no plug-in named " + want + " (live_plugins lists them)");
        menu.setValue(at, true);
        const name = String(menu.string);
        const cls = menu.getSelectedClass();
        const ch = this.mixerChannel(args.channel);
        if (isFail(ch)) return ch;
        const ins = has(ch, "find", "function") ? ch.find("Inserts") : null;
        if (!ins || !has(ins, "insertDeviceClass", "function")) return fail(args.channel + " has no insert rack to add to");
        if (!ins.insertDeviceClass(cls)) return fail("Studio One did not add " + name);
        const rack = this.fromComponent(c => c.inserts({ channel: args.channel }));
        return { channel: args.channel, added: name, inserts: isFail(rack) || !rack.length ? null : rack[0].inserts };
    }

    // Create an empty instrument part on an instrument track using the song's loop
    // range and "Instrument Parts/Insert Instrument Part", then restore loop and
    // playhead even if an error happens.
    createPart(args) {
        if (!args || typeof args.track !== "string" || !args.track.trim()) return fail("track is required");
        const tpState = this.transportState();
        if (isFail(tpState)) return tpState;
        if (tpState.playing || tpState.recording) return fail("stop playback first");
        if (!Host.GUI.Commands.findCommand("Instrument Parts", "Insert Instrument Part")) {
            return fail("Instrument Parts/Insert Instrument Part command is not available");
        }
        const list = trackList();
        if (!list) return fail("no song open");
        const matches = uniqueTracks(list).filter(t => String(t.name) === String(args.track));
        if (matches.length !== 1) return fail(matches.length ? "track name is ambiguous: " + args.track : "no track named " + args.track);
        const mediaType = has(matches[0], "mediaType", "string") ? matches[0].mediaType : null;
        if (mediaType !== "Music") return fail("createPart requires an instrument track (got " + (mediaType || "unknown") + ")");

        const isTimeVal = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0) ||
            (typeof v === "string" && /^\d+(\.\d+){0,3}$/.test(v));
        if (!isTimeVal(args.start)) return fail("createPart.start must be seconds >= 0 or bars like \"9.1.1.0\"");
        const rangeKeys = ["end", "lengthBars", "lengthBeats"].filter(k => args[k] !== undefined);
        if (rangeKeys.length !== 1) return fail("createPart needs strictly one of end, lengthBars or lengthBeats");
        if (args.end !== undefined && !isTimeVal(args.end)) return fail("createPart.end must be seconds >= 0 or bars like \"13.1.1.0\"");
        if (args.lengthBars !== undefined && (typeof args.lengthBars !== "number" || Math.floor(args.lengthBars) !== args.lengthBars || args.lengthBars < 1)) {
            return fail("createPart.lengthBars must be a positive integer");
        }
        if (args.lengthBeats !== undefined && (typeof args.lengthBeats !== "number" || !Number.isFinite(args.lengthBeats) || args.lengthBeats <= 0)) {
            return fail("createPart.lengthBeats must be a positive number");
        }

        const tp = this.transportPanel();
        if (!tp) return fail("no song open");
        const pt = tp.findParameter("primaryTime");
        const ls = tp.findParameter("loopStart");
        const le = tp.findParameter("loopEnd");
        if (!pt || !has(pt, "setValue", "function") || !ls || !le || !has(ls, "setValue", "function") || !has(le, "setValue", "function")) {
            return fail("transport loop parameters are not available");
        }

        const beforePos = pt.value;
        const beforeLoop = saveLoop(tp);
        const beforeLoopEnabled = !!tpState.loop;
        const tempo = typeof tpState.tempo === "number" && tpState.tempo > 0 ? tpState.tempo : 120;
        const beatsPerBar = 4;
        const inSecondsMode = typeof pt.string === "string" && pt.string.indexOf(":") >= 0;

        const resolveTimeSec = (val) => {
            if (typeof val === "number") {
                const r = setTime(pt, val);
                return isFail(r) ? r : pt.value;
            }
            if (inSecondsMode) {
                const sec = barStringToSeconds(val, tempo, beatsPerBar);
                if (sec === null) return fail("time must be seconds (number) or bars like \"9.1.1.0\"");
                pt.setValue(sec, true);
                return pt.value;
            }
            const r = setTime(pt, val);
            return isFail(r) ? r : pt.value;
        };

        const startSec = resolveTimeSec(args.start);
        if (isFail(startSec)) { pt.setValue(beforePos, true); return startSec; }

        let endSec = null;
        if (args.end !== undefined) {
            endSec = resolveTimeSec(args.end);
            if (isFail(endSec)) { pt.setValue(beforePos, true); return endSec; }
        } else if (args.lengthBars !== undefined) {
            if (typeof args.start === "string") {
                const endBarStr = addBarsToTimeStr(args.start, args.lengthBars);
                endSec = resolveTimeSec(endBarStr);
                if (isFail(endSec)) { pt.setValue(beforePos, true); return endSec; }
            } else {
                endSec = startSec + args.lengthBars * beatsPerBar * (60 / tempo);
            }
        } else {
            endSec = startSec + args.lengthBeats * (60 / tempo);
        }

        if (!Number.isFinite(endSec) || endSec <= startSec + 1e-6) {
            pt.setValue(beforePos, true);
            return fail("createPart range end must be after start");
        }

        const beforePartsRes = this.notes({ track: args.track, maxNotes: 0 });
        if (isFail(beforePartsRes)) { pt.setValue(beforePos, true); return beforePartsRes; }
        const beforeCount = beforePartsRes.parts.length;
        const beforeSigs = beforePartsRes.parts.map(p => String(p.name) + "@" + String(p.start) + ":" + String(p.end));

        const findNewParts = (partsList) => {
            const pool = beforeSigs.slice();
            const added = [];
            for (let i = 0; i < partsList.length; i++) {
                const p = partsList[i];
                const sig = String(p.name) + "@" + String(p.start) + ":" + String(p.end);
                const idx = pool.indexOf(sig);
                if (idx >= 0) pool.splice(idx, 1);
                else added.push(p);
            }
            return added;
        };

        const rLoop = this.setLoop({ start: startSec, end: endSec });
        const resizeSteps = [];
        let cmdRes = null;
        if (!isFail(rLoop)) {
            pt.setValue(startSec, true);
            cmdRes = this.withTrack(args.track, () => {
                this.command({ category: "Edit", name: "Deselect All" });
                if (Host.GUI.Commands.findCommand("Edit", "Create Ranges on Tracks")) {
                    this.command({ category: "Edit", name: "Create Ranges on Tracks" });
                }
                const ins = this.run("Instrument Parts", "Insert Instrument Part");
                if (isFail(ins)) return ins;

                let curRes = this.notes({ track: args.track, maxNotes: 0 });
                let addedParts = isFail(curRes) ? [] : findNewParts(curRes.parts);
                if (!addedParts.length) return ins;

                const maxEndOf = (arr) => {
                    let m = -1;
                    for (let i = 0; i < arr.length; i++) {
                        if (typeof arr[i].end === "number" && arr[i].end > m) m = arr[i].end;
                    }
                    return m;
                };

                let curEnd = maxEndOf(addedParts);
                let dupCount = 0;
                while (curEnd >= 0 && curEnd < endSec - 0.02 && dupCount < 64) {
                    if (!Host.GUI.Commands.findCommand("Edit", "Duplicate")) break;
                    const d = this.command({ category: "Edit", name: "Duplicate" });
                    if (isFail(d) || !d.executed) break;
                    dupCount++;
                    resizeSteps.push("duplicate");
                    curRes = this.notes({ track: args.track, maxNotes: 0 });
                    if (isFail(curRes)) break;
                    addedParts = findNewParts(curRes.parts);
                    const nextEnd = maxEndOf(addedParts);
                    if (!(nextEnd > curEnd + 0.005)) break;
                    curEnd = nextEnd;
                }

                if (addedParts.length > 1 && Host.GUI.Commands.findCommand("Event", "Merge Events")) {
                    if (beforeCount === 0) {
                        this.command({ category: "Edit", name: "Select All on Tracks" });
                    } else {
                        this.setLoop({ start: Math.max(0, startSec - 0.001), end: curEnd + 0.005 });
                        this.command({ category: "Edit", name: "Deselect All" });
                        let rangeSelected = false;
                        if (Host.GUI.Commands.findCommand("Edit", "Select in Loop")) {
                            const sl = this.command({ category: "Edit", name: "Select in Loop" });
                            if (!isFail(sl) && sl.executed) rangeSelected = true;
                        }
                        if (!rangeSelected && Host.GUI.Commands.findCommand("Edit", "Create Ranges on Tracks") && Host.GUI.Commands.findCommand("Edit", "Select Events in Range")) {
                            this.command({ category: "Edit", name: "Create Ranges on Tracks" });
                            this.command({ category: "Edit", name: "Select Events in Range" });
                        }
                    }
                    const mg = this.command({ category: "Event", name: "Merge Events" });
                    if (!isFail(mg) && mg.executed) {
                        resizeSteps.push("merge");
                        curRes = this.notes({ track: args.track, maxNotes: 0 });
                        if (!isFail(curRes)) {
                            addedParts = findNewParts(curRes.parts);
                            curEnd = maxEndOf(addedParts);
                        }
                    }
                }

                if (curEnd > endSec + 0.02 && Host.GUI.Commands.findCommand("Event", "Trim End to Cursor")) {
                    pt.setValue(endSec, true);
                    const tr = this.command({ category: "Event", name: "Trim End to Cursor" });
                    if (!isFail(tr) && tr.executed) resizeSteps.push("trimEnd");
                }

                if (!args.keepSelected) this.command({ category: "Edit", name: "Deselect All" });
                return ins;
            });
        } else {
            cmdRes = rLoop;
        }

        pt.setValue(beforePos, true);
        restoreLoop(tp, beforeLoop);
        const curState = this.transportState();
        if (!isFail(curState) && !!curState.loop !== beforeLoopEnabled) {
            this.command({ category: "Transport", name: "Toggle Loop" });
        }

        if (isFail(cmdRes)) return cmdRes;

        const afterPartsRes = this.notes({ track: args.track, maxNotes: 0 });
        if (isFail(afterPartsRes)) return afterPartsRes;
        const afterCount = afterPartsRes.parts.length;
        if (afterCount <= beforeCount) {
            return fail("Instrument Parts/Insert Instrument Part did not create a new part on " + args.track);
        }

        const addedFinal = findNewParts(afterPartsRes.parts);
        let createdPart = addedFinal.length ? addedFinal[0] : null;
        if (!createdPart) {
            createdPart = afterPartsRes.parts.reduce((best, p) => {
                if (!best) return p;
                const d = typeof p.start === "number" ? Math.abs(p.start - startSec) : Infinity;
                const bd = typeof best.start === "number" ? Math.abs(best.start - startSec) : Infinity;
                return d < bd ? p : best;
            }, null);
        }

        const requestedEnd = Math.round(endSec * 1000) / 1000;
        const actualEnd = createdPart && typeof createdPart.end === "number" ? createdPart.end : null;
        const endDeltaSec = actualEnd !== null ? Math.round((actualEnd - endSec) * 1000) / 1000 : null;
        if (endDeltaSec === null || Math.abs(endDeltaSec) > 0.05) {
            return fail(
                "createPart length mismatch on " + args.track +
                ": requested end " + requestedEnd + "s, got " + actualEnd + "s (delta " + endDeltaSec + "s)"
            );
        }

        const requestedStart = Math.round(startSec * 1000) / 1000;
        return {
            track: args.track,
            created: true,
            part: createdPart,
            requested: { start: requestedStart, end: requestedEnd },
            actual: { start: createdPart.start, end: actualEnd },
            verifiedLength: true,
            endDeltaSec: endDeltaSec,
            resizeSteps: resizeSteps,
            partCountBefore: beforeCount,
            partCountAfter: afterCount,
        };
    }

    // Note edits through the "MCP Edit" task (device/EditTasks): the request goes
    // to edit-request.json, the track's parts are selected, the task's command
    // runs and writes edit-result.json. The selection is restored.
    editNotes(args) {
        const hasOps = Array.isArray(args.ops) && args.ops.length > 0;
        const wantsCreate = !!args.createPart;
        if (!hasOps && !wantsCreate) return fail("ops or createPart is required");
        if (hasOps && !Host.GUI.Commands.findCommand("Musical Functions", "MCP Edit")) {
            return fail("the MCP Edit task is not installed: reinstall the device, then restart Studio One");
        }

        let createdPart = null;
        let createdPartVerification = null;
        if (wantsCreate) {
            const created = this.createPart(Object.assign({}, args.createPart, {
                track: args.track,
                keepSelected: hasOps,
            }));
            if (isFail(created)) return created;
            createdPart = created.part;
            createdPartVerification = {
                requested: created.requested,
                actual: created.actual,
                endDeltaSec: created.endDeltaSec,
                verifiedLength: created.verifiedLength,
                resizeSteps: created.resizeSteps,
            };
        }

        const max = args.maxNotes === undefined ? 100 : args.maxNotes;
        if (!hasOps) {
            const afterOnly = this.notes({ track: args.track, maxNotes: max });
            const outOnly = {
                track: args.track,
                createdPart: createdPart,
                createdPartVerification: createdPartVerification,
                applied: [],
                errors: [],
                notesBefore: 0,
                regions: [],
            };
            if (isFail(afterOnly)) outOnly.parts = null;
            else {
                outOnly.notesAfter = afterOnly.parts.reduce((a, p) => a + p.noteCount, 0);
                outOnly.parts = afterOnly.parts;
                outOnly.truncated = afterOnly.truncated;
            }
            return outOnly;
        }

        // Requests are in song beats; the task places notes by part-relative
        // time on Studio Pro 8. It gets each part's start, note count and first
        // notes, to match its parts and find their offsets.
        const before = this.notes({ track: args.track, maxNotes: 100000 });
        if (isFail(before)) return before;
        const res = this.runEdit(
            args.track,
            args.ops,
            editParts(before.parts),
            wantsCreate ? { keepPartSelection: true } : null,
        );
        if (isFail(res)) return res;
        const after = this.notes({ track: args.track, maxNotes: max });
        const out = { track: args.track, applied: res.applied, errors: res.errors, notesBefore: res.notesBefore, regions: res.regions };
        if (createdPart) {
            out.createdPart = createdPart;
            out.createdPartVerification = createdPartVerification;
        }
        if (isFail(after)) out.parts = null;
        else {
            out.notesAfter = after.parts.reduce((a, p) => a + p.noteCount, 0);
            out.parts = after.parts;
            out.truncated = after.truncated;
        }
        return out;
    }

    // One run of the MCP Edit task on a track's parts (selection restored).
    runEdit(track, ops, parts, opts) {
        const keepPartSelection = !!(opts && opts.keepPartSelection);
        const id = newSession();
        this.mailbox.write("edit-result.json", { id: null });
        this.mailbox.write("edit-request.json", parts ? { id: id, ops: ops, parts: parts } : { id: id, ops: ops });
        const r = this.withTrack(track, () => {
            if (!keepPartSelection) {
                const sel = this.command({ category: "Edit", name: "Select All on Tracks" });
                if (isFail(sel)) return sel;
            }
            const done = this.run("Musical Functions", "MCP Edit");
            this.command({ category: "Edit", name: "Deselect All" });
            return done;
        });
        if (isFail(r)) return r;
        const res = this.mailbox.read("edit-result.json");
        if (!res || res.id !== id) return fail("the edit task did not report back (is the track's part empty of notes and not selectable?)");
        if (res.error) return fail(res.error);
        return res;
    }

    selectTrack(args) {
        const list = trackList();
        if (!list) return fail("no song open");
        if (!has(list, "selectTrack", "function")) return fail("track selection not available");
        let matches = uniqueTracks(list).filter(t => String(t.name) === String(args.name));
        // An audio stem and its MIDI render often share a name: mediaType ("Audio" or
        // "Music") picks one of them.
        if (matches.length > 1 && args.mediaType) matches = matches.filter(t => has(t, "mediaType", "string") && t.mediaType === args.mediaType);
        if (matches.length !== 1) return fail(matches.length ? "track name is ambiguous: " + args.name + " (pass kind: audio or instrument)" : "no track named " + args.name);
        if (args.exclusive !== false && has(list, "unselectAll", "function")) list.unselectAll();
        list.selectTrack(matches[0], true, false);
        return { selected: selectedTracks(list).map(t => String(t.name)) };
    }

    // Transport buttons map onto Studio One commands (see listCommands "Transport").
    transport(args) {
        const actions = {
            play: "Start", stop: "Stop", record: "Record", togglePlay: "Toggle Start",
            returnToZero: "Return to Zero", rewind: "Rewind Bar", forward: "Forward Bar",
            loopStart: "Goto Loop Start", loopEnd: "Goto Loop End", toggleLoop: "Toggle Loop",
            toggleClick: "Click", togglePrecount: "Precount", togglePreroll: "Preroll",
            locateSelection: "Locate Selection",
        };
        const name = actions[args.action];
        if (!name) return fail("action must be one of " + Object.keys(actions).join(", "));
        const r = this.command({ category: "Transport", name: name });
        if (isFail(r)) return r;
        const state = this.transportState();
        return { action: args.action, executed: r.executed, transport: isFail(state) ? null : state };
    }

    // Tempo (bpm) and position (seconds) are transport-panel parameters; loop,
    // precount and preroll are toggled through their commands when they differ.
    setTransport(args) {
        const tp = this.transportPanel();
        if (!tp) return fail("no song open");
        if (args.tempo !== undefined) {
            const p = tp.findParameter("tempo");
            if (!p || !has(p, "setValue", "function")) return fail("tempo parameter not available");
            if (typeof args.tempo !== "number" || args.tempo < p.min || args.tempo > p.max) return fail("tempo must be a number from " + p.min + " to " + p.max);
            p.setValue(args.tempo, true);
        }
        if (args.positionSeconds !== undefined) {
            const p = tp.findParameter("primaryTime");
            if (!p || !has(p, "setValue", "function")) return fail("position parameter not available");
            if (typeof args.positionSeconds !== "number" || args.positionSeconds < 0) return fail("positionSeconds must be a number >= 0");
            p.setValue(args.positionSeconds, true);
        }
        if (args.positionBars !== undefined) {
            const r = setTime(tp.findParameter("primaryTime"), args.positionBars);
            if (isFail(r)) return r;
        }
        const toggles = { loop: "Toggle Loop", precount: "Precount", preroll: "Preroll" };
        for (const key in toggles) {
            if (args[key] === undefined) continue;
            const state = this.transportState();
            if (isFail(state)) return state;
            if (!!args[key] !== state[key]) {
                const r = this.command({ category: "Transport", name: toggles[key] });
                if (isFail(r)) return r;
            }
        }
        return this.transportState();
    }

    // ---- markers --------------------------------------------------------------
    //
    // The marker track is not reachable from scripts, but its commands are:
    // "Recall Marker N" is enabled for each existing marker and moves the playhead
    // there. So positions are read by recalling each marker in turn and putting
    // the playhead back. Names are not exposed (the MCP server adds them from the
    // saved .song). Only markers 1-20 have recall commands.

    markerPositions() {
        const tp = this.transportPanel();
        if (!tp) return fail("no song open");
        const pt = tp.findParameter("primaryTime");
        if (!pt || !has(pt, "setValue", "function")) return fail("position parameter not available");
        const state = this.transportState();
        if (state.playing) return fail("stop playback first: reading markers moves the playhead");
        const C = Host.GUI.Commands;
        const home = pt.value;
        const out = [];
        for (let n = 1; n <= 20; n++) {
            const name = "Recall Marker " + n;
            if (!C.findCommand("Marker", name)) break;
            if (!C.interpretCommand("Marker", name, true)) continue;
            C.interpretCommand("Marker", name);
            out.push({ number: n, seconds: pt.value, display: String(pt.string) });
        }
        pt.setValue(home, true);
        return out;
    }

    markers() {
        const list = this.markerPositions();
        return isFail(list) ? list : { markers: list };
    }

    addMarker(args) {
        const tp = this.transportPanel();
        if (!tp) return fail("no song open");
        const pt = tp.findParameter("primaryTime");
        const home = pt.value;
        const at = args.seconds === undefined ? home : args.seconds;
        if (typeof at !== "number" || at < 0) return fail("seconds must be a number >= 0");
        pt.setValue(at, true);
        const r = this.command({ category: "Marker", name: "Insert" });
        pt.setValue(home, true);
        if (isFail(r)) return r;
        const list = this.markerPositions();
        return isFail(list) ? list : { added: r.executed, seconds: at, markers: list };
    }

    deleteMarker(args) {
        const list = this.markerPositions();
        if (isFail(list)) return list;
        const target = args.number !== undefined
            ? list.find(m => m.number === args.number)
            : list.find(m => typeof args.seconds === "number" && Math.abs(m.seconds - args.seconds) < 0.001);
        if (!target) return fail("no marker " + (args.number !== undefined ? "number " + args.number : "at " + args.seconds + "s"));
        const pt = this.transportPanel().findParameter("primaryTime");
        const home = pt.value;
        this.command({ category: "Marker", name: "Recall Marker " + target.number });
        const r = this.command({ category: "Marker", name: "Delete" });
        pt.setValue(home, true);
        if (isFail(r)) return r;
        const after = this.markerPositions();
        return isFail(after) ? after : { deleted: target, markers: after };
    }

    // ---- event selection ------------------------------------------------------
    //
    // Studio One's event commands (Event/Mute Events, Edit/Split at Cursor,
    // Track/Activate Next Layer...) act on the selection. This selects every
    // event on the named tracks (or on all tracks) so live_command can follow.

    selectEvents(args) {
        const list = trackList();
        if (!list) return fail("no song open");
        const C = Host.GUI.Commands;
        this.command({ category: "Edit", name: "Deselect All" });
        if (args.none) return { selectedTracks: selectedTracks(list).map(t => String(t.name)), events: "none" };
        if (args.all) {
            const r = this.command({ category: "Edit", name: "Select All" });
            if (isFail(r)) return r;
        } else {
            const names = Array.isArray(args.tracks) ? args.tracks : [args.track];
            if (!names.length || names.some(n => typeof n !== "string")) return fail("track (or tracks, or all) is required");
            for (let i = 0; i < names.length; i++) {
                const r = this.selectTrack({ name: names[i], exclusive: i === 0 });
                if (isFail(r)) return r;
            }
            const r = this.command({ category: "Edit", name: "Select All on Tracks" });
            if (isFail(r)) return r;
        }
        return {
            selectedTracks: selectedTracks(list).map(t => String(t.name)),
            eventCommandsEnabled: !!C.interpretCommand("Event", "Mute Events", true),
        };
    }

    // ---- more editing tools ---------------------------------------------------

    run(category, name) {
        const r = this.command({ category: category, name: name });
        if (isFail(r)) return r;
        if (!r.executed) return fail(category + "/" + name + " is not available right now");
        return r;
    }

    repeat(category, name, steps) {
        const n = steps === undefined ? 1 : steps;
        if (typeof n !== "number" || n < 1 || n > 50) return fail("steps must be 1 to 50");
        let done = 0;
        for (let i = 0; i < n; i++) {
            const r = this.command({ category: category, name: name });
            if (isFail(r)) return r;
            if (!r.executed) break;
            done++;
        }
        return { done: done };
    }

    // start/end: seconds (number) or a bar position string like "9.1.1.0".
    setLoop(args) {
        const tp = this.transportPanel();
        if (!tp) return fail("no song open");
        // End, start, end: a new start past the current end (or a new end before
        // the current start) would otherwise be refused or clamped.
        for (const pos of [args.start, args.end]) {
            if (pos !== undefined && !(Number.isFinite(pos) && pos >= 0) &&
                !(typeof pos === "string" && /^\d+(\.\d+){0,3}$/.test(pos))) return fail("time must be >= 0 seconds or bars");
        }
        if (args.end !== undefined && args.start !== undefined) { const r = setTime(tp.findParameter("loopEnd"), args.end); if (isFail(r)) return r; }
        if (args.start !== undefined) { const r = setTime(tp.findParameter("loopStart"), args.start); if (isFail(r)) return r; }
        if (args.end !== undefined) { const r = setTime(tp.findParameter("loopEnd"), args.end); if (isFail(r)) return r; }
        if (args.enable !== undefined) {
            const state = this.transportState();
            if (!!args.enable !== state.loop) { const r = this.run("Transport", "Toggle Loop"); if (isFail(r)) return r; }
        }
        return this.transportState();
    }

    // Run fn with only the named track selected, then put the selection back.
    withTrack(name, fn) {
        const list = trackList();
        if (!list) return fail("no song open");
        const before = selectedTracks(list);
        const sel = this.selectTrack({ name: name });
        if (isFail(sel)) return sel;
        const result = fn(list);
        if (has(list, "unselectAll", "function")) list.unselectAll();
        for (const t of before) list.selectTrack(t, true, false);
        return result;
    }

    trackInfo(name) {
        const found = this.tracks({ name: name, maxEvents: 20 });
        if (isFail(found)) return found;
        return found.find(t => t.name === name) || null;
    }

    // Takes (layers). Scripts see only how many there are, not which is active, so
    // goto walks: "previous" count-1 times reaches take 1 (takes do not wrap), then
    // "next" take-1 times. add (new empty take, made active) and duplicate (copy of
    // the active take) are one undo step each, no dialog (5.5.2).
    takes(args) {
        const actions = { list: null, next: "Activate Next Layer", previous: "Activate Previous Layer", unpack: "Unpack Layers to Tracks", goto: null, add: "Add Layer", duplicate: "Duplicate Layer", retrospective: "Recall Retrospective Recording" };
        const action = args.action || "list";
        if (!(action in actions)) return fail("action must be one of " + Object.keys(actions).join(", "));
        if (action === "goto") {
            const info = this.trackInfo(args.track);
            if (!info) return fail("no track named " + args.track);
            const count = info.takes || 1;
            if (typeof args.take !== "number" || args.take < 1 || args.take > count) return fail("take must be 1 to " + count);
            const r = this.withTrack(args.track, () => {
                for (let i = 1; i < count; i++) this.command({ category: "Track", name: actions.previous });
                for (let i = 1; i < args.take; i++) this.command({ category: "Track", name: actions.next });
                return { ok: true };
            });
            if (isFail(r)) return r;
        } else if (action !== "list") {
            const r = this.withTrack(args.track, () => this.run("Track", actions[action]));
            if (isFail(r)) return r;
        } else if (!this.trackInfo(args.track)) {
            return fail("no track named " + args.track);
        }
        const t = this.trackInfo(args.track);
        const out = { track: args.track, action: action, takes: t ? t.takes : null, activeEvents: t ? t.events.map(e => e.name) : [] };
        if (action === "goto") out.active = args.take;
        return out;
    }

    trackState(args) {
        const actions = { arm: "Arm", monitor: "Monitor", mute: "Mute", solo: "Solo", hide: "Hide", duplicate: "Duplicate", showAll: null };
        if (!(args.action in actions)) return fail("action must be one of " + Object.keys(actions).join(", "));
        if (args.action === "showAll") return this.run("Edit", "Show All Tracks");
        // Track/Duplicate copies the track without its events on Studio Pro 8;
        // "Duplicate (complete)" brings the events along.
        let command = actions[args.action];
        if (args.action === "duplicate" && Host.GUI.Commands.findCommand("Track", "Duplicate (complete)")) command = "Duplicate (complete)";
        const r = this.withTrack(args.track, () => this.run("Track", command));
        if (isFail(r)) return r;
        const ch = this.component && has(this.component, "channels", "function") ? this.component.channels() : null;
        const t = this.trackInfo(args.track);
        const channel = Array.isArray(ch) && t ? ch.find(c => c.label === t.channel) || null : null;
        return { track: args.track, action: args.action, command: "Track/" + command, channel: channel };
    }

    // Selection-based clip edits on one track; the playhead is restored.
    editEvents(args) {
        const actions = {
            mute: ["Event", "Mute Events"], unmute: ["Event", "Unmute Events"], toggleMute: ["Event", "Toggle Mute"],
            quantize: ["Event", "Quantize"], transposeUp: ["Event", "Transpose Events Up"], transposeDown: ["Event", "Transpose Events Down"],
            split: ["Edit", "Split at Cursor"], trimStart: ["Event", "Trim Start to Cursor"], trimEnd: ["Event", "Trim End to Cursor"],
            merge: ["Event", "Merge Events"], delete: ["Edit", "Delete"],
        };
        const cmd = actions[args.action];
        if (!cmd) return fail("action must be one of " + Object.keys(actions).join(", "));
        const atCursor = ["split", "trimStart", "trimEnd"].indexOf(args.action) >= 0;
        if (atCursor && args.at === undefined) return fail(args.action + " needs at (seconds or bars)");
        const tp = this.transportPanel();
        if (!tp) return fail("no song open");
        const pt = tp.findParameter("primaryTime");
        const home = pt.value;
        // Selecting events moves the loop when Studio Pro's "Loop follows selection"
        // is on; put it back afterwards (seen on Studio Pro 8.1.2).
        const loop = saveLoop(tp);
        if (atCursor) { const r = setTime(pt, args.at); if (isFail(r)) return r; }
        const at = pt.value;
        const r = this.withTrack(args.track, (list) => {
            // With no event selected, Studio Pro applies Split at Cursor, the trims
            // and Delete to EVERY track (seen on 8.1.2). So act only when the track
            // has events, and for the cursor edits one that spans the cursor.
            const t = selectedTracks(list)[0];
            const events = t ? trackEvents(t) : [];
            if (!events.length) return fail("no events on " + args.track + ": nothing to " + args.action);
            if (atCursor && !events.some(e => e.start !== null && e.end !== null && e.start < at - 0.0005 && e.end > at + 0.0005))
                return fail("no event on " + args.track + " spans " + args.at + " (" + Math.round(at * 1000) / 1000 + " s): nothing to " + args.action);
            const sel = this.command({ category: "Edit", name: "Select All on Tracks" });
            if (isFail(sel)) return sel;
            const done = this.run(cmd[0], cmd[1]);
            this.command({ category: "Edit", name: "Deselect All" });
            return done;
        });
        pt.setValue(home, true);
        restoreLoop(tp, loop);
        if (isFail(r)) return r;
        const t = this.trackInfo(args.track);
        return { track: args.track, action: args.action, events: t ? t.events : [] };
    }

    addTrack(args) {
        const types = {
            audioMono: "Add Audio Track (mono)", audioStereo: "Add Audio Track (stereo)",
            instrument: "Add Instrument Track", folder: "Add Folder Track", automation: "Add Automation Track",
        };
        const name = types[args.type || "audioMono"];
        if (!name) return fail("type must be one of " + Object.keys(types).join(", "));
        const list = trackList();
        if (!list) return fail("no song open");
        const before = uniqueTracks(list);
        const r = this.run("Track", name);
        if (isFail(r)) return r;
        const added = uniqueTracks(list).filter(t => before.indexOf(t) < 0).map(t => String(t.name));
        return { added: added, trackCount: uniqueTracks(list).length };
    }

    // A channel's panner, through the document object model (track.channel.Panner).
    // "type" is the panner kind ("Simple" for a plain stereo pan; a surround/object
    // song gives a surround/object panner with more parameters). get reports the
    // type and every known parameter present; set writes one by name (default
    // "pan"). Parameter names depend on the panner type, so get first.
    panner(args) {
        const list = trackList();
        if (!list) return fail("track list not available");
        const want = args.channel || args.track;
        if (!want) return fail("channel is required");
        let track = null;
        for (const t of uniqueTracks(list)) { if (has(t, "name", "string") && t.name === want) { track = t; break; } }
        if (!track) return fail("no track named " + want);
        const ch = has(track, "channel", "object") ? track.channel : null;
        const P = ch && has(ch, "Panner", "object") ? ch.Panner : null;
        if (!P || !has(P, "findParameter", "function")) return fail("no panner on " + want);
        const type = has(P, "type", "string") ? P.type : null;
        const read = (name) => {
            try {
                const p = P.findParameter(name);
                if (!p) return null;
                return {
                    value: p.value,
                    text: typeof p.string === "string" ? p.string : null,
                    min: p.min, max: p.max,
                    normalized: has(p, "getNormalized", "function") ? p.getNormalized() : null,
                };
            } catch (_) { return null; }
        };
        if (args.set) {
            const name = args.param || "pan";
            let p;
            try { p = P.findParameter(name); } catch (_) { p = null; }
            if (!p) return fail("no panner parameter \"" + name + "\" (panner type " + type + "; call get to list them)");
            try {
                if (args.text !== undefined) {
                    if (!has(p, "fromString", "function")) return fail("parameter " + name + " does not take text");
                    p.fromString(String(args.text), true);
                } else if (args.normalized !== undefined) {
                    if (typeof args.normalized !== "number" || args.normalized < 0 || args.normalized > 1) return fail("normalized must be 0..1");
                    if (!has(p, "setNormalized", "function")) return fail("parameter " + name + " has no normalised value");
                    p.setNormalized(args.normalized, true);
                } else if (args.value !== undefined) {
                    if (!has(p, "setValue", "function")) return fail("parameter " + name + " cannot be set");
                    p.setValue(args.value, true);
                } else {
                    return fail("give one of text, normalized or value");
                }
            } catch (e) { return fail("could not set " + name + ": " + (e && e.message || e)); }
            return { channel: track.name, type: type, param: name, after: read(name) };
        }
        const CANDIDATES = ["pan", "x", "y", "z", "angle", "elevation", "size", "divergence", "rotation", "spread", "center", "centerBalance", "lfe", "width", "front", "rear", "depth", "focus"];
        const params = {};
        for (const n of CANDIDATES) { const r = read(n); if (r) params[n] = r; }
        return { channel: track.name, type: type, params: params };
    }


}

// ---- helpers for the document object model --------------------------------------

function fail(message) { return { bridgeError: String(message) }; }
function isFail(value) { return !!value && typeof value === "object" && typeof value.bridgeError === "string"; }

function has(obj, key, type) {
    try { return obj !== null && obj !== undefined && typeof obj[key] === type; } catch (_) { return false; }
}

function appObject(name) {
    try { return Host.Objects.getObjectByUrl("://studioapp/" + name) || null; } catch (_) { return null; }
}

function docObject(path) {
    try { return Host.Objects.getObjectByUrl("://hostapp/DocumentManager/ActiveDocument/" + path) || null; } catch (_) { return null; }
}

function trackList() {
    const tl = docObject("TrackList");
    const list = tl && has(tl, "mainTrackList", "object") ? tl.mainTrackList : null;
    return list && has(list, "getTrack", "function") && has(list, "numTracks", "number") ? list : null;
}

// A track with takes shows up once per visible lane; they are the same object.
function uniqueTracks(list) {
    const out = [];
    for (let i = 0; i < list.numTracks; i++) {
        const t = list.getTrack(i);
        if (t && out.indexOf(t) < 0) out.push(t);
    }
    return out;
}

function selectedTracks(list) {
    const out = [];
    if (!has(list, "getSelectedTrack", "function") || !has(list, "numSelectedTracks", "number")) return out;
    for (let i = 0; i < list.numSelectedTracks; i++) {
        const t = list.getSelectedTrack(i);
        if (t && out.indexOf(t) < 0) out.push(t);
    }
    return out;
}

// A time parameter set from seconds (number) or a bar position string ("9.1.1.0").
function setTime(param, value) {
    if (!param || !has(param, "setValue", "function")) return fail("time parameter not available");
    if (typeof value === "number") {
        if (value < 0) return fail("time must be >= 0 seconds");
        param.setValue(value, true);
        return null;
    }
    if (typeof value === "string" && /^\d+(\.\d+){0,3}$/.test(value) && has(param, "fromString", "function")) {
        param.fromString(value);
        return null;
    }
    return fail("time must be seconds (number) or bars like \"9.1.1.0\"");
}

// The loop range, to put back after something that selects events.
function saveLoop(tp) {
    const s = tp && has(tp, "findParameter", "function") ? tp.findParameter("loopStart") : null;
    const e = tp && has(tp, "findParameter", "function") ? tp.findParameter("loopEnd") : null;
    return s && e && has(s, "setValue", "function") && has(e, "setValue", "function") ? { s: s, e: e, start: s.value, end: e.value } : null;
}

function restoreLoop(tp, loop) {
    if (!loop || (loop.s.value === loop.start && loop.e.value === loop.end)) return;
    // End, start, end: whichever order the new range needs, it ends up right.
    loop.e.setValue(loop.end, true);
    loop.s.setValue(loop.start, true);
    loop.e.setValue(loop.end, true);
}

// What the edit task needs to find each part's offset (McpEdit.js mcpRegions):
// start beat, note count, first note's beat, and the first notes as
// [beat - first beat, pitch] to tell the parts apart.
function editParts(parts) {
    return parts.map(p => {
        const rows = p.notes.filter(n => typeof n.beat === "number").map(n => [n.beat, n.pitch]);
        rows.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        return {
            startBeat: p.startBeat, count: rows.length, minBeat: rows.length ? rows[0][0] : null,
            shape: rows.slice(0, 8).map(r => [Math.round((r[0] - rows[0][0]) * 1000) / 1000, r[1]]),
        };
    });
}

function seconds(time) {
    return time && has(time, "seconds", "number") ? Math.round(time.seconds * 1000) / 1000 : null;
}

function trackEvents(track) {
    const out = [];
    if (!has(track, "createIterator", "function")) return out;
    const it = track.createIterator();
    let ev;
    while (it && (ev = it.next())) {
        const start = seconds(ev.startTime), end = seconds(ev.endTime);
        out.push({
            name: has(ev, "name", "string") ? ev.name : "",
            start: start, end: end,
            length: start !== null && end !== null ? Math.round((end - start) * 1000) / 1000 : null,
            muted: !!ev.isMuted,
        });
    }
    return out;
}

function evalAutoCurve(points, t) {
    if (!Array.isArray(points) || !points.length) return 0;
    if (t <= points[0].t) return points[0].v;
    for (let i = 1; i < points.length; i++) {
        if (t <= points[i].t) {
            const a = points[i - 1];
            const b = points[i];
            if (b.t === a.t || t === b.t) return b.v;
            const kind = a.curve || "linear";
            if (kind === "hold") return a.v;
            const u = (t - a.t) / (b.t - a.t);
            let shaped = u;
            if (kind === "ease") shaped = u * u * (3 - 2 * u);
            else if (kind === "exp") shaped = u * u;
            else if (kind === "log") shaped = 1 - (1 - u) * (1 - u);
            return a.v + shaped * (b.v - a.v);
        }
    }
    return points[points.length - 1].v;
}

function addBarsToTimeStr(barStr, bars) {
    const parts = String(barStr).split(".");
    const barNum = Number(parts[0]);
    if (!Number.isFinite(barNum)) return String(barStr);
    parts[0] = String(barNum + bars);
    return parts.join(".");
}

function barStringToSeconds(barStr, tempo, beatsPerBar) {
    const parts = String(barStr).split(".");
    if (parts.length < 1 || parts.length > 4) return null;
    const bar = Number(parts[0]);
    const beat = parts.length >= 2 ? Number(parts[1]) : 1;
    const sixteenth = parts.length >= 3 ? Number(parts[2]) : 1;
    const tick = parts.length >= 4 ? Number(parts[3]) : 0;
    if (!Number.isFinite(bar) || bar < 1 || !Number.isFinite(beat) || beat < 1 ||
        !Number.isFinite(sixteenth) || sixteenth < 1 || !Number.isFinite(tick) || tick < 0) {
        return null;
    }
    const bpb = typeof beatsPerBar === "number" && beatsPerBar > 0 ? beatsPerBar : 4;
    const bpm = typeof tempo === "number" && tempo > 0 ? tempo : 120;
    const totalBeats = (bar - 1) * bpb + (beat - 1) + (sixteenth - 1) * 0.25 + tick / 480;
    return totalBeats * (60 / bpm);
}

function bridgeConfig() {
    const cfg = typeof BridgeConfig === "object" ? BridgeConfig : null;
    if (!cfg || typeof cfg.mailbox !== "string" || cfg.mailbox.indexOf("file:///") !== 0) {
        Host.Console.writeLine("studio-one-mcp: BridgeConfig.js missing or invalid; bridge disabled");
        return null;
    }
    return cfg;
}
