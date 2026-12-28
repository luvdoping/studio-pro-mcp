# Validation notes · 0.6.0-rc.1 pre-release

The public 0.5 baseline has 67 tools. This release retains all 67 and adds 27. It imports selected source files and tests without merging workstation history. The [manifest](../scripts/public-files.txt) is the source inventory.

| Component | Baseline retained | Integrated behavior |
| --- | --- | --- |
| Server | stdio, read by default, review ticket, full access, guide and demo | 32 / 33 / 94 cumulative tools. Session and routing resources. Full-mode workflows. Serial Control Link operations. |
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

- A subsequent Windows host run with the existing bridge and Inspector measured a 3 s stereo window at 44.1 kHz from two active taps via resident file RPC. A 0.5 linear fader yielded −6.0206 LU POST minus PRE, zero residual lag, no reported Inspector drops and near-zero relative attenuation. The preview restored one volume and two mute values with read-back. The host UI was needed to restore a localized main output missing from the Edit Task list. A new routeCheck guard rejects unverified paths. Its positive case is covered by a host fixture only.

- A real Windows stdio run of `live_chain_audit` used an active instrumental master and an empty vocal path as a negative control. Four audible passes covered the same 1.5 s. Both controls and the temporary EQ bypass had 0 LU difference and 0 samples of lag. No candidate was flagged. The cursor, rack, mixer, solo count and file hash matched afterwards. This does not validate attribution on a populated vocal chain.
- A synthetic 3.4 kHz burst with a gain offset tested band, direction and timing. Separate tests cover a fixed gain with 2048 samples of latency, polarity, incoherence, a stale plan, unstable controls, a lost reply and a replaced slot. These exception paths used fixtures.

## Still open

The existing bridge and VST3 were left installed. The new bundle and edited device scripts have not been installed in that host. An actual delayed processor and multiple sample rates remain untested on the host. Neither audio-driver underrun counts nor long-run stability have been established. A fixture cannot establish ASIO reliability. The factory browser was enumerated locally. Switching a real preset, editing VST3 values, recording automation, destructive live tests, exporting a project and macOS validation remain separate tasks.

Проверки разделены по источнику сигнала. В настоящей DAW проверены чтение, две точки одного тракта с известным ослаблением и возврат трёх параметров. Компенсация ненулевой задержки проверена на стенде. Список дальнейших проверок приведён в [плане](../ROADMAP.md).
