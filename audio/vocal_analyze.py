"""Read-only vocal analysis DSP engine for Fender Studio Pro MCP (Wave 11).

Uses only numpy, scipy, soundfile, and Python stdlib.
Accepts one JSON payload via argv[1] (or stdin if argv[1] == '-') and prints one JSON object.
"""
import json
import math
import re
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy import ndimage, signal

NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
ENHARMONIC = {
    "DB": "C#",
    "EB": "D#",
    "GB": "F#",
    "AB": "G#",
    "BB": "A#",
    "CB": "B",
    "FB": "E",
    "E#": "F",
    "B#": "C",
}
SCALES = {
    "major": [0, 2, 4, 5, 7, 9, 11],
    "minor": [0, 2, 3, 5, 7, 8, 10],
}
PROFILES = [
    np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88], dtype=np.float64),
    np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17], dtype=np.float64),
]
EPS = 1e-12
DEFAULT_CHECKS = ["pitch", "dynamics", "resonances", "sibilance", "plosives", "breaths"]
ALL_CHECKS = DEFAULT_CHECKS + ["alignment"]


def db(val):
    return float(20.0 * np.log10(max(float(val), EPS)))


def midi_to_name(midi_num):
    m = int(round(midi_num))
    return f"{NAMES[m % 12]}{m // 12 - 1}"


def parse_key(raw):
    if not raw or not isinstance(raw, str):
        return None
    text = raw.strip()
    if not text or text.lower() == "chromatic":
        return None
    m = re.match(r"^([A-Ga-g][#bB]?)\s*(m|min|minor|maj|major)?$", text)
    if not m:
        raise ValueError(f"Unrecognized key signature: {raw!r} (examples: 'Dm', 'F# minor', 'Bb major')")
    root_raw = m.group(1).upper()
    root_raw = ENHARMONIC.get(root_raw, root_raw)
    if root_raw not in NAMES:
        raise ValueError(f"Unrecognized root note in key: {raw!r}")
    root_idx = NAMES.index(root_raw)
    mode_raw = (m.group(2) or "major").lower()
    mode = "minor" if mode_raw in ("m", "min", "minor") else "major"
    scale_pcs = sorted((root_idx + s) % 12 for s in SCALES[mode])
    return {
        "name": f"{NAMES[root_idx]} {'Minor' if mode == 'minor' else 'Major'}",
        "root": root_idx,
        "mode": mode,
        "scalePcs": scale_pcs,
        "scaleNames": [NAMES[pc] for pc in scale_pcs],
    }


def detect_key_from_midi(midi_vals):
    if len(midi_vals) < 12:
        return None
    pcs = np.mod(np.rint(midi_vals).astype(int), 12)
    hist = np.bincount(pcs, minlength=12).astype(np.float64)
    total = hist.sum()
    if total <= 0 or np.count_nonzero(hist > 0.04 * total) < 4:
        return None
    h = hist / total
    h_centered = h - h.mean()
    h_norm = np.linalg.norm(h_centered)
    if h_norm < EPS:
        return None
    best_score = -1e9
    best_root = 0
    best_mode = "minor"
    for mode_i, mode in enumerate(("major", "minor")):
        prof = PROFILES[mode_i]
        scale = SCALES[mode]
        for root in range(12):
            p = np.roll(prof, root)
            p = p - p.mean()
            p = p / (np.linalg.norm(p) + EPS)
            mask = np.zeros(12, dtype=np.float64)
            for s in scale:
                mask[(root + s) % 12] = 1.0
            score = 0.58 * float(np.dot(p, h_centered) / h_norm) + 0.42 * float(np.dot(mask, h))
            if score > best_score:
                best_score = score
                best_root = root
                best_mode = mode
    if best_score < 0.55:
        return None
    scale_pcs = sorted((best_root + s) % 12 for s in SCALES[best_mode])
    return {
        "name": f"{NAMES[best_root]} {'Minor' if best_mode == 'minor' else 'Major'}",
        "root": best_root,
        "mode": best_mode,
        "scalePcs": scale_pcs,
        "scaleNames": [NAMES[pc] for pc in scale_pcs],
    }


def load_mono(path, start_sec=0.0, end_sec=None, max_span=600.0):
    p = Path(path)
    if not p.exists():
        raise ValueError(f"Audio file not found: {path}")
    with sf.SoundFile(str(p)) as f:
        sr = int(f.samplerate)
        ch = int(f.channels)
        total_frames = len(f)
        if ch < 1 or ch > 2:
            raise ValueError(f"Expected mono or stereo WAV, got {ch} channels: {path}")
        if not (8000 <= sr <= 192000):
            raise ValueError(f"Unsupported sample rate {sr} Hz: {path}")
        total_sec = total_frames / sr
        s = max(0.0, float(start_sec or 0.0))
        e = total_sec if end_sec is None else min(total_sec, float(end_sec))
        if e <= s:
            raise ValueError(f"Empty audio slice [{s:.3f}, {e:.3f}] for {path} (duration {total_sec:.3f}s)")
        if e - s > max_span:
            raise ValueError(f"Requested span {e - s:.1f}s exceeds maximum {max_span:.0f}s")
        f.seek(int(round(s * sr)))
        n_frames = int(round((e - s) * sr))
        data = f.read(n_frames, dtype="float64", always_2d=True)
        if not np.isfinite(data).all():
            raise ValueError(f"Audio contains NaN/Inf samples: {path}")
        mono = data.mean(axis=1)
        return mono, sr, s, s + len(mono) / sr, total_sec


def frame_rms(x, win, hop):
    if len(x) < win:
        return np.array([], dtype=np.float64)
    n = 1 + (len(x) - win) // hop
    idx = np.arange(win)[None, :] + np.arange(n)[:, None] * hop
    frames = x[idx]
    return np.sqrt(np.mean(frames * frames, axis=1) + EPS)


