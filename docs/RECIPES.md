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

In `review` mode call `live_channels`. Copy the exact selector from a fresh result. Use the returned kind, which may be an opaque string such as `"unknown"`. Use label, index and kind together. Start with a stopped, previously saved test session. Leave automation in Off or Read.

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

Full mode only. Call `live_mix_snapshot` with `{"action":"save","name":"Mix A","confirm":true}` before a change, then `{"action":"diff","name":"Mix A"}` to inspect it. Save writes a local JSON file. Diff reads it. To restore, stop playback and recording. Request `{"action":"restore","name":"Mix A","preview":true}`. Review the changes, risk flags and skipped rows. Only after approval repeat with `{"action":"restore","name":"Mix A","preview":false,"confirm":true,"planId":"<returned UUID>"}` in the same connection within 120 seconds. Older confirm-only restores are refused. This is a sequence of edits with no automatic rollback. It can change input monitoring and solo. Plug-in states, routing, events and automation are outside mix snapshots. Back up the song separately.

Check `complete` and `skipped` separately. On partial failure, inspect `changes`, `uncertain` and `notStarted`, then repeat diff. Avoid simultaneous manual editing. Host commands and server-side checks are separate. A missing original output can prevent automatic return, so track routing now requires an updated Edit Task with `routeCheck`.

Для возврата микса остановите транспорт. Вызовите restore с preview=true, проверьте все строки и пропуски, особенно мониторинг и solo. После одобрения повторите restore в том же соединении с preview=false, confirm=true и возвращённым planId. Срок действия 120 секунд. При ошибке заново запросите diff. Прямой вызов с одним подтверждением больше не поддерживается.

## Signal checks · Проверка сигнала

1. Call `live_session_check` with `{}`. A fresh heartbeat and a visible route do not establish that audio is audible. Slot indices cannot identify stream labels by themselves.
2. In full mode run `inspector_preflight` with `{"pre":{"point":"COMP_PRE"},"post":{"point":"COMP_POST"},"seconds":3}` during an authorized pass on a single path. Choose IDs for duplicate labels. A service may be started. No transport command is issued.
3. Review the warnings and use the same arguments with `inspector_compare`. Check alignment and refusal first. `monitorTrimDb` suggests attenuation only. `postTrimDb` remains the signed analytical offset. `bandDeltas9` and `midrangeDelta250to2000` are POST minus PRE. Pure mid or pure side has no finite Side/Mid ratio. Original filtered bands are unchanged.

Для проверки ширины смотрите `bands9` и `midrange250to2000`. Разница уровней между точками может быть обычным усилением. Оценка относительного ослабления не заменяет показания компрессора.

## A repeatable A/B

Start with `audio_latest_mixdown` and inspect the file, age and source. For a deliberate archive operation in full mode request `{"saveVersion":true,"archiveMode":"copy","confirm":true}` after obtaining approval. The MCP default preserves the export. An explicit `move` removes the source after saving the version. Keep one writer per folder. Use `audio_mixdown_versions` with `{"action":"compare","from":"v1","to":"v2","sections":[{"name":"hook","start":12,"end":18,"referenceStart":12}]}`. Verify the sections represent the same music.

## Tuning and doubles

Use `role="drums"` for rhythm only. Compare `overall.tempoConsensus.candidates` across sections. The score is a heuristic, not a probability. A near tie is marked ambiguous. Near ±50 cents, tuning wraps to the adjacent semitone. An ambiguous reference suppresses automatic tuning recommendations. Verify note names manually.

Для барабанов укажите роль `drums`. Оценка темпа учитывает несколько повторов и варианты по стемам. При близких оценках проверьте удвоенный темп. Если `tuningBoundaryAmbiguous` истинно, проверьте соседнюю ноту и строй вручную.

