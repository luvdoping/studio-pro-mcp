# Changelog

## Unreleased · Session checks and recall

- Added `live_chain_audit` with audible repeated playback, single-use approvals, isolated bypass steps, read-back and control passes. `inspector_compare` also locates spectral changes on aligned audio without toggling inserts.

- 94 tools across read (32), review (33) and full (94). Added index-only `live_session_check` and pair diagnostics via `inspector_preflight`.
- **Migration:** restore now needs a preview and a single-use plan. Track routing checks both destinations via updated MCP Track Edit. See [recipes](docs/RECIPES.md).
- Inspector now shares the nine-band WAV image, midrange focus, true peak and non-boosting listening trims. Seven legacy bands remain available.
- Added rhythmic stem consensus, repeated-pulse tempo refinement, drums-only analysis and semitone-boundary warnings.

## 0.6.0-rc.1 · integration candidate, unreleased

- 91 MCP tools, including 31 in read mode and one additional guarded review tool. No evaluation tool. Existing 0.5 snapshots and WAV comparisons stay available.
- Added Windows Inspector source, local analysis service, IPC, window comparisons with alignment rejection, Control Link scans and edits, automation and conditional Serum factory loading.
- Added export versions, matched sections, vocal diagnostics, harmonic estimates, routing and gain plans, MIDI part creation and groove controls.
- Protocol 2 binds commands to a live document. Use matching bridge and Edit Tasks sources for edits. Refresh channel selectors after mixer changes. Some full-mode actions now require `confirm=true`. MCP archival defaults to copy. Explicit move removes the original.
- Fixed early timer callbacks with a monotonic deadline. A controlled clock tests both sides of the delay. Preserved long bounce waits, undo checks, track timebase conversion and matching meter indexes.
- [Windows installation](docs/WINDOWS.md) · [Validation scope](docs/VALIDATION.md) · [Next tests](ROADMAP.md)

## 0.5.0-rc.1 · release candidate

This is the first independent Studio Pro MCP candidate based on the 0.4.0 upstream source. Real-host validation is pending.

### For producers

- Try a four-channel routing audit without an open session. Ask `studio_guide` for enabled features, first steps in English or Russian and the location of update notes.
- Review possible parallel routes, send loops, solo, write automation and long active insert chains. Names stay out of `live_mix_audit` by default.
- Compare two local WAV excerpts with independent offsets, nine spectral bands, Side/Mid, phase correlation, mono loss and suggested monitoring trims.
- Preview a single gain, pan, mute or solo move with `live_mixer_review`. The plan expires after 90 seconds and can be consumed only once.
- Compare current levels with `live_mix_snapshot` using `action="diff"`. Independent meter readings for strips with identical names. Missing meter values remain null.

### Changes to existing installations

- Default MCP access is `read`. Use `review` for a guarded edit. Existing direct operations require explicit `full` mode. Script evaluation is disabled.
- Upgrade server, device and task extension together. Requests carry the active session and expiry. The device ignores requests from other sessions and remembers the last 256 IDs. This is a reliability measure, not authentication.
- Studio Pro 8 setup recognizes the surface timer. Windows process detection includes Studio Pro.exe. The audio setup uses a Node entry point and the Windows virtual environment layout where applicable.
- Mix and plug-in snapshots use separate v2 folders, Unicode-safe names and atomic replacement. Song identity includes the saved file URL. Moving or renaming a project changes its snapshot namespace.
- Volume automation uses Studio Pro 8 linear gain without a calibration sweep. Verify the gain law on other host versions. Bounce analysis requests one undo before DSP unless explicitly kept. Cleanup errors are reported.
- Run `npm run catalog -- --check` to detect tool documentation drift. The release checker also validates the distribution manifest.
