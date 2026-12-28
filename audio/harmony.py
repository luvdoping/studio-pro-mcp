"""Offline harmonic estimates. Time coordinates are seconds from file origin."""
import json
import sys
from pathlib import Path
import numpy as np
import soundfile as sf
from scipy import signal

NAMES = "C C# D D# E F F# G G# A A# B".split()
SCALES = [[0,2,4,5,7,9,11], [0,2,3,5,7,8,10]]
PROFILES = [[6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88],
            [6.33,2.68,3.52,5.38,2.60,3.53,2.54,4.75,3.98,2.69,3.34,3.17]]
KEYS = [(i,m) for m in range(2) for i in range(12)]
MASK = np.array([np.roll(np.isin(range(12), SCALES[m]),i) for i,m in KEYS])
TRIADS = np.array([np.roll(np.isin(range(12),[0,4-m,7]),i) for i,m in KEYS])
P = np.array([np.roll(PROFILES[m],i) for i,m in KEYS])
P -= P.mean(axis=1,keepdims=True)
P /= np.linalg.norm(P,axis=1,keepdims=True)


def keyname(k):
    i,m = KEYS[k]
    return NAMES[i] + (" Minor" if m else " Major")


def identify(c):
    h = c.sum(axis=0)
    h /= h.sum()+1e-12
    if sum(h>.035)<3 or h.max()>.82 or np.std(h)<.018:
        return dict(key=None, confidence="insufficient")
    scores = .58*(P@h)/np.linalg.norm(h-h.mean()) + .42*(MASK@h)
    a,b,d = np.argsort(-scores)[:3]
    gap = scores[a]-scores[b]
    level = "low" if gap<.045 or scores[a]<.68 or sum(h>.035)<4 or np.count_nonzero(c.sum(axis=1))<80 else (
        "high" if gap>.13 and scores[a]>.83 and len(c)>=150 else "medium")
    return dict(key=keyname(a), confidence=level,
                candidates=[dict(key=keyname(k), score=round(float(scores[k]),3)) for k in (a,b,d)],
                scale=[NAMES[(a+s)%12] for s in SCALES[a//12]])


def measure(path,start,duration):
    # Keep channels separate through the FFT to preserve wide/anti-phase synths.
    with sf.SoundFile(path) as f:
        sr = f.samplerate
        if f.channels>2 or not 8000<=sr<=192000:
            raise ValueError("Expected mono/stereo 8-192 kHz")
        f.seek(round(start*sr))
        frames, attacks = [], []
        previous = np.zeros(257)
        for block in f.blocks(blocksize=sr*10, overlap=sr//2, frames=round(duration*sr),
                              dtype="float32", always_2d=True):
            x = signal.resample_poly(block,8000,sr,axis=0)
            if not np.isfinite(x).all():
                raise ValueError("Invalid samples")
            last = len(block)<sr*10 or f.tell()>=min(len(f),round((start+duration)*sr))
            count = round(len(x)/800) if last else 95
            # First 0.2s of overlap belongs to the previous block.
            first = not frames
            if first:
                x = np.pad(x,((1600,0),(0,0)))
                if not last:
                    count += 2
            elif last:
                count -= 2
            x = np.pad(x,((0,4500),(0,0)))
            for t in range(count*5):
                s = t*160
                amp = abs(np.fft.rfft(x[s+1600:s+2112]*np.hanning(512)[:,None],axis=0)).mean(axis=1)
                attacks.append(np.maximum(amp-previous,0).sum())
                previous = amp
                if t%5:
                    continue
                spec = abs(np.fft.rfft(x[s:s+4000]*np.hanning(4000)[:,None],16384,axis=0)).mean(axis=1)
                peaks = signal.find_peaks(spec,height=max(.005,spec.max()*.055))[0]
                peaks = peaks[(peaks>=51)&(peaks<3300)]
                p = peaks[np.argsort(-spec[peaks])[:14]]
                l,v,r = np.log(spec[np.array([p-1,p,p+1])]+1e-12)
                freq = (p+.5*(l-r)/(l-2*v+r-1e-12))*8000/16384
                frames.append((69+12*np.log2(freq/440),spec[p]))
            if last:
                break
    if len(frames)<5:
        raise ValueError("Need at least half a second")
    return frames,np.array(attacks)


def tempo(x):
    x = x-x.mean()
    ac = signal.correlate(x,x)[len(x)-1:]
    if len(x)<300 or ac[0]<=0:
        return None
    peaks = signal.find_peaks(ac,height=ac[0]*.15)[0]
    peaks = peaks[(peaks>=15)&(peaks<=50)]
    if not len(peaks):
        return None
    def period(j):
        a,b,c = ac[j-1:j+2]
        return float(j + .5*(a-c)/(a-2*b+c))

    def candidate(i):
        # A single 20 ms onset bin can move the estimate by several BPM.
        # Fit repeated peaks, keeping the coarse lag if they disagree.
        coarse = period(i)
        repeats = []
        for k in range(2, 13):
            center = round(k*coarse)
            radius = min(int(i//4), 1+k//3)
            if center+radius >= len(ac)-1 or center > len(ac)*.6:
                break
            j = center-radius + np.argmax(ac[center-radius:center+radius+1])
            if ac[j] > max(ac[0]*.12, ac[j-1], ac[j+1]):
                repeats.append((k, period(j)/k))
        support = [(k,p) for k,p in repeats if k>=4]
        matched = 0
        if len(support)>=3:
            median = float(np.median([p for k,p in support]))
            agreement = [(k,p) for k,p in support if abs(p-median)*k<=.75]
            if len(agreement)>=max(3,len(support)*.7) and abs(median-coarse)<.6:
                coarse = sum(k*k*p for k,p in agreement)/sum(k*k for k,p in agreement)
                matched = len(agreement)
        # Repeated accents at multiples of a beat help distinguish a
        # dotted pulse from the quarter-note grid. Keep alternatives visible.
        score, weight = 0., 0.
        for mult, w in [(1,1.),(2,.8),(4,1.4),(8,.7)]:
            j=round(mult*coarse)
            if j>len(ac)*.6:
                continue
            score += w*max(0., float(ac[j-1:j+2].max()/ac[0]))
            weight += w
        return dict(bpm=round(3000/coarse,1), score=round(score/weight,4),
                    refined=bool(matched), supportingLags=matched)

    ranked = sorted((candidate(p) for p in peaks), key=lambda r:-r['score'])
    best = ranked[0]
    bpm = best['bpm']
    return dict(**best, half=bpm/2, double=bpm*2, candidates=ranked[:4],
                ambiguous=len(ranked)>1 and best['score']-ranked[1]['score']<.06)


def features(frames,role):
    # Circular mean handles pitches on opposite sides of the semitone boundary.
    limit = max((w.max(initial=0) for _,w in frames))*.015
    vectors = []
    for notes,w in frames:
        valid = (w>limit)&(notes<84)
        if valid.any():
            vectors.append(np.average(np.exp(2j*np.pi*notes[valid]),weights=w[valid]))
    z = np.mean(vectors) if vectors else 0
    shift = float(np.angle(z)/(2*np.pi)) if abs(z)>.42 and len(vectors)>=5 else None
    tuning = dict(cents=None, a4Hz=None, concentration=round(float(abs(z)),3))
    if shift is not None:
        tuning.update(cents=round(shift*100,2),a4Hz=round(440*2**(shift/12),2))
    chroma = np.zeros((len(frames),12))
    line = []
    for i,(notes,w) in enumerate(frames):
        n = notes-(shift or 0)
        pitches = np.rint(n).astype(int)
        good = (abs(n-pitches)<.4)&(w>limit)
        h = np.bincount(pitches[good]%12,weights=w[good]**.66,minlength=12)
        chroma[i] = h/(h.sum()+1e-12)
        if role in ("mix","bass"):
            good &= pitches<=47
        idx = np.flatnonzero(good)
        line.append(int(pitches[idx[0]]) if len(idx) else None)
    return chroma,line,tuning


def events(labels,start,minimum):
    out = []
    i = 0
    while i<len(labels):
        j = i+1
        while j<len(labels) and labels[j]==labels[i]:
            j += 1
        if labels[i] is not None and j-i>=minimum:
            out.append(dict(start=round(start+i/10,3),end=round(start+j/10,3),value=labels[i]))
        i = j
    return out


def chords(c,start):
    labels = []
    for i in range(0,len(c),5):
        h = c[i:i+5].sum(axis=0)
        h /= h.sum()+1e-12
        k = int(np.argmax(TRIADS@h))
        valid = h[TRIADS[k]].min()>.07 and h[TRIADS[k]].sum()>.65
        labels.extend([keyname(k) if valid else None]*len(c[i:i+5]))
    return events(labels,start,3)


def analyze(src,start,duration):
    path = Path(src["file"]).resolve(strict=True)
    if Path(str(path)+".source.json").exists():
        raise ValueError("Unverified Windows mix")
    frames,x = measure(path,start,duration)
    role = src.get("role","mix")
    if role == 'drums':
        return dict(name=src.get("name",path.name),role=role,seconds=len(frames)/10,
                    tuning=dict(cents=None,a4Hz=None),tempo=tempo(x),key=None,
                    confidence='insufficient',notes=[],noteCount=0), np.zeros((len(frames),12))
    c,line,tuning = features(frames,role)
    notes = events(line,start,3)
    for e in notes:
        p = e["value"]
        e["note"] = NAMES[p%12]+str(p//12-1)
    report = dict(name=src.get("name",path.name),role=role,seconds=len(c)/10,
                  tuning=tuning,tempo=tempo(x),**identify(c),
                  line="low register" if role in ("mix","bass") else "dominant pitch",
                  notes=notes[:120],noteCount=len(notes))
    return report,c


def draft(key):
    root,mode = KEYS[[keyname(k) for k in range(24)].index(key)]
    scale = SCALES[mode]
    result = {}
    for part in ("bass","melody"):
        notes = []
        for bar,degree in enumerate([0,5,3,4]):
            pattern = [(0,0,2.5),(3,4,.75)] if part=="bass" else [
                (0,2,.75),(1.5,4,.5),(2,2,.75),(3.5,0,.4)]
            for beat,step,length in pattern:
                octave,index = divmod(degree+step,7)
                pitch = root+scale[index]+12*octave
                pitch = 28+(pitch-28)%12 if part=="bass" else 60+pitch
                notes.append(dict(pitch=pitch,beat=4*bar+beat,length=length,velocity=94 if beat==0 else 78))
        result[part] = dict(op="add",notes=notes)
    return result


def tuning_reference(offsets):
    # Cents are measured modulo a semitone. Across the +/-50 boundary
    # use the shortest covering arc and withhold the absolute key mapping.
    if not offsets:
        return None, False, False
    points = np.sort(np.mod(offsets,100))
    gaps = np.diff(np.r_[points,points[0]+100])
    spread = 100 - float(max(gaps))
    if spread > 12 + 1e-8:
        return None, True, False
    # Low fundamentals can cross the wrap point with small estimation
    # errors even when the reported offsets have the same sign.
    if np.ptp(offsets)>50 or max(abs(v) for v in offsets)>=48:
        return None, False, True
    return float(np.median(offsets)), False, False


def tempo_consensus(reports):
    # Prefer percussive stems as the metrical anchor. Only observed peaks
    # vote, not mechanically generated half/double labels.
    usable = [r for r in reports if r.get('tempo') and r['role']!='vocal']
    if not usable:
        return None
    def weight(r):
        return {'drums': 2., 'mix': 1.5, 'instrumental': 1.5}.get(r['role'],1.)
    anchor = max(usable,key=weight)
    ranked = []
    for option in anchor['tempo']['candidates']:
        bpm = option['bpm']
        votes = []
        for source in usable:
            match = next((p for p in source['tempo']['candidates']
                          if abs(p['bpm']-bpm)<=max(.5,bpm*.01)),None)
            if match:
                votes.append((weight(source),match))
        score = sum(w*p['score'] for w,p in votes)/sum(map(weight,usable))
        ranked.append(dict(bpm=bpm,score=round(score,4),support=len(votes)))
    ranked.sort(key=lambda c:-c['score'])
    best = ranked[0]
    return dict(bpm=best['bpm'], anchorRole=anchor['role'], sources=len(usable),
                candidates=ranked, ambiguous=best['support']*2<=len(usable) or
                (len(ranked)>1 and best['score']-ranked[1]['score']<.06))


def run(args):
    start = args.get("start",0)
    pairs = [analyze(s,start,args.get("duration",300)) for s in args["sources"]]
    reports = [r for r,c in pairs]
    pulse = tempo_consensus(reports)
    # Reference hierarchy avoids counting the same material twice.
    groups = [("instrumental",),("harmony","bass"),("mix",),("bass",),("vocal",)]
    for roles in groups:
        selected = [(r,c) for r,c in pairs if r["role"] in roles and c.any()]
        if selected and any(r["role"]==roles[0] for r,h in selected):
            break
    if not selected:
        return dict(sources=reports,overall=dict(key=None,confidence="insufficient",tempoConsensus=pulse),autoTune=None)
    c = np.zeros((max(len(h) for r,h in selected),12))
    offsets = []
    for r,h in selected:
        c[:len(h)] += h*(.45 if r["role"]=="bass" else 1)
        if r["tuning"]["cents"] is not None:
            offsets.append(r["tuning"]["cents"])
    overall = identify(c)
    overall["tempoConsensus"] = pulse
    overall["basedOn"] = [r["name"] for r,h in selected]
    overall["sections"] = [dict(start=start+i/10,end=start+min(i+150,len(c))/10,
                                **identify(c[i:i+150])) for i in range(0,len(c),150)]
    changes = {s["key"] for s in overall["sections"] if s["confidence"] in ("medium","high")}
    overall["possibleKeyChange"] = len(changes)>1
    seq = chords(c,start)
    overall.update(chords=seq[:120],chordCount=len(seq))
    ref, conflict, ambiguous = tuning_reference(offsets)
    overall["tuningBoundaryAmbiguous"] = ambiguous
    overall["referenceCents"] = ref
    overall["referenceA4Hz"] = round(440*2**(ref/1200),2) if ref is not None else None
    overall["tuningConflict"] = conflict
    out = dict(sources=reports,overall=overall,autoTune=None,
               caution="Scores are heuristic. Tuning is relative to nearest semitone. Review sustained outside notes by ear.")
    if ambiguous:
        out["caution"] += " Tuning is near the semitone boundary. Verify note names and A4 by ear."
    if overall["key"] and not ambiguous:
        for r in reports:
            if r['role']=='drums':
                continue
            if ref is not None and r["tuning"]["cents"] is not None:
                r["deltaCents"] = round((r["tuning"]["cents"]-ref+50)%100-50,2)
            r["outsideScale"] = [e for e in r["notes"] if e["end"]-e["start"]>=.49
                                 and NAMES[e["value"]%12] not in overall["scale"]][:20]
        if (overall["confidence"] in ("high","medium") and roles!=("vocal",)
                and ref is not None and not overall["possibleKeyChange"] and not overall["tuningConflict"]
                and not any(k!=overall["key"] for k in changes)):
            key,scale = overall["key"].split()
            out["autoTune"] = dict(key=key,scale=scale,a4Hz=overall["referenceA4Hz"])
    if args.get("midi"):
        key = args.get("overrideKey") or (overall["key"] if out["autoTune"] else None)
        if key:
            out["fourBarIdea"] = dict(key=key,beats="relative to part start, 4/4, independent progression",**draft(key))
    return out


if __name__=="__main__":
    try:
        print(json.dumps(run(json.loads(sys.argv[1])),allow_nan=False))
    except Exception as exc:
        print(json.dumps(dict(error=str(exc))))
        sys.exit(1)
