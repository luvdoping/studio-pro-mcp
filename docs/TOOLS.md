# Tool directory

0.6.0-rc.1 · 94 MCP tools · [Quick start](../README.md) · [На русском](../README.ru.md)

Generated from the running server with `npm run catalog`. Use the MCP schema for exact input types. Availability also depends on the device, active document and audio setup.

## Read · default (32)

### `audio_analyze`

`file, reference?, sections?, segment?, plot?, confirm?`

Use matchedSections for LUFS-matched excerpts, optionally pairing each start/end to referenceStart in seconds. Windows system mixes blocked. Measure a WAV: integrated / short-term / momentary loudness and LRA (EBU R128), sample and true peak, crest factor and PLR, energy per band (sub 20-60, low 60-200, low-mid 200-500, mid 500-2k, presence 2k-6k, air 6k-20k Hz) as dB of the total, low end below 120 Hz (mono or not), L/R correlation over time, stereo width per band, loudness per section, and flags worth acting on. With reference (another WAV, e.g. a capture before a change or a commercial track), also the difference per measure; band differences are loudness-independent. For before/after on a short excerpt use loudnessDeltaLu (ungated): integrated LUFS is gated for whole songs and can hide a change. Repeat captures of the same passage differ by about ±0.2 dB true peak and ±3% width (start timing), so smaller moves are noise. Optional PNG output needs full mode and confirmation.

### `audio_capabilities`

List exact WASAPI render IDs and readiness. Use bounce or exported WAV on Windows. Device presence does not verify DAW audio.

### `audio_compare_windows`

`file, reference, from_seconds?, reference_seconds?, seconds?`

Compare equal length excerpts of two local mono/stereo WAVs. Nine bands, side/mid, mono loss, correlation, LUFS and suggested non-boosting A/B trims. No audio or file paths in results.

### `audio_detect_chords`

`file, role?, name?, start?, duration?`

Estimate major/minor triads with timestamps for a WAV.

### `audio_detect_key`

`file, role?, name?, start?, duration?`

Estimate global and section keys, A4 Hz, cents, BPM candidates and Auto-Tune for a file. Role drums is rhythm only.

### `audio_detect_notes`

`file, role?, name?, start?, duration?`

Estimate low notes in mix/bass or dominant pitches in isolated vocal/harmony. Seconds, MIDI pitch.

### `audio_harmonic_audit`

`sources, start?, duration?, midi?, overrideKey?`

Compare aligned stems/mix, estimate key, tuning, Auto-Tune, BPM and outside notes. Use drums for tempo only. Check tempoConsensus alternatives, tuningBoundaryAmbiguous and confidence. Key priority instrumental > harmony+bass > mix > bass > vocal. No DAW edits.

### `audio_mixdown`

`sections?, segment?, file, reference?`

Analyze an exported WAV without transport or plots. Seconds: sections with start/end and optional referenceStart. Use matchedSections for LUFS-matched band RMS and crest, low120, clips and sibilance.

### `audio_mixdown_versions`

`sections?, segment?, action?, from?, to?, dir?`

List saved mixdown versions in Mixdown/versions/history.json or run a loudness-matched A/B comparison between any two archived versions (from -> to) with optional sections.

### `live_channels`

List the mixer channels of the song open in Studio One right now, with live volume, pan, mute, solo, record-arm, input monitoring, automation mode, and routing (input and output names; read-only).

### `live_check_slot`

`channel, slot, expected?`

Verify a zero-based slot by name and read bypass.

### `live_inserts`

`channel?, settings?, fromSlot?`

List all insert racks. For settings use settings=true with one channel selector, including bypassed slots. Reads exposed controls silently via Auto-Fill, changes Control Link focus. Follow nextSlot and truncated pages. Never changes plugin values.

### `live_list_commands`

`filter?, with_state?`

List Studio One commands available to live_command (about 1,000 on Studio One 5), optionally filtered by a substring. with_state adds whether each is enabled right now; many need a selection or an open editor.

### `live_meters`

`duration_ms?`

