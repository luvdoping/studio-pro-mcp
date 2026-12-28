#!/usr/bin/env python3
"""Windows capture: record what's playing out of a WASAPI render device to a
32-bit float WAV, via loopback. The Windows counterpart to tap/s1tap.swift.

    capture_win.py --seconds <s> --out <file.wav> [--device <exact render endpoint ID>] [--rate <hz>]

Prints one JSON line matching s1tap:
    {"file","sampleRate","channels","frames","seconds","peakDb"}
Errors go to stderr as {"error": ...} with a non-zero exit.

Unlike the macOS process tap, this captures the *device* mix (everything the
chosen render endpoint plays), not one process. Two important limits:
  * An app using an **exclusive ASIO** driver (common for audio interfaces, e.g.
    a PreSonus "Studio USB") bypasses the Windows audio engine, so loopback
    records silence. Set Studio One's audio device to a Windows Audio (WASAPI)
    driver, or analyze a `live_bounce` instead.
  * Over Remote Desktop, the only endpoint is usually "Remote Audio".
A near-silent capture (very low peakDb) is the symptom of the first case.
"""
import argparse
import json
import sys

import numpy as np
import soundcard as sc
import soundfile as sf


def fail(msg):
    sys.stderr.write(json.dumps({"error": str(msg)}) + "\n")
    sys.exit(1)


def endpoints():
    return [m for m in sc.all_microphones(include_loopback=True)
            if getattr(m, 'isloopback', False)]


def pick_loopback(device):
    wanted = device or sc.default_speaker().id
    matches = [m for m in endpoints() if m.id == wanted]
    if len(matches) != 1:
        fail('Expected one WASAPI render loopback ID from --list')
    return matches[0]


def list_endpoints():
    loop = endpoints()
    try:
        default = sc.default_speaker().id
    except Exception:
        default = None
    print(json.dumps({'loopbackEndpoints': [{'id': m.id, 'name': m.name} for m in loop],
                      'defaultSpeaker': default}))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--list", action="store_true", help="print the loopback endpoints as JSON and exit")
    ap.add_argument("--seconds", type=float)
    ap.add_argument("--out")
    ap.add_argument("--device", default=None, help="exact render ID from --list")
    ap.add_argument("--rate", type=int, default=48000)
    ap.add_argument('--handshake', action='store_true')
    a = ap.parse_args()
    if a.rate not in (44100, 48000):
        fail('Expected 44100 or 48000')
    if a.list:
        list_endpoints()
        return
    if a.seconds is None or a.out is None:
        fail("--seconds and --out are required (or pass --list)")
    if not (0 < a.seconds <= 600):
        fail("--seconds must be > 0")

    mic = pick_loopback(a.device)
    rate = a.rate
    frames = int(round(a.seconds * rate))
    try:
        # channels=2: a stereo mixdown of the endpoint, matching the analyzer.
        with mic.recorder(samplerate=rate, channels=2, blocksize=2048) as rec:
            if a.handshake:
                # The stream must yield actual frames before play is requested.
                rec.record(numframes=1024)
                print('READY', flush=True)
                import threading
                started = threading.Event()
                def wait_play():
                    if sys.stdin.readline().strip() == 'PLAYING':
                        started.set()
                threading.Thread(target=wait_play, daemon=True).start()
                chunks = []
                while not started.is_set():
                    chunks.append(rec.record(numframes=1024))
                    if len(chunks) * 1024 > rate * 10:
                        fail('Transport acknowledgement timed out')
                lead = len(chunks) * 1024
                chunks.append(rec.record(numframes=frames))
                data = np.concatenate(chunks, axis=0)
            else:
                lead = 0
                data = rec.record(numframes=frames)
    except Exception as e:  # noqa: BLE001 - report any capture failure as JSON
        fail(f"capture failed on {mic.name!r}: {e}")

    data = np.asarray(data, dtype=np.float32)
    if data.ndim == 1:
        data = data[:, None]
    if data.shape[1] == 1:
        data = np.repeat(data, 2, axis=1)
    peak = float(np.max(np.abs(data))) if data.size else 0.0
    peak_db = round(20.0 * np.log10(peak), 2) if peak > 0 else -144.0
    # Mark before publishing audio, even when called outside Node.
    with open(a.out + ".source.json", "x", encoding="utf-8") as marker:
        json.dump({"verifiedDaw": False, "source": "windows-mix", "deviceId": mic.id}, marker)
    with open(a.out, "xb") as target:
        sf.write(target, data, rate, format="WAV", subtype="FLOAT")
    print(json.dumps({
        "file": a.out,
        "sampleRate": rate,
        "channels": int(data.shape[1]),
        "frames": int(data.shape[0]),
        "seconds": round(data.shape[0] / rate, 4),
        "peakDb": peak_db,
        "device": mic.name, "deviceId": mic.id, "preRollFrames": lead, "source": "windows-mix",
    }))


if __name__ == "__main__":
    main()