def merge_boolean_runs(mask, hop_sec, win_sec, origin_sec, max_gap_sec, min_dur_sec, max_dur_sec=None):
    events = []
    n = len(mask)
    i = 0
    while i < n:
        if not mask[i]:
            i += 1
            continue
        start_i = i
        end_i = i
        while end_i + 1 < n and mask[end_i + 1]:
            end_i += 1
        i = end_i + 1
        st = origin_sec + start_i * hop_sec
        en = origin_sec + end_i * hop_sec + win_sec
        if events and st - events[-1][1] <= max_gap_sec:
            events[-1] = (events[-1][0], en, events[-1][2], end_i)
        else:
            events.append((st, en, start_i, end_i))
    out = []
    for st, en, si, ei in events:
        dur = en - st
        if dur < min_dur_sec:
            continue
        if max_dur_sec is not None and dur > max_dur_sec:
            continue
        out.append((st, en, si, ei))
    return out


def compute_active_mask(x, sr):
    win = max(1, int(round(0.025 * sr)))
    hop = max(1, int(round(0.010 * sr)))
    rms = frame_rms(x, win, hop)
    if len(rms) == 0:
        return np.array([], dtype=bool), rms, -120.0, win, hop
    rms_db = 20.0 * np.log10(np.maximum(rms, EPS))
    peak_db = float(np.percentile(rms_db, 95))
    thresh_db = max(-52.0, peak_db - 26.0)
    active = rms_db >= thresh_db
    return active, rms_db, thresh_db, win, hop


def sos_bandpass(x, sr, low, high, order=4):
    nyq = 0.5 * sr
    lo = max(10.0, low) / nyq
    hi = min(nyq * 0.96, high) / nyq
    if lo >= hi or lo >= 1.0:
        return np.zeros_like(x)
    sos = signal.butter(order, [lo, hi], btype="bandpass", output="sos")
    return signal.sosfiltfilt(sos, x)


def nearest_scale_midi(midi_val, scale_pcs):
    if not scale_pcs:
        return round(midi_val)
    pc_set = set(scale_pcs)
    base = int(math.floor(midi_val))
    best = None
    best_dist = 1e9
    for cand in range(base - 2, base + 4):
        if (cand % 12) in pc_set:
            dist = abs(cand - midi_val)
            if dist < best_dist:
                best_dist = dist
                best = cand
    return best if best is not None else round(midi_val)