Sample mixer peak meters by strip index. Near-full-scale warnings above -0.1 dB do not prove clipping. Missing readings are null.

### `live_mix_audit`

`include_names?`

Inspect the open mixer for active parallel routes, cycles, duplicate labels, long insert chains, solos, armed tracks and writing automation. No edits. Index-only by default.

### `live_notes`

`track, max_notes?`

Notes in an instrument track's parts in the running Studio One, unsaved edits included: pitch (MIDI number and name, middle C = C3 as Studio One shows it by default), velocity 0-127, start/end/length in seconds, and start in quarter-note beats. Read-only.

### `live_plugin_params`

`channel, slot, filter?, params?`

Parameters of one plug-in on a channel in the running Studio One (slot from live_inserts): name, value, display text (e.g. "2.0:1", "-12.0 dB"), range and normalised value. Discovery for PreSonus plug-ins: Studio One cannot list a plug-in's parameters, so names come from its presets and Studio One's remote-control map. For third-party controls use live_plugin_preset or live_plugin_knob.

### `live_plugins`

`filter?, kind?`

The plug-ins installed in the running Studio One, by name (PreSonus, VST and AU), optionally filtered: audio effects (default; the names live_add_plugin and live_add_send take) or instruments (kind "instrument"; the names live_add_instrument_track takes).

### `live_routing`

Read visible channels, outputs, sends, duplicate names, unresolved links and cycles.

### `live_search_effects`

`vendor?, format?, filter?, limit?`

Windows scan cache intersected with currently available effects.

### `live_sends`

`channel?`

Sends on each mixer channel of the running Studio One (or one channel): destination, level (0..1, Studio One normalised) and mute.

### `live_session_check`

Check transport, bridge capabilities, armed tracks, automation, Inspector slots and resident heartbeat without audio or project names. Indexes only. No edits.

### `live_song`

The song open in Studio One right now: title, transport (playing, recording, loop, position, tempo, loop range, precount, preroll), track count and selected tracks. Unlike song_read this includes unsaved changes.

### `live_status`

Is a running Studio One reachable through the MCP Bridge device? Explains how to fix it if not.

### `live_tracks`

`name?, events?, max_events?`

Tracks of the song open in Studio One right now, with media type, colour, mixer channel, number of takes, selection, and (by default) their events: name, start/end/length in seconds, muted.

### `song_diff`

`song, against?`

