# Tool directory

0.5.0-rc.1 · 67 MCP tools · [Quick start](../README.md) · [На русском](../README.ru.md)

Generated from the running server with `npm run catalog`. Use the MCP schema for exact input types. Availability also depends on the device, active document and audio setup.

## Read · default (21)

### `audio_analyze`

`file, reference?, sections?, segment?, plot?`

Measure a WAV (an audio_capture, a bounce, any mix): integrated / short-term / momentary loudness and LRA (EBU R128), sample and true peak, crest factor and PLR, energy per band (sub 20-60, low 60-200, low-mid 200-500, mid 500-2k, presence 2k-6k, air 6k-20k Hz) as dB of the total, low end below 120 Hz (mono or not), L/R correlation over time, stereo width per band, loudness per section, and flags worth acting on. With reference (another WAV, e.g. a capture before a change or a commercial track), also the difference per measure; band differences are loudness-independent. For before/after on a short excerpt use loudnessDeltaLu (ungated): integrated LUFS is gated for whole songs and can hide a change. Repeat captures of the same passage differ by about ±0.2 dB true peak and ±3% width (start timing), so smaller moves are noise. PNG output is available in full mode only.

### `audio_capabilities`

Which audio-capture method to use on this machine, so you can pick before trying. Returns the capture backend, whether it is set up, any WASAPI loopback endpoints (Windows), and a recommended method: "capture" (audio_capture — real-time, the full stereo output) or "bounce" (live_bounce one track to a WAV, then audio_analyze — offline, driver-independent, per track only). On Windows it cannot read Studio One's audio driver, so "capture" is only a candidate: an exclusive ASIO output bypasses WASAPI loopback and a capture comes back near-silent (audio_capture then returns recommend:"bounce"). Call this first; fall back to bounce when it says so or when a capture is near-silent.

### `audio_compare_windows`

`file, reference, from_seconds?, reference_seconds?, seconds?`

Compare equal length excerpts of two local mono/stereo WAVs. Nine bands, side/mid, mono loss, correlation, LUFS and suggested non-boosting A/B trims. No audio or file paths in results.

### `live_channels`

List the mixer channels of the song open in Studio One right now, with live volume, pan, mute, solo, record-arm, input monitoring, automation mode, and routing (input and output names; read-only).

### `live_inserts`

`channel?`

Plug-ins on each mixer channel of the running Studio One (or one channel): slot, plug-in name, bypassed; plus the channel's bypass-all switch.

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