Give `audio_harmonic_audit` aligned exports with an identical time origin. For example, `{"sources":[{"role":"instrumental","file":"beat.wav"},{"role":"vocal","file":"lead.wav"}],"duration":20}`. Use absolute paths in your client. Check the estimated A4, confidence, key changes and tuning conflicts before trying pitch correction. Try `vocal_analyze` with `{"file":"lead.wav","doubles":["take.wav"],"checks":["alignment","sibilance"]}`. Source clips from a saved song do not reproduce the processed mixer or edit timing. Use aligned exports for timing decisions.

## Chain audit

Use a disposable copy, quiet monitors and a short phrase with an active signal. Keep protection and limiting engaged. Never select safety processors. The test is audible and bypass can increase level before the analyzer sees it. Do not edit or switch documents during the run. Confirm the Inspector is downstream in the same project. A master tap includes other channels. For vocal attribution prefer a tap on the vocal bus after the selected slots.

1. In full mode inspect `live_session_check`, `live_channels`, `live_inserts` and `inspector_list`. Use a fresh exact selector and unique tap. Stop playback. Turn off looping, count-in, pre-roll and punch. The target must have automation off.
2. Example preview for `live_chain_audit`. Replace the selector, slots and tap with actual values. Times in seconds, slots zero-based. Choose 1–4 active slots, 1–4 seconds and 0.25–2 seconds of warm-up before the excerpt. Use an explicit tap ID for duplicate labels.

```json
{"preview":true,"channel":{"label":"Voice","index":4,"kind":"bus"},"slots":[0,2],"tap":{"point":"VOX_POST"},"start":15,"seconds":2,"warmup":0.6}
```

3. Inspect the returned names and number of passes. After approval in the same server process, resend the same inputs with `preview=false`, `confirm=true` and the returned `planId` within 120 seconds. Set a generous client timeout. The server holds the bridge mailbox. No unattended use. A crash or disconnection may require manual recovery.
4. The tool measures two original passes, one pass for each bypass and a final control. The original slot is restored before the next test. A temporary Inspector PCM transfer is read locally and removed. No WAV is requested. The tool never reroutes, saves, solos or changes monitor level. Loudness matching happens in analysis only.
5. Check `restored`, `complete`, `repeatable`, `skippedSlots` and each refusal. A failed or partial run returns an MCP error with details. On a recovery warning check the original rack and cursor manually. Matching names cannot detect a same-name replacement or changes inside the plug-in.
6. `boosts` and `cuts` rank up to six listening candidates each. Enabled minus bypassed includes interactions downstream. Ten bands span 1.2–12.5 kHz. A candidate needs at least 1.5 dB in the same direction in both LUFS-matched level and local spectral share for three successive 80 ms windows spaced 20 ms apart. `sustainedDb` is the weaker of those changes across the strongest such run. `matchedDb` summarizes the band over eligible frames. Event boundaries are approximate song seconds. Quiet bands, high drift, ambiguous signals or tails longer than the warm-up can prevent useful findings. Listen before making a tonal judgment. An empty list can also mean the selected channel was silent.

For simultaneous PRE/POST without bypass use `inspector_compare`. Check `spectralTimebase` before reading `spectralChanges`. Only `song` denotes timeline seconds. `aligned_window` starts at zero.

**По-русски**. Работайте на копии с тихим мониторингом. Оставьте защитные лимитеры включёнными. Выберите точку Inspector после исследуемых эффектов и активную фразу. Получите предпросмотр, проверьте слоты и только после согласования отправьте те же параметры с одноразовым подтверждением. Пока идёт тест, не переключайте проект. Отключение эффекта может сделать звук громче. Выравнивание громкости применяется только к расчёту.

Сначала проверьте возврат микшера и курсора (`restored`), завершение (`complete`) и повторяемость (`repeatable`). В `boosts` и `cuts` указано, где с включённым эффектом полоса усилилась или ослабла. Время дано в секундах песни. Прослушайте эти места отдельно. На мастере результат зависит от всего микса, а тишина на входе вокальной шины ничего не говорит о её обработке. Если связь оборвалась, проверьте воспроизведение, bypass и курсор вручную.