What changed between two saves of a song: tempo, meter, markers, sections, tracks (added, removed, renamed, active take, events, notes), mixer (level, pan, mute, solo, automation mode, output, plug-ins and their saved settings) and automation envelopes. Compares `song` with `against` (default: the newest autosave in the song's History folder), older to newer by file time, so by default it answers "what have I changed since I saved?" (or, if the save is newer, since the last autosave). Both take a title or a .song path; paths from song_history work.

### `song_history`

`song`

List a song's autosaves and backups in its History folder (newest first). Each path can be passed to song_read to compare versions.

### `song_list`

`query?, limit?`

List Studio One songs on disk (newest first), from ~/Documents/Studio One/Songs or $STUDIO_ONE_SONGS.

### `song_read`

`song, detail?, track?`

Read a Studio One song from its .song file: tempo, time signature, markers, arranger sections, tracks with takes/clips (bar, beat and seconds) and instrument notes, mixer channels with volume/pan/mute/solo, automation mode and plug-in inserts (with each plug-in's saved settings in its own units, for PreSonus plug-ins), automation envelopes that have points, the song notes and channel notes, and media files. Reflects the last save, not unsaved edits. Notes, settings and envelope points are in detail=full.

### `studio_demo`

Run an offline routing example on four synthetic channels. No song or host access.

### `studio_guide`

`show_all?, language?`

Start here. Local features, enabled tools, how to get updates and limitations. Does not read the open song.

### `vocal_analyze`

`file?, track?, doubles?, key?, from?, to?, checks?, maxEvents?`

Read-only vocal diagnostics via numpy/scipy DSP (zero DAW edits): pitch (YIN F0, cents off, out-of-scale notes), dynamics (crest, LRA, jump/drop timestamps for clip gain), resonances (mud 180-400, nasal_box 500-1200, harshness 2-4.5 kHz with Q and persistence), sibilance (5-10 kHz bursts), plosives (<140 Hz air hits), breaths (unvoiced segments before phrases), and optional double/backing alignment (+/-120 ms cross-correlation, auto-enabled when doubles are provided). Pass either file (WAV path) or track (audio track name from saved .song).

## Review · adds one guarded tool (1)

### `live_mixer_review`

`selector?, field?, value?, preview?, confirm?, ticket?`

Two-step single channel edit. Read live_channels first. Send preview=true with selector, field, value. Show the plan, wait for user approval, then send only confirm=true and ticket within 90s in this connection. Linear volume, normalized pan, binary mute and solo.

## Full · adds direct operations (61)

### `audio_analyze_track`

`track, mode?, reference?, keepBounce?, plot?, confirm?`

Bounce a saved, stopped track to disk, then Undo before analysis unless keepBounce. Requires confirm=true. Render remains on disk. Check the project if restoration fails. Use an exported WAV for full mix or bus processing.

### `audio_capture`

`seconds, device?, sample_rate?, from_seconds?, from_bars?, out?, confirm?`

Audible playback to WAV. On Windows this is a diagnostic WASAPI device mix with preroll. Analysis blocked even for loud signals. Use audio_mixdown or audio_analyze_track for ASIO.

### `audio_export_mixdown`

`sections?, segment?, analyze?, comparePrevious?, reference?, timeoutSec?, archiveExisting?, saveVersion?, label?, note?, archiveMode?, compareTo?, confirm?`

Trigger Studio Pro Export Mixdown (Ctrl+E -> Enter) via external Windows UIA helper without blocking the JS bridge, wait for the finished WAV, and optionally run audio_latest_mixdown analysis (defaults to saving numbered versions and comparing to the last archived version. Return mixReview for advice only. Use saveVersion=false to opt out). Requires confirm=true and stopped transport. Format and range follow the last Export Mixdown settings; do not touch mouse/keyboard during export.

### `audio_latest_mixdown`

`sections?, segment?, reference?, comparePrevious?, staleAfterSec?, dir?, saveVersion?, label?, note?, archiveMode?, compareTo?, confirm?`

Find the newest finished, unlocked WAV in the open song's Mixdown folder and analyze it without transport or plots. Reports ageSeconds and stale warning when older than staleAfterSec (default 600s). Set comparePrevious=true to compare against the second-newest export, or saveVersion=true (requires confirm=true) with label/note to archive the WAV into Mixdown/versions/ (copy by default) and compare against previous version or compareTo.

### `inspector_analyze`

`id?, point?, mode?, seconds?, confirm?`

Analyze recent contiguous audio. Capture saves a float WAV and requires confirm=true. Seconds is the maximum window. Spectrum and stereo include bands9, truePeakDbtp and midrange250to2000.

### `inspector_bind`

`channel, slot, point, preview, planId?, confirm?`

Set discrete Point via silent Auto-Fill. Preview then confirm with planId.

### `inspector_compare`

`pre, post, seconds?`

Compare two recent aligned windows. Returns monitorTrimDb, bandDeltas9, midrangeDelta250to2000 and timed spectralChanges when aligned. Check spectralTimebase before interpreting times. Relative attenuation is an estimate, not the plugin GR meter.

### `inspector_list`

Discover live VST3 instances. IDs distinguish duplicate labels.

### `inspector_preflight`

`pre, post, seconds?`

Check one PRE/POST pair before capture. Reports metadata and recent meter activity only. No transport change, audio file or GR estimate.

### `inspector_status`

Connect to the local metering service, launching if needed. No transport changes.

### `live_add_bus`

`tracks, kind?, confirm?`

Create a bus for some tracks (their outputs are routed into it) or a VCA that controls them, in the running Studio One. Returns the new channel and, for a bus, where each track now goes. One live_undo removes it. The track selection is kept.

### `live_add_instrument_track`

`instrument, name?, confirm?`

Add an instrument track in the running Studio One with a new instance of an instrument (by name, from live_plugins with kind "instrument", e.g. "Mai Tai", "Presence"), optionally named. One live_undo removes the track and the instrument.

### `live_add_marker`

`seconds?, at?, name?, confirm?`

Add a marker in the running Studio One at a position (seconds or bars; default: the playhead), optionally named. The playhead is left where it was.

### `live_add_plugin`

`channel, plugin, confirm?`

Add a plug-in by name (from live_plugins) to a channel's inserts in the running Studio One. Returns the channel's inserts afterwards. One live_undo removes it (the add goes through the MCP Track Edit task).

### `live_add_send`

`channel, plugin, confirm?`

Add an effect send to a channel in the running Studio One: Studio One makes a new FX channel with the plug-in (by name, from live_plugins) and a send to it, e.g. a reverb or delay send. Returns the FX channel and the channel's sends (set the level with live_set_send). Sending to an existing bus or FX channel cannot be scripted. Not reliably undone by live_undo, so ask before adding when the user has not clearly asked for it.

### `live_add_track`

`type?, confirm?`

Add a track to the song open in Studio One: audioMono (default), audioStereo, instrument, folder or automation.

### `live_append_chain`

`channel, plugins, preview?, confirm?`

Preview ordered inserts. Set preview=false and confirm=true to add on a unique channel. Stops on mismatch.

### `live_arranger`

`action, section?, sync?, name?, start?, end?, to?, content?, confirm?`

Arranger sections in the running Studio One. sections: list them (numbered in song order). goto: a section by number or name; while playing it jumps at the arranger's sync point, while stopped it moves the playhead to the section's start. next / previous: step while playing. syncMode: when jumps happen (off = immediately, 1bar, 2bars, 4bars, end of section); changing it is an undo step. createFromMarkers: make sections between markers. Editing (each one live_undo): add {start, end, name}, rename {section, name}, resize {section, end}, move {section, start}, remove {section}; these change only the section, not the events under it. With its content, on every track: copy {section, to} inserts a copy at a position (what follows moves later); delete {section} removes it and everything in it, closing the gap; move {section, to, content: true} does both (two undo steps). Positions are seconds or bars like "9.1.1.0". The loop range is kept.

### `live_bounce`

`track, mode?, confirm?`

Bounce all events on one track in the running Studio One: inPlace renders them into a single new event (with plug-ins), toNewTrack renders them onto a new track of the same name and mutes the originals. No dialogs; one live_undo reverts the edit, but the rendered .wav stays in the song's Bounces folder. Returns wav: the path to that rendered file — pass it to audio_analyze. This is the driver-independent way to measure audio on Windows (an offline render, so it works even with an ASIO output), but it is one track's audio with its own inserts, not the full stereo mix. Exporting a mixdown or stems is not offered: those open dialogs (analyze a manual Export Mixdown WAV if you need the whole mix).

### `live_bypass_insert`

`channel, slot, bypassed, expected?, confirm?`

Bypass or un-bypass one plug-in slot on a channel in the running Studio One (slot number from live_inserts), or the whole insert rack with slot "all".

### `live_chain_audit`

`channel, slots, tap, start, seconds?, warmup?, preview, planId?, confirm?`

Audible, temporary one-slot bypass tests. Use an explicit downstream Inspector and an isolated test song. Never bypass safety limiters. Preview first. Repeat identical inputs with preview=false, confirm=true and planId within 120s. Keep monitor level low. Rechecks the baseline and returns matched high-mid and treble changes with times in song seconds.

### `live_changes`

`reset?`

What changed in the song open in Studio One since the previous call: tracks added, removed, renamed or reordered, events added, removed or moved on each track, mixer changes (volume, pan, mute, solo, arm, monitor, automation mode, output, plug-ins), tempo, loop, and markers and arranger sections added, removed, renamed or moved. The first call for a song only takes a look. Changes are net (moved and moved back is no change) and do not say who made them. reset: start over from now.

### `live_command`

`category, name, check_only?, args?, confirm?`

Run any Studio One command by category and name, exactly as listed in Studio One → Keyboard Shortcuts (e.g. Transport/Start, Transport/Stop, Transport/Record, Edit/Undo, File/Save, View/Console). Use live_list_commands to discover names. With check_only, only reports whether the command is currently enabled, without running it.

### `live_delete_marker`

`number?, seconds?, confirm?`

Delete a marker in the running Studio One, by number (from live_markers) or by exact position in seconds.

### `live_edit_events`

`track, action, at?, confirm?`

Edit all events on one track in the running Studio One: mute, unmute, toggleMute, quantize, transposeUp/Down (instrument parts), split / trimStart / trimEnd at a time (seconds or bars), merge, delete. Refuses a track with no events, and split/trim where no event spans `at` (Studio Pro would otherwise apply the edit to every track). The playhead and loop range are put back. Returns the track's events afterwards. Use live_undo to revert.

### `live_edit_notes`

`track, createPart?, groove?, ops?, max_notes?, confirm?`

Edit the notes of an instrument track's parts in the running Studio One, through the MCP Edit task (installed with the device). When writing melodies, chords, or plucks for Serum 2 and other synths, pass groove (e.g. "serum_pluck", "laid_back_chords", "melody_human", "tight_bass", "live_drums") along with dynamic velocity curves (accents 95-118, main phrases 72-92) and quiet ghost notes (velocity 32-55) instead of a flat quantized grid. Pass createPart {start, end | lengthBars | lengthBeats} to insert an empty instrument part from scratch first (with optional ops to populate it immediately in one call). Operations run in order: transpose {semitones}, velocity {set 1-127 | add}, move {beats}, length {set beats | scale}, quantize {grid like 1/16, 1/8T (triplet) or 1/8. (dotted), strength 0-1; note starts only, Studio One's own quantize setting is left alone}, delete (needs a filter), add {notes: [{pitch, beat, length, velocity}]}. Each can take a filter (pitch, pitches, from/to beats). Beats are the ones live_notes reports. Returns what each operation touched, each part's read and write offsets (regions), grooveApplied summary when groove is used, and the notes afterwards (up to max_notes). One live_undo per operation, usually; check with live_notes.

### `live_events`

`track, action?, event?, to?, to_track?, gain_db?, add_gain_db?, fade_in?, fade_out?, times?, confirm?`

One event (audio clip or instrument part) on a track in the running Studio One. list: the track's events, numbered in time order, with start/end in seconds and, for audio, gain (dB) and fade lengths. edit {event, and any of: to (new start), to_track (move it to another track; it keeps its position unless `to` is given), gain_db (set), add_gain_db, fade_in / fade_out (seconds, audio)}: one live_undo reverts the whole edit. duplicate {event, times}: copies right after it, times times. copy {event, to, to_track?}: pastes a copy at a position (uses the clipboard; fails if nothing landed). The loop range and playhead are put back. Positions are seconds or bars like "9.1.1.0".

### `live_gain_plan`

`preview, planId?, confirm?, metric?, targetDb, verifyWindow?, maxStepDb?, items`

Preview gain steps in dB. Supply measuredDb per stage for clips, RMS or stopped playback. Apply identical inputs with planId, preview=false and confirm=true. Reads back gain and meters. Optional verifyWindow plays audible section after confirmed apply and restores cursor.

### `live_macros`

`filter?, with_state?`

List the macros in the running Studio One (Macros panel: built-in and your own) by title, optionally filtered; with_state adds whether each can run right now (most act on the selection).

### `live_markers`

Markers of the song open in Studio One right now: number, position (seconds and bar display) and name. Briefly moves the playhead to read them and puts it back; refuses while playing. Only markers 1-20 are visible.

### `live_mix_snapshot`

`action, name?, preview?, planId?, confirm?`

List, save or diff mix snapshots. Restore requires stopped transport and protocol 2. First use restore with name and preview=true. Show diff, skipped channels, solo and monitor risks. After approval repeat with preview=false, confirm=true and planId within 120s. Check complete and skipped. No automatic rollback. No plug-in, routing, arm or automation restore.

### `live_panner`

`channel, param?, value?, text?, normalized?, confirm?`

Read or set a channel's panner in the running Studio One. With just channel, returns the panner type and every parameter it has: a stereo channel has a "Simple" panner with pan (0..1), while a surround or Dolby Atmos song gives a surround/object panner with more (e.g. angle, elevation, size). To set, give channel and one of value (raw), text (as Studio One shows it, e.g. "L25"), or normalized (0..1), with param (default "pan"). Parameter names depend on the panner type, so read first.

### `live_plugin_automation`

`channel, slot, preview, planId?, param?, page?, knob?, knobSlot?, points, mode?, endMode?, verifyEnvelope?, writeStrategy?, allowEditorFallback?, confirm?`

Two-phase real-time automation writer for insert/VST3 plug-in parameters over time via Control Link GenericMapping (20ms in-bridge runner). Call preview=true first to validate parameter, resolve bar.beat positions, and get planId, then preview=false with confirm=true and planId (plays audio audibly across [from, to] in Latch or Write mode; live_undo reverts).

### `live_plugin_knob`

`channel, slot, preview, planId?, changes?, param?, page?, knob?, knobSlot?, normalized?, raw?, text?, allowEditorFallback?, confirm?`

Two-phase read/write for plug-in parameters (including third-party VST3) via Control Link GenericMapping. Call preview=true first (supports single change or changes[] batch) to resolve exact parameter names/coordinates and obtain planId, then preview=false with confirm=true and planId.

### `live_plugin_knobs_scan`

`channel, slot, filter?, startPage?, maxPages?, refresh?, allowEditorFallback?`

Scan mapped insert controls (including third-party VST3) via Control Link Auto-Fill. Focuses the slot silently first (with openEditor fallback if needed), reads pages of knobs, and caches results for the active song session.

### `live_plugin_preset`

`action, assisted?, bank?, program?, track?, channel?, slot?, plugin?, name?, filter?, offset?, limit?, changes?, preview?, plan?, confirm?`

Instrument or effect via Control Link. Stop playback. Use track (unique selected instrument track) OR channel + zero-based slot. scan switches focus and returns exact plugin and titles. edit normalized controls, save/list/load named MCP patches (mapped values only). next/previous cycle saved MCP patches from current name in creation order. bank=host attempts device-scoped host steps, not private browsers. factory searches Serum 2 synth bank by tags, folder, author or title. factory_load with name=id, selected instrument track and exact plugin instance from scan uses the Windows helper, preview then plan/confirm like edit. Check verified and matched/expected. Full native replacement, backup only covers knobs. For assisted=true follow awaiting_editor instructions then factory_check with plan. catalog finds other files (discovery only). program selects an exposed discrete index from scan.programs. For edit/load/next/previous/program preview first, repeat with plan, preview=false and confirm=true. Never retry an uncertain step. save needs confirm.

### `live_plugin_snapshot`

`action, channel?, slot?, name?, plugin?, confirm?`

Save a plug-in's current settings under a name, restore them onto the same kind of plug-in (any channel), or list saved snapshots. A stand-in for presets that works remotely: it stores every known parameter's raw value (PreSonus plug-ins; names as in live_plugin_params) in the studio-one-mcp data folder. Restore only sets parameters that differ.

### `live_record`

`confirm, track?, from?, precount?, seconds?`

Record in the running Studio One. This writes a new take into the song, so it only runs with confirm: true, which should mean the user asked for it. Optionally arms a track first, starts from a position (seconds or bars), sets precount, and stops after `seconds`; without `seconds` it keeps recording until live_transport stop.

### `live_record_setup`

`punch?, punchFrom?, punchTo?, click?, precount?, precountBars?, preroll?, replace?, loopTakes?, loopMix?, takesToLayers?, inputQuantize?, noteErase?, confirm?`

Recording setup in the running Studio One. With no arguments, reads the metronome: click, precount, precount length in bars, preroll. Set any of those, and/or record modes: replace, loopTakes or loopMix, takesToLayers, inputQuantize, noteErase (true/false). Record modes cannot be read back from Studio One, so they are reported as set, not confirmed. Auto Punch: punch off, in, out or both, and punchFrom/punchTo for the range (seconds or bars; Studio One punches between the loop locators, so this sets the loop range without turning looping on). The result shows punch-in and whether any autopunch is on (punch-out alone cannot be read separately once punch-in is on).

### `live_redo`

`steps?, confirm?`

Redo edit(s) in the running Studio One.

### `live_rename_marker`

`marker, name, confirm?`

Rename a marker in the running Studio One, by number (as live_markers numbers them) or by its current name. One live_undo reverts it.

### `live_route_plan`

`preview, planId?, confirm?, routes, createBuses?`

Preview first. Reuse identical inputs and planId within 120s with preview=false and confirm=true. createBuses uses a direct-to-main seed track and reroutes it. Existing buses are reused. Apply requires matching MCP Track Edit with routeCheck to verify original and requested destinations.

### `live_run_macro`

`title, check_only?, confirm?`

Run a Studio One macro by title (from live_macros), e.g. "Normalize Audio & Set Peaks To -12". Macros are chains of commands that usually act on the selected events or tracks (see live_select_events / live_select_track) and can edit the song; most edits undo with live_undo. check_only reports whether it is enabled without running it.

### `live_save`

`new_version?, confirm?`

Save the song open in Studio One (File/Save), or save it as a new version (File/Save New Version) to keep the old one.

### `live_select_events`

`track?, tracks?, all?, none?, confirm?`

Select all events on the named track(s), or on every track, or clear the event selection. Then use live_command for selection-based edits, e.g. Event/Mute Events, Event/Unmute Events, Event/Toggle Mute, Edit/Split at Cursor, Event/Quantize, Event/Transpose Events Up, Track/Activate Next Layer (switch takes), Edit/Undo.

### `live_select_track`

`name, exclusive?, kind?, confirm?`

Select a track by exact name in the running Studio One, so that selection-based commands (live_command) act on it. Replaces the selection unless exclusive is false.

### `live_set_automation`

`channel, mode, confirm?`

Set a mixer channel's automation mode in the running Studio One: off, read, touch, latch or write (live_channels shows each channel's mode). Touch, latch and write record fader and plug-in moves as automation while the song plays. Returns before/after.