Parameters of one plug-in on a channel in the running Studio One (slot from live_inserts): name, value, display text (e.g. "2.0:1", "-12.0 dB"), range and normalised value. PreSonus plug-ins list their parameters (names come from their presets and Studio One's remote-control map). Studio One cannot list a third-party VST3 plug-in's parameters: pass them in params as vstp<ParamID>, the plug-in's own VST3 parameter ID in decimal (e.g. "vstp55"). AU plug-ins cannot be read or set: no working name is known. Titles shown in the UI do not work.

### `live_plugins`

`filter?, kind?`

The plug-ins installed in the running Studio One, by name (PreSonus, VST and AU), optionally filtered: audio effects (default; the names live_add_plugin and live_add_send take) or instruments (kind "instrument"; the names live_add_instrument_track takes).

### `live_sends`

`channel?`

Sends on each mixer channel of the running Studio One (or one channel): destination, level (0..1, Studio One normalised) and mute.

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

## Review · adds one guarded tool (1)

### `live_mixer_review`

`selector?, field?, value?, preview?, confirm?, ticket?`

Two-step single channel edit. Read live_channels first. Send preview=true with selector, field, value. Show the plan, wait for user approval, then send only confirm=true and ticket within 90s in this connection. Linear volume, normalized pan, binary mute and solo.

## Full · adds direct operations (45)

### `audio_analyze_track`

`track, mode?, reference?, keepBounce?, plot?`

Measure one track of the running song in a single call: bounce it to a WAV (offline render, through its own inserts), request one undo and check its count, then run audio_analyze on that WAV. Review the track before further edits (the rendered WAV stays in the song's Bounces folder). Driver-independent — the reliable way to measure audio on Windows, since it needs no loopback and works even with an ASIO output. It is one track's audio, not the full stereo mix. The song must be saved to disk. Pass keepBounce:true to leave the bounced event in place; reference to compare against another WAV.

### `audio_capture`

`seconds, from_seconds?, from_bars?, out?`

Record what the running Studio One plays, to a 32-bit float WAV: on macOS through a Core Audio process tap (nothing installed, the audio output unchanged), on Windows through WASAPI loopback of the output device. If the transport is stopped, it plays from from_seconds / from_bars (or the playhead) for the capture, then stops and puts the playhead back; the metronome click and precount are off while it plays. Audible. Never records in Studio One. Pass the file to audio_analyze. Recordings go to the studio-one-mcp data folder unless out is given. Windows note: loopback captures the whole output-device mix (not just Studio One), and if Studio One's audio device is an exclusive ASIO driver its output bypasses Windows loopback (the result's peakDb is near-silent and carries a warning) — set it to a Windows Audio driver, or analyze a live_bounce instead.

### `live_add_bus`

`tracks, kind?`

Create a bus for some tracks (their outputs are routed into it) or a VCA that controls them, in the running Studio One. Returns the new channel and, for a bus, where each track now goes. One live_undo removes it. The track selection is kept.

### `live_add_instrument_track`

`instrument, name?`

Add an instrument track in the running Studio One with a new instance of an instrument (by name, from live_plugins with kind "instrument", e.g. "Mai Tai", "Presence"), optionally named. One live_undo removes the track and the instrument.

### `live_add_marker`

`seconds?, at?, name?`

Add a marker in the running Studio One at a position (seconds or bars; default: the playhead), optionally named. The playhead is left where it was.

### `live_add_plugin`

`channel, plugin`

Add a plug-in by name (from live_plugins) to a channel's inserts in the running Studio One. Returns the channel's inserts afterwards. One live_undo removes it (the add goes through the MCP Track Edit task).

### `live_add_send`

`channel, plugin`

Add an effect send to a channel in the running Studio One: Studio One makes a new FX channel with the plug-in (by name, from live_plugins) and a send to it, e.g. a reverb or delay send. Returns the FX channel and the channel's sends (set the level with live_set_send). Sending to an existing bus or FX channel cannot be scripted. Not reliably undone by live_undo, so ask before adding when the user has not clearly asked for it.

### `live_add_track`

`type?`

Add a track to the song open in Studio One: audioMono (default), audioStereo, instrument, folder or automation.

### `live_arranger`

`action, section?, sync?, name?, start?, end?, to?, content?`

Arranger sections in the running Studio One. sections: list them (numbered in song order). goto: a section by number or name; while playing it jumps at the arranger's sync point, while stopped it moves the playhead to the section's start. next / previous: step while playing. syncMode: when jumps happen (off = immediately, 1bar, 2bars, 4bars, end of section); changing it is an undo step. createFromMarkers: make sections between markers. Editing (each one live_undo): add {start, end, name}, rename {section, name}, resize {section, end}, move {section, start}, remove {section}; these change only the section, not the events under it. With its content, on every track: copy {section, to} inserts a copy at a position (what follows moves later); delete {section} removes it and everything in it, closing the gap; move {section, to, content: true} does both (two undo steps). Positions are seconds or bars like "9.1.1.0". The loop range is kept.

### `live_bounce`

`track, mode?`

Bounce all events on one track in the running Studio One: inPlace renders them into a single new event (with plug-ins), toNewTrack renders them onto a new track of the same name and mutes the originals. No dialogs; one live_undo reverts the edit, but the rendered .wav stays in the song's Bounces folder. Returns wav: the path to that rendered file — pass it to audio_analyze. This is the driver-independent way to measure audio on Windows (an offline render, so it works even with an ASIO output), but it is one track's audio with its own inserts, not the full stereo mix. Exporting a mixdown or stems is not offered: those open dialogs (analyze a manual Export Mixdown WAV if you need the whole mix).

### `live_bypass_insert`

`channel, slot, bypassed`

Bypass or un-bypass one plug-in slot on a channel in the running Studio One (slot number from live_inserts), or the whole insert rack with slot "all".

### `live_changes`

`reset?`

What changed in the song open in Studio One since the previous call: tracks added, removed, renamed or reordered, events added, removed or moved on each track, mixer changes (volume, pan, mute, solo, arm, monitor, automation mode, output, plug-ins), tempo, loop, and markers and arranger sections added, removed, renamed or moved. The first call for a song only takes a look. Changes are net (moved and moved back is no change) and do not say who made them. reset: start over from now.

### `live_command`

`category, name, check_only?, args?`

Run any Studio One command by category and name, exactly as listed in Studio One → Keyboard Shortcuts (e.g. Transport/Start, Transport/Stop, Transport/Record, Edit/Undo, File/Save, View/Console). Use live_list_commands to discover names. With check_only, only reports whether the command is currently enabled, without running it.

### `live_delete_marker`

`number?, seconds?`

Delete a marker in the running Studio One, by number (from live_markers) or by exact position in seconds.

### `live_edit_events`

`track, action, at?`

Edit all events on one track in the running Studio One: mute, unmute, toggleMute, quantize, transposeUp/Down (instrument parts), split / trimStart / trimEnd at a time (seconds or bars), merge, delete. Refuses a track with no events, and split/trim where no event spans `at` (Studio Pro would otherwise apply the edit to every track). The playhead and loop range are put back. Returns the track's events afterwards. Use live_undo to revert.

### `live_edit_notes`

`track, ops, max_notes?`

Edit the notes of an instrument track's parts in the running Studio One, through the MCP Edit task (installed with the device). Operations run in order: transpose {semitones}, velocity {set 1-127 | add}, move {beats}, length {set beats | scale}, quantize {grid like 1/16, 1/8T (triplet) or 1/8. (dotted), strength 0-1; note starts only, Studio One's own quantize setting is left alone}, delete (needs a filter), add {notes: [{pitch, beat, length, velocity}]}. Each can take a filter (pitch, pitches, from/to beats). Beats are the ones live_notes reports. Returns what each operation touched, each part's read and write offsets (regions), and the notes afterwards (up to max_notes). One live_undo per operation, usually; check with live_notes.

