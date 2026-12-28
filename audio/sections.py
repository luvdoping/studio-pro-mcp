"""Paired excerpts. Original sample peaks are inspected before matching."""
import numpy as np
import pyloudnorm as pyln
import soundfile as sf
from scipy import signal


def runs(mask):
    return np.flatnonzero(np.diff(np.r_[False, mask, False])).reshape(-1, 2)


def events(x, sr, offset):
    clipped = runs(np.max(np.abs(x), axis=1) >= 1.0)
    clips = [{"sample": int(i)+offset, "start": (i+offset)/sr, "end": (j+offset)/sr}
             for i, j in clipped[:200]]
    out = {"clipRuns": len(clipped), "clips": clips, "clipsTruncated": len(clipped)>200}
    if sr <= 20000:
        return dict(out, sibilance=None)
    # Candidate attacks in 20 ms frames, refined to the strongest HF sample.
    y = signal.sosfiltfilt(signal.butter(4, [5000,10000], fs=sr, btype="bandpass", output="sos"), x, axis=0)
    size = round(sr*.02)
    def energy(a):
        return np.add.reduceat(np.sum(a*a,axis=1), np.arange(0,len(a),size))
    hf = energy(y)
    rel = 10*np.log10((hf+1e-24)/(energy(x)+1e-24))
    power = 10*np.log10(hf/(2*size)+1e-24)
    spikes = runs((rel > -9) & (power > max(-50, np.median(power)+6)))
    hits = []
    for i, j in spikes[:100]:
        n = i*size + np.argmax(np.max(np.abs(y[i*size:j*size]),axis=1))
        hits.append({"start": (offset+i*size)/sr, "peak": (offset+n)/sr,
                     "end": (offset+min(len(x),j*size))/sr, "bandDbfs": round(float(max(power[i:j])),2)})
    return dict(out, sibilance=hits, candidateCount=len(spikes))


def dynamics(x, sr, bands, bandpass):
    result = {}
    for key, lo, hi in bands:
        if lo >= sr*.45:
            continue
        y = bandpass(x,sr,lo,hi)
        rms = np.sqrt(np.mean(y*y))
        peak = np.max(np.abs(y))
        result[key] = {"rmsDb": round(float(20*np.log10(max(rms,1e-12))),3),
                       "crestDb": round(float(20*np.log10(peak/rms)),3) if rms>1e-12 else None}
    low = bandpass(x,sr,0,120)
    power = np.mean(low**2)
    mono = np.mean(low.mean(axis=1)**2)
    den = np.sqrt(np.prod(np.mean(low**2,axis=0)))
    return {"bands":result, "low120":{"correlation":round(float(np.mean(low[:,0]*low[:,1])/den),5) if den>1e-16 else None,
            "monoLossDb":round(float(-10*np.log10(max(mono/power,1e-12))),3) if power>1e-16 else None}}


def excerpt(f,start,duration):
    sr = f.samplerate
    pos = round(start*sr)
    count = round(duration*sr)
    if start<0 or duration<.4 or pos+count>len(f)+1:
        raise ValueError("Section outside WAV or shorter than 400 ms")
    f.seek(pos)
    x = f.read(count,always_2d=True)[:,:2]
    if x.shape[1]==1:
        x = np.repeat(x,2,axis=1)
    if not np.all(np.isfinite(x)):
        raise ValueError("Non-finite WAV samples")
    level = pyln.Meter(sr).integrated_loudness(x)
    return x, level, events(x,sr,pos)


def report(path, reference, spec, segment, bands, bandpass):
    from contextlib import ExitStack
    with ExitStack() as stack:
        f = stack.enter_context(sf.SoundFile(path))
        ref = stack.enter_context(sf.SoundFile(reference)) if reference else None
        dur = len(f)/f.samplerate
        if ref and not spec:
            dur = min(dur,len(ref)/ref.samplerate)
        if segment<1:
            raise ValueError("segment must be >= 1")
        parts = spec or [dict(name=str(i+1),start=t,end=min(t+segment,dur))
                         for i,t in enumerate(np.arange(0,dur,segment)) if dur-t>=.4]
        if len(parts)>500:
            raise ValueError("Use longer segments or explicit sections")
        results = []
        for p in parts:
            t = p["start"]
            d = p["end"]-t
            a, la, ev = excerpt(f,t,d)
            item = dict(p, mix=dynamics(a,f.samplerate,bands,bandpass), events=ev)
            results.append(item)
            if not ref:
                continue
            b, lb, rev = excerpt(ref,p.get("referenceStart",t),d)
            item["referenceEvents"] = rev
            if not np.isfinite(la+lb):
                item["unmatched"] = "Silence or below LUFS gate"
                continue
            b *= 10**((la-lb)/20)
            item["referenceGainDb"] = round(float(la-lb),5)
            item["matchedLufs"] = round(float(la),3)
            item["reference"] = dynamics(b,ref.samplerate,bands,bandpass)
            delta = {}
            for k, values in item["mix"]["bands"].items():
                other = item["reference"]["bands"].get(k)
                if other:
                    delta[k] = {m:round(v-other[m],3) if v is not None and other[m] is not None else None
                                for m,v in values.items()}
            item["mixMinusReference"] = delta
        return results