### `live_set_channel`

`channel, field, value, confirm?`

Change one mixer channel in the running Studio One. volume is a LINEAR GAIN, not a 0..1 fader position: 1 = 0 dB, 0.5 ≈ -6 dB, 0.316 ≈ -10 dB, 2 ≈ +6 dB, 3.162 = +10 dB, 0 = silence (gain = 10^(dB/20); measured on Studio Pro 8.1.2). pan is 0..1 with 0.5 = centre. mute, solo, recordArmed and monitor are 0 or 1. Returns before/after, and for volume and pan also the value as Studio One displays it (e.g. "-6.0 dB"): check that to confirm the level.

### `live_set_loop`

`start?, end?, enable?, confirm?`

Set the loop range in the running Studio One (start/end in seconds or as bars like "9.1.1.0"), and optionally turn looping on or off. Returns the transport state.

### `live_set_plugin_param`

`channel, slot, param, text?, normalized?, value?, confirm?`

Set one plug-in parameter on a channel in the running Studio One (PreSonus plug-ins only; names from live_plugin_params). Give exactly one of: text, as Studio One displays it (e.g. "4.0:1", "-12 dB", "Standard"); normalized, 0..1; or value, the raw value within its min..max. Returns before/after; to revert, set the "before" value.

### `live_set_send`