def yin_pitch_frames(x, sr, fmin=75.0, fmax=900.0, win_sec=0.040, hop_sec=0.010):
    target_sr = 16000
    if sr > 24000:
        g = math.gcd(target_sr, sr)
        y = signal.resample_poly(x, target_sr // g, sr // g)
        ysr = target_sr
    else:
        y = x
        ysr = sr
    y = sos_bandpass(y, ysr, 65.0, min(1400.0, 0.42 * ysr), order=4)

    win = max(64, int(round(win_sec * ysr)))
    hop = max(32, int(round(hop_sec * ysr)))
    if len(y) < win:
        return np.array([]), np.array([]), np.array([]), hop / ysr, win / ysr

    tau_min = max(2, int(ysr / fmax))
    tau_max = min(win // 2 - 2, int(ysr / fmin))
    if tau_max <= tau_min + 2:
        return np.array([]), np.array([]), np.array([]), hop / ysr, win / ysr

    n_frames = 1 + (len(y) - win) // hop
    n_fft = 1 << int(math.ceil(math.log2(2 * win)))
    half = win // 2

    f0_out = np.zeros(n_frames, dtype=np.float64)
    conf_out = np.zeros(n_frames, dtype=np.float64)
    rms_db_out = np.full(n_frames, -120.0, dtype=np.float64)

    global_rms = np.sqrt(np.mean(y * y) + EPS)
    rms_floor_db = max(-50.0, db(global_rms) - 24.0)

    for i in range(n_frames):
        s = i * hop
        frame = y[s:s + win]
        r = math.sqrt(float(np.mean(frame * frame)) + EPS)
        rdb = db(r)
        rms_db_out[i] = rdb
        if rdb < rms_floor_db:
            continue

        # Standard YIN difference function over lag tau using FFT correlation
        f_a = np.fft.rfft(frame[:half], n=n_fft)
        f_b = np.fft.rfft(frame, n=n_fft)
        cross = np.fft.irfft(f_b * np.conj(f_a), n=n_fft)[:tau_max + 2]
        sq = frame * frame
        cs = np.concatenate(([0.0], np.cumsum(sq)))
        e0 = cs[half]
        e_lag = cs[half:half + tau_max + 2] - cs[:tau_max + 2]
        d = np.maximum(e0 + e_lag - 2.0 * cross, 0.0)
        d[0] = 0.0

        # Cumulative mean normalized difference
        cmnd = np.ones_like(d)
        running = np.cumsum(d[1:])
        lags = np.arange(1, len(d), dtype=np.float64)
        cmnd[1:] = d[1:] * lags / np.maximum(running, EPS)

        sub = cmnd[tau_min:tau_max + 1]
        best_tau = None
        below = np.where(sub < 0.18)[0]
        if len(below):
            idx = int(below[0])
            while idx + 1 < len(sub) and sub[idx + 1] < sub[idx]:
                idx += 1
            best_tau = tau_min + idx
        else:
            min_idx = int(np.argmin(sub))
            if sub[min_idx] < 0.24:
                best_tau = tau_min + min_idx

        if best_tau is None or best_tau <= 1 or best_tau >= len(cmnd) - 1:
            continue

        # Parabolic interpolation around best_tau
        alpha = cmnd[best_tau - 1]
        beta = cmnd[best_tau]
        gamma = cmnd[best_tau + 1]
        denom = alpha - 2.0 * beta + gamma
        shift = 0.5 * (alpha - gamma) / denom if abs(denom) > EPS else 0.0
        tau = best_tau + max(-0.5, min(0.5, shift))
        freq = ysr / tau
        if fmin <= freq <= fmax:
            f0_out[i] = freq
            conf_out[i] = max(0.0, 1.0 - float(beta))

    # Median filter voiced runs (size 3) to suppress isolated octave/glitch blips
    voiced = f0_out > 0
    if np.count_nonzero(voiced) >= 3:
        smoothed = f0_out.copy()
        i = 0
        while i < n_frames:
            if not voiced[i]:
                i += 1
                continue
            j = i
            while j < n_frames and voiced[j]:
                j += 1
            if j - i >= 3:
                smoothed[i:j] = ndimage.median_filter(f0_out[i:j], size=3, mode="nearest")
            i = j
        f0_out = smoothed

    return f0_out, conf_out, rms_db_out, hop / ysr, win / ysr


def analyze_pitch(x, sr, origin_sec, raw_key, max_events, cached_yin=None):
    if cached_yin is None:
        f0, conf, rms_db, hop_sec, win_sec = yin_pitch_frames(x, sr)
    else:
        f0, conf, rms_db, hop_sec, win_sec = cached_yin

    total_sec = len(x) / sr
    voiced_idx = np.where(f0 > 0)[0]
    if len(voiced_idx) == 0:
        return {
            "keyUsed": raw_key or "chromatic",
            "keySource": "provided" if raw_key else "none",
            "voicedSeconds": 0.0,
            "voicedRatio": 0.0,
            "medianAbsCents": None,
            "p95AbsCents": None,
            "meanSignedCents": None,
            "inTunePct": None,
            "inScalePct": None,
            "problemNotes": [],
            "problemNoteCount": 0,
        }

    midi_all = 69.0 + 12.0 * np.log2(f0[voiced_idx] / 440.0)
    parsed_key = parse_key(raw_key) if raw_key else None
    key_source = "provided" if parsed_key else "detected"
    if not parsed_key:
        parsed_key = detect_key_from_midi(midi_all)
        if not parsed_key:
            key_source = "chromatic"

    scale_pcs = parsed_key["scalePcs"] if parsed_key else None
    nearest_midi = np.rint(midi_all)
    cents_from_nearest = (midi_all - nearest_midi) * 100.0
    abs_cents = np.abs(cents_from_nearest)

    in_scale_pct = None
    if scale_pcs:
        pc_set = set(scale_pcs)
        in_scale = np.array([(int(m) % 12) in pc_set for m in nearest_midi], dtype=bool)
        in_scale_pct = round(float(np.mean(in_scale) * 100.0), 1)

    # Group contiguous voiced frames belonging to the same nearest semitone
    notes = []
    n = len(f0)
    i = 0
    while i < n:
        if f0[i] <= 0:
            i += 1
            continue
        cur_m = int(round(69.0 + 12.0 * math.log2(f0[i] / 440.0)))
        j = i + 1
        while j < n and f0[j] > 0:
            nm = int(round(69.0 + 12.0 * math.log2(f0[j] / 440.0)))
            if nm != cur_m:
                break
            j += 1
        dur = (j - i) * hop_sec
        if dur >= 0.10:
            seg_f0 = f0[i:j]
            med_hz = float(np.median(seg_f0))
            med_midi = 69.0 + 12.0 * math.log2(med_hz / 440.0)
            nearest = int(round(med_midi))
            cents_off = (med_midi - nearest) * 100.0
            out_of_scale = bool(scale_pcs and (nearest % 12) not in set(scale_pcs))
            target_midi = nearest_scale_midi(med_midi, scale_pcs) if out_of_scale else nearest
            if abs(cents_off) >= 22.0 or out_of_scale:
                notes.append({
                    "start": round(origin_sec + i * hop_sec, 3),
                    "end": round(origin_sec + j * hop_sec, 3),
                    "duration": round(dur, 3),
                    "medianHz": round(med_hz, 2),
                    "nearestNote": midi_to_name(nearest),
                    "targetNote": midi_to_name(target_midi),
                    "centsOff": round(float(cents_off), 1),
                    "outOfScale": out_of_scale,
                    "direction": "sharp" if cents_off > 0 else "flat",
                })
        i = j

    notes.sort(key=lambda e: (not e["outOfScale"], -abs(e["centsOff"]), e["start"]))
    trimmed = sorted(notes[:max_events], key=lambda e: e["start"])

    voiced_sec = len(voiced_idx) * hop_sec
    return {
        "keyUsed": parsed_key["name"] if parsed_key else "chromatic",
        "keySource": key_source,
        "scale": parsed_key["scaleNames"] if parsed_key else None,
        "voicedSeconds": round(float(voiced_sec), 3),
        "voicedRatio": round(float(voiced_sec / max(total_sec, EPS)), 3),
        "medianAbsCents": round(float(np.median(abs_cents)), 1),
        "p95AbsCents": round(float(np.percentile(abs_cents, 95)), 1),
        "meanSignedCents": round(float(np.mean(cents_from_nearest)), 1),
        "inTunePct": round(float(np.mean(abs_cents <= 20.0) * 100.0), 1),
        "inScalePct": in_scale_pct,
        "problemNoteCount": len(notes),
        "problemNotes": trimmed,
    }


def analyze_dynamics(x, sr, origin_sec, max_events):
    peak = float(np.max(np.abs(x)) + EPS)
    peak_db = db(peak)
    active, rms_db, thresh_db, win, hop = compute_active_mask(x, sr)
    hop_sec = hop / sr
    win_sec = win / sr
    if not active.any():
        return {
            "peakDb": round(peak_db, 2),
            "activeRmsDb": None,
            "crestFactorDb": None,
            "lraDb": None,
            "dynamicRangeDb": None,
            "overcompressed": False,
            "verdict": "silent",
            "phraseCount": 0,
            "eventCount": 0,
            "events": [],
        }

    # Active sample RMS from active mask
    active_rms_linear = np.sqrt(np.mean(10.0 ** (rms_db[active] / 10.0)) + EPS)
    active_rms_db = db(active_rms_linear)
    crest_db = peak_db - active_rms_db

    # 400 ms blocks for LRA proxy, 200 ms blocks for phrase dynamics
    w400 = max(1, int(round(0.400 * sr)))
    h100 = max(1, int(round(0.100 * sr)))
    b400 = frame_rms(x, w400, h100)
    b400_db = 20.0 * np.log10(np.maximum(b400, EPS)) if len(b400) else np.array([])
    b400_act = b400_db[b400_db >= max(-52.0, active_rms_db - 20.0)] if len(b400_db) else np.array([])
    lra_db = float(np.percentile(b400_act, 95) - np.percentile(b400_act, 10)) if len(b400_act) >= 4 else 0.0

    w200 = max(1, int(round(0.200 * sr)))
    h050 = max(1, int(round(0.050 * sr)))
    b200 = frame_rms(x, w200, h050)
    b200_db = 20.0 * np.log10(np.maximum(b200, EPS)) if len(b200) else np.array([])
    b200_act = b200_db[b200_db >= max(-52.0, active_rms_db - 20.0)] if len(b200_db) else np.array([])
    dyn_range_db = float(np.percentile(b200_act, 95) - np.percentile(b200_act, 5)) if len(b200_act) >= 4 else 0.0

    # Phrase-level segmentation and jump/drop detection
    phrases = merge_boolean_runs(active, hop_sec, win_sec, origin_sec, max_gap_sec=0.25, min_dur_sec=0.18)
    phrase_levels = []
    for st, en, si, ei in phrases:
        s0 = max(0, int(round((st - origin_sec) * sr)))
        s1 = min(len(x), int(round((en - origin_sec) * sr)))
        if s1 <= s0:
            continue
        p_rms_db = db(np.sqrt(np.mean(x[s0:s1] ** 2) + EPS))
        phrase_levels.append((st, en, p_rms_db))

    events = []
    if len(phrase_levels) >= 2:
        med_phrase_db = float(np.median([pl[2] for pl in phrase_levels]))
        for st, en, lvl in phrase_levels:
            delta = lvl - med_phrase_db
            if abs(delta) >= 4.5:
                events.append({
                    "start": round(st, 3),
                    "end": round(en, 3),
                    "duration": round(en - st, 3),
                    "levelDb": round(lvl, 2),
                    "deltaDb": round(delta, 2),
                    "type": "jump" if delta > 0 else "drop",
                    "suggestedClipGainDb": round(-delta, 1),
                })

    # Also scan 500 ms rolling active windows for internal phrase jumps/drops not already covered
    w500 = max(1, int(round(0.500 * sr)))
    h100 = max(1, int(round(0.100 * sr)))
    b500 = frame_rms(x, w500, h100)
    if len(b500) >= 3:
        b500_db = 20.0 * np.log10(np.maximum(b500, EPS))
        b500_act = b500_db >= max(-52.0, active_rms_db - 20.0)
        if b500_act.any():
            med_500 = float(np.median(b500_db[b500_act]))
            for kind, mask in (("jump", b500_act & (b500_db - med_500 >= 5.0)), ("drop", b500_act & (b500_db - med_500 <= -5.0))):
                runs = merge_boolean_runs(mask, h100 / sr, w500 / sr, origin_sec, max_gap_sec=0.20, min_dur_sec=0.25)
                for st, en, si, ei in runs:
                    overlaps = any(not (en <= e["start"] or st >= e["end"]) for e in events)
                    if overlaps:
                        continue
                    lvl = float(np.mean(b500_db[si:ei + 1]))
                    delta = lvl - med_500
                    events.append({
                        "start": round(st, 3),
                        "end": round(en, 3),
                        "duration": round(en - st, 3),
                        "levelDb": round(lvl, 2),
                        "deltaDb": round(delta, 2),
                        "type": kind,
                        "suggestedClipGainDb": round(-delta, 1),
                    })

    events.sort(key=lambda e: -abs(e["deltaDb"]))
    trimmed = sorted(events[:max_events], key=lambda e: e["start"])

    overcompressed = bool(crest_db < 8.5 or lra_db < 3.0)
    if overcompressed:
        verdict = "overcompressed"
    elif lra_db > 10.0 or crest_db > 18.0:
        verdict = "very_dynamic"
    else:
        verdict = "balanced"

    return {
        "peakDb": round(peak_db, 2),
        "activeRmsDb": round(active_rms_db, 2),
        "crestFactorDb": round(crest_db, 2),
        "lraDb": round(lra_db, 2),
        "dynamicRangeDb": round(dyn_range_db, 2),
        "overcompressed": overcompressed,
        "verdict": verdict,
        "phraseCount": len(phrase_levels),
        "eventCount": len(events),
        "events": trimmed,
    }


def analyze_resonances(x, sr, max_events):
    n_fft = 4096
    hop = 1024
    if len(x) < n_fft:
        return {"zones": {}, "peakCount": 0, "peaks": []}

    freqs, _, Z = signal.stft(x, fs=sr, window="hann", nperseg=n_fft, noverlap=n_fft - hop, boundary=None)
    mag = np.abs(Z)
    frame_energy = np.sqrt(np.mean(mag * mag, axis=0) + EPS)
    e_db = 20.0 * np.log10(np.maximum(frame_energy, EPS))
    thresh = max(float(np.percentile(e_db, 95)) - 22.0, -55.0)
    active_cols = e_db >= thresh
    if np.count_nonzero(active_cols) < 3:
        return {"zones": {}, "peakCount": 0, "peaks": []}

    mag_act = mag[:, active_cols]
    # Log-frequency grid: 96 bins/octave from 100 Hz to min(6000, 0.45*sr) Hz
    f_lo = 100.0
    f_hi = min(6000.0, 0.45 * sr)
    bins_per_oct = 96
    n_log = int(math.floor(math.log2(f_hi / f_lo) * bins_per_oct))
    log_freqs = f_lo * (2.0 ** (np.arange(n_log) / bins_per_oct))

    spec_db = 20.0 * np.log10(np.maximum(mag_act, EPS))
    # Interpolate each frame onto the log-frequency grid
    log_spec = np.empty((n_log, spec_db.shape[1]), dtype=np.float64)
    for col in range(spec_db.shape[1]):
        log_spec[:, col] = np.interp(log_freqs, freqs, spec_db[:, col])

    # Smooth wide spectral envelope (~2/3 octave = 65 bins on 96 bins/oct grid)
    # so Q=4..10 vocal resonances stand out accurately above the local formant floor.
    env = ndimage.median_filter(log_spec, size=(65, 1), mode="nearest")
    excess = log_spec - env

    mean_ex = np.mean(excess, axis=1)
    p75_ex = np.percentile(excess, 75, axis=1)
    presence = np.mean(excess >= 4.0, axis=1) * 100.0

    zones_def = [
        ("mud", 180.0, 400.0),
        ("nasal_box", 500.0, 1200.0),
        ("harshness", 2000.0, 4500.0),
    ]
    peaks_all = []
    zone_summary = {}

    for zone_name, z_lo, z_hi in zones_def:
        mask = (log_freqs >= z_lo) & (log_freqs <= z_hi)
        if not mask.any():
            continue
        z_curve = mean_ex[mask]
        z_pres = presence[mask]
        z_freqs = log_freqs[mask]
        zone_summary[zone_name] = {
            "rangeHz": [z_lo, z_hi],
            "maxExcessDb": round(float(np.max(z_curve)), 2),
            "peakFreqHz": round(float(z_freqs[int(np.argmax(z_curve))]), 1),
        }
        p_idx, _ = signal.find_peaks(z_curve, height=3.2, prominence=2.5, distance=max(4, bins_per_oct // 12))
        global_offsets = np.where(mask)[0]
        for li in p_idx:
            gi = int(global_offsets[li])
            ex_val = float(mean_ex[gi])
            pres_val = float(presence[gi])
            if not (pres_val >= 20.0 or (ex_val >= 5.5 and pres_val >= 12.0)):
                continue
            # Estimate -3 dB bandwidth directly on log-frequency curve
            peak_h = float(mean_ex[gi])
            half_h = peak_h - 3.0
            left = gi
            while left > 0 and mean_ex[left - 1] > half_h:
                left -= 1
            right = gi
            while right < n_log - 1 and mean_ex[right + 1] > half_h:
                right += 1
            bw_oct = max((right - left) / bins_per_oct, 1.0 / bins_per_oct)
            q_val = 1.0 / max(2.0 ** (bw_oct / 2.0) - 2.0 ** (-bw_oct / 2.0), EPS)
            q_val = max(1.0, min(18.0, q_val))
            peaks_all.append({
                "freqHz": round(float(log_freqs[gi]), 1),
                "zone": zone_name,
                "excessDb": round(ex_val, 2),
                "p75ExcessDb": round(float(p75_ex[gi]), 2),
                "estimatedQ": round(float(q_val), 2),
                "presencePct": round(pres_val, 1),
                "suggestedCutDb": round(-min(6.0, max(1.5, ex_val * 0.5)), 1),
            })

    peaks_all.sort(key=lambda p: -(p["excessDb"] * (0.5 + p["presencePct"] / 100.0)))
    return {
        "zones": zone_summary,
        "peakCount": len(peaks_all),
        "peaks": peaks_all[:max_events],
    }


def slice_peak_freq(x, sr, st, en, origin_sec, f_lo, f_hi):
    i0 = max(0, int(round((st - origin_sec) * sr)))
    i1 = min(len(x), int(round((en - origin_sec) * sr)))
    seg = x[i0:i1]
    if len(seg) < 16:
        return None
    n_fft = max(512, 1 << int(math.ceil(math.log2(len(seg)))))
    win = np.hanning(len(seg))
    spec = np.abs(np.fft.rfft(seg * win, n=n_fft))
    freqs = np.fft.rfftfreq(n_fft, 1.0 / sr)
    mask = (freqs >= f_lo) & (freqs <= f_hi)
    if not mask.any():
        return None
    idx = int(np.argmax(spec[mask]))
    return round(float(freqs[mask][idx]), 1)


def analyze_sibilance(x, sr, origin_sec, max_events):
    nyq = 0.5 * sr
    hi = min(10000.0, 0.90 * nyq)
    if hi <= 5200.0:
        return {"count": 0, "medianPeakFreqHz": None, "maxExcessDb": None, "suggestedDeEsserBandHz": None, "events": []}

    body = sos_bandpass(x, sr, 200.0, 2000.0, order=4)
    sib = sos_bandpass(x, sr, 5000.0, hi, order=4)
    win = max(1, int(round(0.020 * sr)))
    hop = max(1, int(round(0.005 * sr)))
    body_rms = frame_rms(body, win, hop)
    sib_rms = frame_rms(sib, win, hop)
    if len(sib_rms) == 0:
        return {"count": 0, "medianPeakFreqHz": None, "maxExcessDb": None, "suggestedDeEsserBandHz": None, "events": []}

    body_db = 20.0 * np.log10(np.maximum(body_rms, EPS))
    sib_db = 20.0 * np.log10(np.maximum(sib_rms, EPS))
    active_sib = sib_db[sib_db > -55.0]
    baseline_sib = float(np.median(active_sib)) if len(active_sib) else -60.0

    ratio = sib_db - body_db
    over_base = sib_db - baseline_sib
    mask = (sib_db > -45.0) & ((ratio > -4.0) | (over_base > 7.5))
    runs = merge_boolean_runs(mask, hop / sr, win / sr, origin_sec, max_gap_sec=0.030, min_dur_sec=0.020, max_dur_sec=0.80)

    events = []
    for st, en, si, ei in runs:
        peak_ratio = float(np.max(ratio[si:ei + 1]))
        peak_base = float(np.max(over_base[si:ei + 1]))
        peak_sib = float(np.max(sib_db[si:ei + 1]))
        pfreq = slice_peak_freq(x, sr, st, en, origin_sec, 5000.0, hi)
        events.append({
            "start": round(st, 3),
            "end": round(en, 3),
            "duration": round(en - st, 3),
            "peakFreqHz": pfreq,
            "sibDb": round(peak_sib, 2),
            "excessOverBodyDb": round(peak_ratio, 2),
            "excessOverBaselineDb": round(peak_base, 2),
        })

    events.sort(key=lambda e: -(max(e["excessOverBodyDb"] + 4.0, e["excessOverBaselineDb"] - 4.0)))
    med_freq = round(float(np.median([e["peakFreqHz"] for e in events if e["peakFreqHz"]])), 1) if any(e["peakFreqHz"] for e in events) else None
    max_ex = round(float(max(e["excessOverBodyDb"] for e in events)), 2) if events else None
    band = [max(4500, int(round(med_freq - 1200))), min(11000, int(round(med_freq + 1200)))] if med_freq else None
    return {
        "count": len(events),
        "medianPeakFreqHz": med_freq,
        "maxExcessDb": max_ex,
        "suggestedDeEsserBandHz": band,
        "events": sorted(events[:max_events], key=lambda e: e["start"]),
    }


def analyze_plosives(x, sr, origin_sec, max_events):
    sub = sos_bandpass(x, sr, 20.0, 140.0, order=4)
    mid = sos_bandpass(x, sr, 200.0, 2500.0, order=4)
    win = max(1, int(round(0.015 * sr)))
    hop = max(1, int(round(0.005 * sr)))
    sub_rms = frame_rms(sub, win, hop)
    mid_rms = frame_rms(mid, win, hop)
    if len(sub_rms) < 10:
        return {"count": 0, "maxExcessDb": None, "suggestedHpfHz": None, "events": []}

    sub_db = 20.0 * np.log10(np.maximum(sub_rms, EPS))
    mid_db = 20.0 * np.log10(np.maximum(mid_rms, EPS))
    act_sub = sub_db[sub_db > -55.0]
    med_sub = float(np.median(act_sub)) if len(act_sub) else -60.0

    # Sharp onset rise over preceding 40 ms (8 hops of 5 ms)
    prev_k = max(1, int(round(0.040 / (hop / sr))))
    onset_rise = np.zeros_like(sub_db)
    for i in range(prev_k, len(sub_db)):
        onset_rise[i] = sub_db[i] - float(np.min(sub_db[i - prev_k:i]))

    mask = (sub_db > -40.0) & (sub_db > med_sub + 7.0) & ((sub_db - mid_db) > -3.0)
    runs = merge_boolean_runs(mask, hop / sr, win / sr, origin_sec, max_gap_sec=0.035, min_dur_sec=0.015, max_dur_sec=0.35)

    events = []
    for st, en, si, ei in runs:
        peak_rise = float(np.max(onset_rise[si:min(len(onset_rise), ei + 1)]))
        if peak_rise < 6.0:
            continue
        peak_sub = float(np.max(sub_db[si:ei + 1]))
        excess = peak_sub - med_sub
        pfreq = slice_peak_freq(x, sr, st, en, origin_sec, 20.0, 150.0)
        events.append({
            "start": round(st, 3),
            "end": round(en, 3),
            "duration": round(en - st, 3),
            "peakFreqHz": pfreq,
            "subDb": round(peak_sub, 2),
            "excessDb": round(excess, 2),
            "onsetRiseDb": round(peak_rise, 2),
        })

    events.sort(key=lambda e: -e["excessDb"])
    max_ex = round(float(events[0]["excessDb"]), 2) if events else None
    hpf = 95 if events else None
    return {
        "count": len(events),
        "maxExcessDb": max_ex,
        "suggestedHpfHz": hpf,
        "events": sorted(events[:max_events], key=lambda e: e["start"]),
    }


def analyze_breaths(x, sr, origin_sec, max_events, cached_yin=None):
    active, act_rms_db, _, win, hop = compute_active_mask(x, sr)
    if len(act_rms_db) == 0 or not active.any():
        return {"count": 0, "beforePhraseCount": 0, "medianRelDb": None, "events": []}

    hop_sec = hop / sr
    win_sec = win / sr
    vocal_rms_db = db(np.sqrt(np.mean(10.0 ** (act_rms_db[active] / 10.0)) + EPS))

    if cached_yin is None:
        f0, _, _, y_hop_sec, _ = yin_pitch_frames(x, sr)
    else:
        f0, _, _, y_hop_sec, _ = cached_yin

    sub_sig = sos_bandpass(x, sr, 20.0, 150.0, order=3)
    hi_sig = sos_bandpass(x, sr, 800.0, min(6000.0, 0.45 * sr), order=3)
    sub_rms = frame_rms(sub_sig, win, hop)
    hi_rms = frame_rms(hi_sig, win, hop)
    n = min(len(act_rms_db), len(sub_rms), len(hi_rms))
    if n < 2:
        return {"count": 0, "beforePhraseCount": 0, "medianRelDb": None, "events": []}

    low_bound = max(-52.0, vocal_rms_db - 32.0)
    high_bound = vocal_rms_db - 3.0

    # Lag bounds for harmonicity autocorrelation (75..900 Hz)
    lag_lo = max(2, int(sr / 900.0))
    lag_hi = min(win - 2, int(sr / 75.0))
    n_fft = 1 << int(math.ceil(math.log2(2 * win)))
    hann = np.hanning(win)

    breath_mask = np.zeros(n, dtype=bool)
    for i in range(n):
        rdb = float(act_rms_db[i])
        if not (low_bound <= rdb <= high_bound):
            continue
        if db(sub_rms[i]) >= db(hi_rms[i]) + 3.0:
            continue
        seg = x[i * hop:i * hop + win]
        if len(seg) < win:
            continue
        zcr = float(np.mean(np.abs(np.diff(np.signbit(seg)))))
        if zcr < 0.06:
            continue
        spec = np.abs(np.fft.rfft(seg * hann, n=n_fft)) + EPS
        pow_s = spec * spec
        flatness = float(np.exp(np.mean(np.log(pow_s))) / np.mean(pow_s))
        if flatness < 0.08:
            continue
        # Normalized autocorrelation peak
        ac = np.fft.irfft(pow_s, n=n_fft)[:win]
        ac0 = float(ac[0])
        if ac0 <= EPS:
            continue
        harm = float(np.max(ac[lag_lo:lag_hi]) / ac0) if lag_hi > lag_lo else 0.0
        if harm >= 0.50:
            continue
        breath_mask[i] = True

    runs = merge_boolean_runs(breath_mask, hop_sec, win_sec, origin_sec, max_gap_sec=0.040, min_dur_sec=0.080, max_dur_sec=1.20)
    voiced_times = (np.where(f0 > 0)[0] * y_hop_sec + origin_sec) if len(f0) else np.array([])

    events = []
    for st, en, si, ei in runs:
        i0 = max(0, int(round((st - origin_sec) * sr)))
        i1 = min(len(x), int(round((en - origin_sec) * sr)))
        lvl = db(np.sqrt(np.mean(x[i0:i1] ** 2) + EPS)) if i1 > i0 else float(np.mean(act_rms_db[si:ei + 1]))
        rel = lvl - vocal_rms_db
        before_phrase = bool(len(voiced_times) and np.any((voiced_times >= en) & (voiced_times <= en + 0.55)))
        events.append({
            "start": round(st, 3),
            "end": round(en, 3),
            "duration": round(en - st, 3),
            "levelDb": round(lvl, 2),
            "relToVocalDb": round(rel, 2),
            "beforePhrase": before_phrase,
        })

    med_rel = round(float(np.median([e["relToVocalDb"] for e in events])), 2) if events else None
    before_count = sum(1 for e in events if e["beforePhrase"])
    events_sorted = sorted(events, key=lambda e: (not e["beforePhrase"], -e["relToVocalDb"]))
    return {
        "count": len(events),
        "beforePhraseCount": before_count,
        "medianRelDb": med_rel,
        "events": sorted(events_sorted[:max_events], key=lambda e: e["start"]),
    }


def build_alignment_envelope(x, sr, env_sr=1000):
    bp = sos_bandpass(x, sr, 200.0, min(4000.0, 0.45 * sr), order=3)
    # 1 ms hop RMS envelope smoothed slightly for crisp onset correlation
    hop = max(1, int(round(sr / env_sr)))
    win = max(hop, int(round(0.008 * sr)))
    if len(bp) < win:
        return np.array([], dtype=np.float64), np.array([], dtype=np.float64)
    n = 1 + (len(bp) - win) // hop
    # Fast squared cumulative sum for sliding RMS
    sq = np.concatenate(([0.0], np.cumsum(bp * bp)))
    starts = np.arange(n) * hop
    rms = np.sqrt(np.maximum((sq[starts + win] - sq[starts]) / win, EPS))
    flux = np.maximum(np.diff(rms, prepend=rms[0]), 0.0)
    # Smooth flux mildly (3 ms) to tolerate minor vocal pitch differences between doubles
    k = np.hanning(5)
    k /= k.sum()
    flux_s = np.convolve(flux, k, mode="same")
    return rms, flux_s


def analyze_alignment(lead_x, lead_sr, origin_sec, doubles, max_events):
    env_sr = 1000
    max_lag = 120  # +-120 ms
    win_len = 1000  # 1.0 s window
    hop_len = 500   # 0.5 s hop

    lead_rms, lead_flux = build_alignment_envelope(lead_x, lead_sr, env_sr=env_sr)
    results = []

    for dbl in doubles:
        name = dbl.get("name") or Path(dbl["file"]).name
        dpath = dbl["file"]
        d_offset = float(dbl.get("offsetSec") or 0.0)
        dbl_x, dbl_sr, _, _, _ = load_mono(dpath, start_sec=max(0.0, origin_sec + d_offset), end_sec=origin_sec + d_offset + len(lead_x) / lead_sr)
        if dbl_sr != lead_sr:
            g = math.gcd(lead_sr, dbl_sr)
            dbl_x = signal.resample_poly(dbl_x, lead_sr // g, dbl_sr // g)
        # Pad or trim double to match lead length
        if len(dbl_x) < len(lead_x):
            dbl_x = np.pad(dbl_x, (0, len(lead_x) - len(dbl_x)))
        else:
            dbl_x = dbl_x[:len(lead_x)]

        dbl_rms, dbl_flux = build_alignment_envelope(dbl_x, lead_sr, env_sr=env_sr)
        n = min(len(lead_rms), len(dbl_rms))
        if n < win_len:
            results.append({
                "name": name,
                "file": dpath,
                "windowsAnalyzed": 0,
                "medianOffsetMs": None,
                "meanOffsetMs": None,
                "maxAbsOffsetMs": None,
                "direction": "insufficient",
                "outOfSyncCount": 0,
                "outOfSyncEvents": [],
            })
            continue

        offsets = []
        out_events = []
        for s in range(0, n - win_len + 1, hop_len):
            e = s + win_len
            lr = lead_rms[s:e]
            dr = dbl_rms[s:e]
            if db(np.sqrt(np.mean(lr * lr) + EPS)) < -42.0 or db(np.sqrt(np.mean(dr * dr) + EPS)) < -42.0:
                continue
            lf = lead_flux[s:e]
            df = dbl_flux[s:e]
            # Combine normalized amplitude + onset flux for robust lead/double matching
            l_sig = 0.65 * (lf - lf.mean()) / (lf.std() + EPS) + 0.35 * (lr - lr.mean()) / (lr.std() + EPS)
            d_sig = 0.65 * (df - df.mean()) / (df.std() + EPS) + 0.35 * (dr - dr.mean()) / (dr.std() + EPS)

            # correlate(d_sig, l_sig): peak at +lag means double lags lead by +lag ms ("late")
            corr_full = signal.correlate(d_sig, l_sig, mode="full")
            center = win_len - 1
            seg = corr_full[center - max_lag:center + max_lag + 1]
            # Normalize by overlapping norms
            denom = math.sqrt(float(np.sum(l_sig * l_sig) * np.sum(d_sig * d_sig)) + EPS)
            norm_corr = seg / denom
            peak_i = int(np.argmax(norm_corr))
            peak_val = float(norm_corr[peak_i])
            if peak_val < 0.35:
                continue
            lag = float(peak_i - max_lag)
            if 0 < peak_i < len(norm_corr) - 1:
                a, b, c = norm_corr[peak_i - 1], norm_corr[peak_i], norm_corr[peak_i + 1]
                den = a - 2.0 * b + c
                if abs(den) > EPS:
                    lag += max(-0.5, min(0.5, 0.5 * (a - c) / den))

            offsets.append(lag)
            if abs(lag) > 20.0:
                out_events.append({
                    "start": round(origin_sec + s / env_sr, 3),
                    "end": round(origin_sec + e / env_sr, 3),
                    "offsetMs": round(lag, 1),
                    "direction": "late" if lag > 0 else "early",
                    "correlation": round(peak_val, 3),
                })

        if not offsets:
            results.append({
                "name": name,
                "file": dpath,
                "windowsAnalyzed": 0,
                "medianOffsetMs": None,
                "meanOffsetMs": None,
                "maxAbsOffsetMs": None,
                "direction": "insufficient",
                "outOfSyncCount": 0,
                "outOfSyncEvents": [],
            })
            continue

        arr = np.array(offsets, dtype=np.float64)
        med = float(np.median(arr))
        mean = float(np.mean(arr))
        max_abs = float(np.max(np.abs(arr)))
        direction = "aligned" if abs(med) <= 5.0 else ("late" if med > 0 else "early")
        out_events.sort(key=lambda ev: -abs(ev["offsetMs"]))
        results.append({
            "name": name,
            "file": dpath,
            "windowsAnalyzed": len(offsets),
            "medianOffsetMs": round(med, 1),
            "meanOffsetMs": round(mean, 1),
            "maxAbsOffsetMs": round(max_abs, 1),
            "direction": direction,
            "outOfSyncCount": len(out_events),
            "outOfSyncEvents": sorted(out_events[:max_events], key=lambda ev: ev["start"]),
        })

    return {"doubles": results}


def build_recommendations(result):
    recs = []
    pitch = result.get("pitch")
    if pitch and pitch.get("problemNoteCount", 0) > 0:
        out_scale = sum(1 for n in pitch["problemNotes"] if n.get("outOfScale"))
        recs.append(
            f"Pitch ({pitch['keyUsed']}): median |cents|={pitch['medianAbsCents']}c, "
            f"in-tune={pitch['inTunePct']}%, {pitch['problemNoteCount']} problematic notes "
            f"({out_scale} out-of-scale in preview) — apply subtle pitch correction starting from the listed timestamps."
        )

    dyn = result.get("dynamics")
    if dyn:
        if dyn.get("overcompressed"):
            recs.append(
                f"Dynamics: vocal appears overcompressed (crest={dyn['crestFactorDb']} dB, LRA={dyn['lraDb']} LU) — "
                "back off compressor threshold/ratio by 2-4 dB before adding more limiting."
            )
        elif dyn.get("eventCount", 0) > 0:
            top = max(dyn["events"], key=lambda e: abs(e["deltaDb"]))
            recs.append(
                f"Dynamics: {dyn['eventCount']} jump/drop points (>=4.5 dB); largest {top['deltaDb']:+.1f} dB "
                f"at {top['start']:.2f}-{top['end']:.2f}s — apply ~{top['suggestedClipGainDb']:+.1f} dB clip gain before compression."
            )

    res = result.get("resonances")
    if res and res.get("peaks"):
        for p in res["peaks"][:3]:
            recs.append(
                f"EQ ({p['zone']}): persistent peak at {p['freqHz']:.0f} Hz "
                f"(+{p['excessDb']:.1f} dB, Q~{p['estimatedQ']:.1f}, {p['presencePct']:.0f}% time) — "
                f"dynamic EQ cut {p['suggestedCutDb']:+.1f} dB."
            )

    sib = result.get("sibilance")
    if sib and sib.get("count", 0) > 0 and sib.get("suggestedDeEsserBandHz"):
        lo, hi = sib["suggestedDeEsserBandHz"]
        recs.append(
            f"De-Esser: {sib['count']} sibilant bursts (median {sib['medianPeakFreqHz']:.0f} Hz, "
            f"max excess {sib['maxExcessDb']:+.1f} dB) — center band at {lo}-{hi} Hz."
        )

    plo = result.get("plosives")
    if plo and plo.get("count", 0) > 0:
        recs.append(
            f"HPF/Plosives: {plo['count']} low-end air hits (<140 Hz, max +{plo['maxExcessDb']:.1f} dB) — "
            f"engage HPF ~{plo['suggestedHpfHz']} Hz (12-18 dB/oct) or attenuate listed onset spots."
        )

    br = result.get("breaths")
    if br and br.get("beforePhraseCount", 0) > 0:
        recs.append(
            f"Breaths: {br['count']} breaths detected ({br['beforePhraseCount']} before phrases, "
            f"median {br['medianRelDb']:.1f} dB vs vocal) — trim or clip-gain loud breaths by -6 to -12 dB."
        )

    aln = result.get("alignment")
    if aln and aln.get("doubles"):
        for d in aln["doubles"]:
            if d.get("medianOffsetMs") is not None and abs(d["medianOffsetMs"]) > 10.0:
                recs.append(
                    f"Alignment ({d['name']}): median offset {d['medianOffsetMs']:+.1f} ms ({d['direction']}), "
                    f"{d['outOfSyncCount']} windows >20 ms — nudge double {-d['medianOffsetMs']:+.1f} ms to lock to lead."
                )

    return recs


def main():
    if len(sys.argv) < 2:
        raise ValueError("Missing JSON argument")
    raw_arg = sys.stdin.read() if sys.argv[1] == "-" else sys.argv[1]
    job = json.loads(raw_arg)

    lead_file = job.get("file")
    if not lead_file:
        raise ValueError("file is required")
    start_sec = float(job.get("from") or 0.0)
    end_sec = float(job["to"]) if job.get("to") is not None else None
    max_events = max(1, min(100, int(job.get("maxEvents") or 20)))
    doubles = job.get("doubles") or []
    requested = job.get("checks")
    checks = list(requested) if requested else list(DEFAULT_CHECKS)
    if doubles and "alignment" not in checks:
        checks.append("alignment")
    invalid = [c for c in checks if c not in ALL_CHECKS]
    if invalid:
        raise ValueError(f"Unknown checks: {', '.join(invalid)}")

    x, sr, actual_start, actual_end, total_sec = load_mono(lead_file, start_sec=start_sec, end_sec=end_sec)

    cached_yin = None
    if "pitch" in checks or "breaths" in checks:
        cached_yin = yin_pitch_frames(x, sr)

    out = {
        "file": str(lead_file),
        "sampleRate": sr,
        "durationSeconds": round(total_sec, 3),
        "analyzedRange": {
            "from": round(actual_start, 3),
            "to": round(actual_end, 3),
            "seconds": round(actual_end - actual_start, 3),
        },
        "checks": checks,
    }

    if "pitch" in checks:
        out["pitch"] = analyze_pitch(x, sr, actual_start, job.get("key"), max_events, cached_yin=cached_yin)
    if "dynamics" in checks:
        out["dynamics"] = analyze_dynamics(x, sr, actual_start, max_events)
    if "resonances" in checks:
        out["resonances"] = analyze_resonances(x, sr, max_events)
    if "sibilance" in checks:
        out["sibilance"] = analyze_sibilance(x, sr, actual_start, max_events)
    if "plosives" in checks:
        out["plosives"] = analyze_plosives(x, sr, actual_start, max_events)
    if "breaths" in checks:
        out["breaths"] = analyze_breaths(x, sr, actual_start, max_events, cached_yin=cached_yin)
    if "alignment" in checks:
        out["alignment"] = analyze_alignment(x, sr, actual_start, doubles, max_events)

    out["recommendations"] = build_recommendations(out)
    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        sys.exit(1)