### `live_events`

`track, action?, event?, to?, to_track?, gain_db?, add_gain_db?, fade_in?, fade_out?, times?`

One event (audio clip or instrument part) on a track in the running Studio One. list: the track's events, numbered in time order, with start/end in seconds and, for audio, gain (dB) and fade lengths. edit {event, and any of: to (new start), to_track (move it to another track; it keeps its position unless `to` is given), gain_db (set), add_gain_db, fade_in / fade_out (seconds, audio)}: one live_undo reverts the whole edit. duplicate {event, times}: copies right after it, times times. copy {event, to, to_track?}: pastes a copy at a position (uses the clipboard; fails if nothing landed). The loop range and playhead are put back. Positions are seconds or bars like "9.1.1.0".

### `live_macros`

`filter?, with_state?`

List the macros in the running Studio One (Macros panel: built-in and your own) by title, optionally filtered; with_state adds whether each can run right now (most act on the selection).

### `live_markers`

Markers of the song open in Studio One right now: number, position (seconds and bar display) and name. Briefly moves the playhead to read them and puts it back; refuses while playing. Only markers 1-20 are visible.

### `live_mix_snapshot`

`action, name?`

Save the whole mix of the running song under a name (every channel's volume, pan, mute, solo, input monitoring, and each send's level and mute), compare it with the current mix using diff (no writes), restore it later, or list snapshots. Requires a saved document. Restore sets only what differs. Record-arm and automation mode are not included. Mixer changes are not reverted by one live_undo; restore a snapshot instead.

### `live_panner`

`channel, param?, value?, text?, normalized?`

Read or set a channel's panner in the running Studio One. With just channel, returns the panner type and every parameter it has: a stereo channel has a "Simple" panner with pan (0..1), while a surround or Dolby Atmos song gives a surround/object panner with more (e.g. angle, elevation, size). To set, give channel and one of value (raw), text (as Studio One shows it, e.g. "L25"), or normalized (0..1), with param (default "pan"). Parameter names depend on the panner type, so read first.

### `live_plugin_snapshot`

`action, channel?, slot?, name?, plugin?`

Save a plug-in's current settings under a name, restore them onto the same kind of plug-in (any channel), or list saved snapshots. A stand-in for presets that works remotely: it stores every known parameter's raw value (PreSonus plug-ins; names as in live_plugin_params) in the studio-one-mcp data folder. Restore only sets parameters that differ.