`channel, index, level?, muted?, confirm?`

Set a send level (0..1) and/or mute on a channel in the running Studio One (index from live_sends).

### `live_set_transport`

`tempo?, position_seconds?, position_bars?, loop?, precount?, preroll?, confirm?`

Set transport values in the running Studio One: tempo (bpm), playhead position (seconds), loop / precount / preroll on or off. Returns the resulting transport state.

### `live_show`

`action, number?, confirm?`

Drive the Show page (live performance) in the running Studio One: move through the setlist (nextSetlistItem / prevSetlistItem / selectSetlistItem with number 1-10 / loopSetlistItem), manage it (add/remove/enable/disable/duplicateSetlistItem), switch patches (nextPatch / prevPatch / selectPatch 1-10 / selectMutePatch) and players (nextPlayer / prevPlayer / selectPlayer 1-10), set the playback mode (playbackContinue / playbackStopAtEnd / playbackLoop), or Perform. Only works when a Show is open (Song page → Show); otherwise the action reports it did not run.

### `live_takes`

`track, action?, take?, confirm?`

A track's takes (layers) in the running Studio One: list them (with their names from the last save), switch to the next/previous take or to take N (goto, 1-based), add an empty take or duplicate the active one (each one live_undo), unpack all takes to separate tracks, or recall a retrospective recording (instrument tracks: what you played while not recording). Returns the number of takes and the names of the clips now playing. Takes do not wrap: next on the last take (or previous on the first) changes nothing.

