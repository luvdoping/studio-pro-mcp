# Integration notes · 0.6 candidate

The public 0.5 baseline has 67 tools. This branch retains all 67 and adds 24. It imports selected source files and tests without merging workstation history. The [manifest](../scripts/public-files.txt) is the source inventory.

| Component | Baseline retained | Integrated behavior |
| --- | --- | --- |
| Server | stdio, read by default, review ticket, full access, guide and demo | 31 / 32 / 91 cumulative tools. Session and routing resources. Full-mode workflows. Serial Control Link operations. |
| Device | Meter strip indexes and host-side mixer guard | Document-scoped protocol 2, stale request rejection, 64 mapped controls per page, automation runner, empty MIDI parts. |
| Songs | Track versus event timebase, autosaves and comparisons | Nested folders, duplicate name detection, approximate tempo ramps, timing and groove operations. |
| Mixer | Snapshot diff and versioned storage, long bounce timeout | Routing, gain plans, native parameter aliases, slot checks, cached plug-in scans and preset plans. Shared labels require exact selectors. Legacy snapshots still skip duplicates. |
| Audio | Matched WAV excerpts, optional Python virtual environment | Inspector source, conditional ASIO path, Windows capture provenance, export history, key, chords, BPM, pitch, tuning and vocal diagnostics. |
| Setup | Existing CLI and explicit data directory | No automatic search for neighboring private mailboxes. SDK, host devices, external plug-ins and factories are installed separately. |

## Tested locally

- Windows x64, Node 22 and 24, real stdio client, simulated host, synthetic audio, native tests and Python DSP. The macOS virtual MIDI test requires macOS.
- The timer tests advance to 79 ms, assert that insert reading is still blocked, then advance to 80 ms. A separate case delivers an early callback and requires another timer.
- The Windows fixture uses the actual C++ processor class in an isolated namespace. It checks float/double transparency, offline processing, overflow, reconnect, 16 instances, heartbeat, temporary windows, a known 2048-frame delay and an ambiguous periodic signal. The SDK validator checks the built plug-in. The independent Python reference checks meter output.
- An existing Studio Pro 8 installation on a disposable song answered the new server's read requests. The existing Inspector returned a master signal via resident file RPC to the candidate. A separate existing client measured the same point via the live pipe. Short runs showed no new Inspector drops. Playback stopped and the original position and solo state were checked. No song was saved.

## Still open

The existing bridge and VST3 were left installed. The new bundle and edited device scripts have not been installed in that host. One existing tap had no active feed, so no real paired gain measurement was possible. Neither audio-driver underrun counts nor long-run stability have been established. A fixture cannot establish ASIO reliability. The factory browser was enumerated locally. Switching a real preset, editing VST3 values, recording automation, destructive live tests, exporting a project and macOS validation remain separate tasks.

Проверки разделены по источнику сигнала. В настоящей DAW проверены чтение и одна активная точка с ранее установленными компонентами. Компенсация задержки проверена в тестовом тракте. Для проверки реальной пары понадобится отдельная сессия с двумя активными точками на одном тракте. Список дальнейших проверок приведён в [плане](../ROADMAP.md).
