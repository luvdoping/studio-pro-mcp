# Practical sessions

Use these as MCP tool arguments in a connected client. All names and paths in these examples are fictional. [Tool index](TOOLS.md) · [Home](../README.md)

## 1. A route exists twice

Run `studio_demo` with `{}`. The example uses a synthetic lead, group, room and main output. For your own mixer call `live_status` first, then `live_mix_audit` with `{"include_names":false}`. Use `live_channels` only if you intend to share channel names with the assistant.

| Finding | Next check |
| --- | --- |
| `output_plus_send` or `duplicate_send` | Compare the send destination with the main output. Parallel effects can be deliberate. |
| `possible_cycle` | Trace each output and return manually before changing levels. |
| `duplicate_label` | Inspect the listed strip indexes. Ambiguous names cannot be used for a guarded edit. |
| `long_chain` | Ten or more active inserts. Check gain staging first. Length alone says nothing about quality. |
| `armed`, `solo`, `automation_can_write` | Review record enable, solo state and automation mode before playback. |

Muted sends are counted separately. Unknown destinations and duplicate labels are excluded from path tracing. The metadata cannot reveal internal plug-in feedback or whether a route is audible.

## 2. Is the louder mix better?

Use `audio_compare_windows` after `npm run build:audio`. Match the musical content yourself, for example two equally dense choruses. The offsets are independent.

```json
{
  "file": "C:/Audio/mix.wav",
  "reference": "C:/Audio/reference.wav",
  "from_seconds": 12,
  "reference_seconds": 24,
  "seconds": 6
}
```

- A positive `mixMinusReferenceLu` means the mix measures louder on the ungated mean of 400 ms windows. Integrated LUFS, crest factor and an estimated 4× oversampled true peak are separate.
- Apply `monitorTrimDb` to audition copies only. Both trims are zero or negative and allow 1 dB of estimated peak headroom. The tool writes no files. The two sources are measured independently.
- `bandDeltas` reports mix minus reference. A positive share delta indicates a larger fraction of spectral power, regardless of level. Band edges in Hz are 20, 60, 120, 250, 500, 1000, 2000, 4000, 8000, 20000. The last band stops at Nyquist if lower.
- `midrange250to2000` reports Side/Mid across the presence of the voice. A less negative ratio means more side energy. It is not a target. Check mono before widening.
- `monoDeltaDb` compares the power of (L+R)/2 with mean channel power. Identical channels give 0 dB. Pure side cancels in mono and returns `pure="side"` with a null ratio. Bands 60 dB or more below total power are omitted as null.
- Use mono or stereo WAVs, 32–192 kHz, 0.5–60 seconds. A mono file counts as one channel for loudness in this tool. Prefer two matching channel layouts. The older `audio_analyze` duplicates mono for its stereo report.

## 3. A guarded fader move

In `review` mode call `live_channels`. Copy the exact selector from a fresh result. Use the returned kind, which may be an opaque string such as `"unknown"`. Require a unique label and a stopped, previously saved test session. Leave automation in Off or Read.

Example `live_mixer_review` arguments if current gain is 1.0 and the user wants −1.5 dB. For a relative move multiply current gain by `10 ** (deltaDb / 20)`. Pan is 0–1 with 0.5 at center. Mute and solo take 0 or 1.

```json
{"preview":true,"selector":{"label":"Lead","index":0,"kind":"unknown"},"field":"volume","value":0.841395}
```

Show the user the current and proposed values. **Wait for approval.** Within 90 seconds, call the same tool in the same process, replacing the placeholder with its ticket.

```json
{"confirm":true,"ticket":"REPLACE_WITH_PREVIEW_TICKET"}
```

A changed project, session, automation mode, selector or prior value invalidates the plan at confirmation. Verify `verified` and read the channel back. On errors inspect first. A timeout does not establish that the edit failed. Read automation can take control again when playback starts.

## 4. Compare a previous mixer snapshot

Full mode only. Call `live_mix_snapshot` with `{"action":"save","name":"Mix A"}` before a change, then `{"action":"diff","name":"Mix A"}` to inspect it. Save writes a local JSON file. Diff reads it. Restore is a direct, multi-step operation with no transaction or automatic rollback. Compare and review every difference before using it. It can change input monitoring and solo. Plug-in states, routing, events and automation are outside mix snapshots. Back up the song separately.