### `live_record`

`confirm, track?, from?, precount?, seconds?`

Record in the running Studio One. This writes a new take into the song, so it only runs with confirm: true, which should mean the user asked for it. Optionally arms a track first, starts from a position (seconds or bars), sets precount, and stops after `seconds`; without `seconds` it keeps recording until live_transport stop.

### `live_record_setup`

`punch?, punchFrom?, punchTo?, click?, precount?, precountBars?, preroll?, replace?, loopTakes?, loopMix?, takesToLayers?, inputQuantize?, noteErase?`

Recording setup in the running Studio One. With no arguments, reads the metronome: click, precount, precount length in bars, preroll. Set any of those, and/or record modes: replace, loopTakes or loopMix, takesToLayers, inputQuantize, noteErase (true/false). Record modes cannot be read back from Studio One, so they are reported as set, not confirmed. Auto Punch: punch off, in, out or both, and punchFrom/punchTo for the range (seconds or bars; Studio One punches between the loop locators, so this sets the loop range without turning looping on). The result shows punch-in and whether any autopunch is on (punch-out alone cannot be read separately once punch-in is on).

### `live_redo`

`steps?`

Redo edit(s) in the running Studio One.

### `live_rename_marker`

`marker, name`

Rename a marker in the running Studio One, by number (as live_markers numbers them) or by its current name. One live_undo reverts it.

### `live_run_macro`

`title, check_only?`

Run a Studio One macro by title (from live_macros), e.g. "Normalize Audio & Set Peaks To -12". Macros are chains of commands that usually act on the selected events or tracks (see live_select_events / live_select_track) and can edit the song; most edits undo with live_undo. check_only reports whether it is enabled without running it.

### `live_save`

`new_version?`

Save the song open in Studio One (File/Save), or save it as a new version (File/Save New Version) to keep the old one.

### `live_select_events`

`track?, tracks?, all?, none?`

Select all events on the named track(s), or on every track, or clear the event selection. Then use live_command for selection-based edits, e.g. Event/Mute Events, Event/Unmute Events, Event/Toggle Mute, Edit/Split at Cursor, Event/Quantize, Event/Transpose Events Up, Track/Activate Next Layer (switch takes), Edit/Undo.

### `live_select_track`

`name, exclusive?, kind?`

Select a track by exact name in the running Studio One, so that selection-based commands (live_command) act on it. Replaces the selection unless exclusive is false.

### `live_set_automation`

`channel, mode`

Set a mixer channel's automation mode in the running Studio One: off, read, touch, latch or write (live_channels shows each channel's mode). Touch, latch and write record fader and plug-in moves as automation while the song plays. Returns before/after.

### `live_set_channel`

`channel, field, value`

Full mode direct write. Prefer live_mixer_review for a preview. Change one mixer channel in the running Studio One. volume is a LINEAR GAIN, not a 0..1 fader position: 1 = 0 dB, 0.5 ≈ -6 dB, 0.316 ≈ -10 dB, 2 ≈ +6 dB, 3.162 = +10 dB, 0 = silence (gain = 10^(dB/20); measured on Studio Pro 8.1.2). pan is 0..1 with 0.5 = centre. mute, solo, recordArmed and monitor are 0 or 1. Returns before/after, and for volume and pan also the value as Studio One displays it (e.g. "-6.0 dB"): check that to confirm the level.

### `live_set_loop`

`start?, end?, enable?`

Set the loop range in the running Studio One (start/end in seconds or as bars like "9.1.1.0"), and optionally turn looping on or off. Returns the transport state.

### `live_set_plugin_param`

`channel, slot, param, text?, normalized?, value?`

Set one plug-in parameter on a channel in the running Studio One (PreSonus plug-ins: names from live_plugin_params; third-party VST3 plug-ins: vstp<ParamID>, e.g. "vstp55"; not AU plug-ins). Give exactly one of: text, as Studio One displays it (e.g. "4.0:1", "-12 dB", "Standard"); normalized, 0..1; or value, the raw value within its min..max. Returns before/after; to revert, set the "before" value.

### `live_set_send`

`channel, index, level?, muted?`

Set a send level (0..1) and/or mute on a channel in the running Studio One (index from live_sends).

### `live_set_transport`

`tempo?, position_seconds?, position_bars?, loop?, precount?, preroll?`