### `live_tempo`

`action, at?, bpm?, confirm?`

Tempo map of the running Studio One (stopped). at: tempo at one or more positions. set: change the tempo of the segment containing a position (default: the playhead). insert: add a tempo change at a position with its bpm. Removing one needs live_undo (usually two steps), and Studio One has refused an undo right after a tempo edit, so check with action at afterwards; setting a segment back is exact. Positions are seconds or bars like "9.1.1.0"; the playhead is put back. For the whole saved map, and time signatures, use song_read.

### `live_time_signature`

`action, at?, bar?, numerator?, denominator?, confirm?`

Time signatures in the running Studio One. at: the signature in effect at positions (seconds or bars; default the start). insert {bar, numerator, denominator}: a change at the start of a bar. remove {bar}: the change at that bar. Each insert or remove is one live_undo.

### `live_track_edit`

`track, kind?, action, name?, color?, to?, folder?, create?, numbered?, before?, after?, confirm?`

Edit a track by exact name in the running Studio One: rename (and its mixer channel), color ("#rrggbb"), remove, move (reorder: put it just before or after another track; both at the top level, not inside a folder), route (send its channel's output to a bus or output, by channel name), folder (move it into a folder track, creating it with create: true; the folder is expanded so the track stays visible to these tools), or renameEvents (name every event on it, numbered in time order if asked). Rename and colour are not on the undo stack; route checks original and requested outputs via updated MCP Track Edit before changing a stopped session; remove, move, folder and renameEvents undo with live_undo. The track selection is kept. Move, route, folder and renameEvents run through the MCP Track Edit task installed with the device.

### `live_track_state`

`track?, action, confirm?`

Toggle a track's arm / monitor / mute / solo, hide it, or duplicate it, by track name; showAll unhides every track. duplicate copies the track WITH its events (Track/Duplicate (complete)) and returns the new track's name and event count. Returns the track's mixer channel afterwards. The track selection is restored. Mute is not on Studio One's undo stack: revert it by toggling again, since live_undo would undo the edit before it.

### `live_transport`

`action, confirm?`

Transport action in the open song. All except stop require confirm=true.

### `live_undo`

`steps?, confirm?`

Undo the last edit(s) in the running Studio One; returns how many ran (a refused undo counts 0). Check the result rather than counting steps: mixer parameter changes (volume, monitor, plug-in parameters, automation mode...) become undo steps that are recorded late and merge, so an undo can land on one of those instead of the edit you just made. Undo again until your edit is gone.

### `live_write_automation`

`confirm, channel, parameter?, points`

Write volume or pan automation on a channel in the running Studio One, along points [{at, db}] (volume in dB), [{at, pan}] (-1 left .. 1 right) or [{at, value}] (as live_set_channel takes it: for volume a linear gain, 1 = 0 dB, up to the fader's top, +10 dB on Studio Pro 8; for pan 0..1), straight lines between them. Studio One gives scripts no way to add envelope points, so this plays the range once in real time with the channel in Write mode and the fader following the curve (audible, and it replaces that parameter's automation in the range), then leaves the channel in Read. Only runs with confirm: true. For fades inside one clip, prefer live_events fade_in/fade_out.