Set transport values in the running Studio One: tempo (bpm), playhead position (seconds), loop / precount / preroll on or off. Returns the resulting transport state.

### `live_show`

`action, number?`

Drive the Show page (live performance) in the running Studio One: move through the setlist (nextSetlistItem / prevSetlistItem / selectSetlistItem with number 1-10 / loopSetlistItem), manage it (add/remove/enable/disable/duplicateSetlistItem), switch patches (nextPatch / prevPatch / selectPatch 1-10 / selectMutePatch) and players (nextPlayer / prevPlayer / selectPlayer 1-10), set the playback mode (playbackContinue / playbackStopAtEnd / playbackLoop), or Perform. Only works when a Show is open (Song page → Show); otherwise the action reports it did not run.

### `live_takes`

`track, action?, take?`

A track's takes (layers) in the running Studio One: list them (with their names from the last save), switch to the next/previous take or to take N (goto, 1-based), add an empty take or duplicate the active one (each one live_undo), unpack all takes to separate tracks, or recall a retrospective recording (instrument tracks: what you played while not recording). Returns the number of takes and the names of the clips now playing. Takes do not wrap: next on the last take (or previous on the first) changes nothing.

### `live_tempo`

`action, at?, bpm?`

Tempo map of the running Studio One (stopped). at: tempo at one or more positions. set: change the tempo of the segment containing a position (default: the playhead). insert: add a tempo change at a position with its bpm. Removing one needs live_undo (usually two steps), and Studio One has refused an undo right after a tempo edit, so check with action at afterwards; setting a segment back is exact. Positions are seconds or bars like "9.1.1.0"; the playhead is put back. For the whole saved map, and time signatures, use song_read.

### `live_time_signature`

`action, at?, bar?, numerator?, denominator?`

Time signatures in the running Studio One. at: the signature in effect at positions (seconds or bars; default the start). insert {bar, numerator, denominator}: a change at the start of a bar. remove {bar}: the change at that bar. Each insert or remove is one live_undo.

### `live_track_edit`

`track, kind?, action, name?, color?, to?, folder?, create?, numbered?, before?, after?`

Edit a track by exact name in the running Studio One: rename (and its mixer channel), color ("#rrggbb"), remove, move (reorder: put it just before or after another track; both at the top level, not inside a folder), route (send its channel's output to a bus or output, by channel name), folder (move it into a folder track, creating it with create: true; the folder is expanded so the track stays visible to these tools), or renameEvents (name every event on it, numbered in time order if asked). Rename and colour are not on the undo stack; route is set back by routing to the "before" channel the result gives; remove, move, folder and renameEvents undo with live_undo. The track selection is kept. Move, route, folder and renameEvents run through the MCP Track Edit task installed with the device.

### `live_track_state`

`track?, action`

Toggle a track's arm / monitor / mute / solo, hide it, or duplicate it, by track name; showAll unhides every track. duplicate copies the track WITH its events (Track/Duplicate (complete)) and returns the new track's name and event count. Returns the track's mixer channel afterwards. The track selection is restored. Mute is not on Studio One's undo stack: revert it by toggling again, since live_undo would undo the edit before it.

### `live_transport`

`action`

Press a transport button in the running Studio One and return the resulting transport state.

### `live_undo`

`steps?`

Undo the last edit(s) in the running Studio One; returns how many ran (a refused undo counts 0). Check the result rather than counting steps: mixer parameter changes (volume, monitor, plug-in parameters, automation mode...) become undo steps that are recorded late and merge, so an undo can land on one of those instead of the edit you just made. Undo again until your edit is gone.

### `live_write_automation`

`confirm, channel, parameter?, points`

Write volume or pan automation on a channel in the running Studio One, along points [{at, db}] (volume in dB), [{at, pan}] (-1 left .. 1 right) or [{at, value}] (as live_set_channel takes it: for volume a linear gain, 1 = 0 dB, up to the fader's top, +10 dB on Studio Pro 8; for pan 0..1), straight lines between them. Studio One gives scripts no way to add envelope points, so this plays the range once in real time with the channel in Write mode and the fader following the curve (audible, and it replaces that parameter's automation in the range), then leaves the channel in Read. Only runs with confirm: true. For fades inside one clip, prefer live_events fade_in/fade_out.
