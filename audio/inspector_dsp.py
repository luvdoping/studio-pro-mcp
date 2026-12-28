"""Bounded analyzer windows. Never opens a device or controls transport."""
import base64
import json
import sys
import os
import numpy as np
import soundfile as sf
from scipy import signal
import pyloudnorm as pyln
from sections import events
from compare import spectrum
from analyze import peaks

EDGES = [20, 60, 200, 500, 2000, 5000, 10000, 20000]
NAMES = ['sub', 'bass', 'lowMid', 'mid', 'presence', 'sibilance', 'air']


def db(x):
    return 20*np.log10(np.maximum(x, 1e-12))


def rms(x):
    return np.sqrt(np.mean(x*x))


def stereo(x):
    if x.shape[1] == 1 or rms(x) < 1e-10:
        return dict(correlation=None, monoLossDb=None)
    l, r = x.T
    den = rms(l)*rms(r)
    return dict(correlation=float(np.mean(l*r)/den) if den > 1e-18 else None,
                monoLossDb=float(db(rms(x))-db(rms(x.mean(axis=1)))))


def metrics(x, sr, mode='compare'):
    level = pyln.Meter(sr).integrated_loudness(x)
    peak = float(db(np.abs(x).max()))
    out = dict(frames=len(x), peakDbfs=peak, rmsDbfs=float(db(rms(x))),
               crestDb=peak-float(db(rms(x))) if rms(x)>1e-10 else None,
               lufs=float(level) if np.isfinite(level) else None,
               clippedSamples=int((np.abs(x)>=1).sum()))
    if mode in ('compare','spectrum','stereo','capture'):
        # Keep the original filtered bands. The additional grid uses the
        # exact same Welch estimator and mono convention as WAV comparisons.
        lr = np.repeat(x, 2, axis=1) if x.shape[1] == 1 else x
        out['bands9'], out['midrange250to2000'] = spectrum(lr, sr)
        out['truePeakDbtp'] = peaks(x, sr, out['lufs'])['truePeakDbtp']
    if mode in ('compare','spectrum','capture'):
        bands = {}
        for name, lo, hi in zip(NAMES, EDGES, EDGES[1:]):
            sos = signal.butter(4, [lo,hi], fs=sr, output='sos', btype='bandpass')
            y = signal.sosfilt(sos,x,axis=0)
            bands[name] = dict(rmsDb=float(db(rms(y))),
                               crestDb=float(db(abs(y).max()/rms(y))) if rms(y)>1e-10 else None)
        out['bands'] = bands
    if mode in ('compare','stereo','capture'):
        low = signal.sosfilt(signal.butter(4,120,fs=sr,output='sos'),x,axis=0)
        out.update(stereo=stereo(x), low120=stereo(low))
    if mode in ('compare','sibilance','capture'):
        out['events'] = events(x,sr,0)
    return out


def align(a,b,sr):
    # Positive lag means POST is delayed. Normalize over equal-length overlap.
    n = len(a)
    k = min(8192,n//4)
    i = np.arange(-k,k+1)
    x,y = a-a.mean(axis=0),b-b.mean(axis=0)
    def energy(z, lag):
        c = np.r_[0,np.cumsum((z*z).sum(axis=1))]
        return c[n+np.minimum(lag,0)]-c[np.maximum(lag,0)]
    cc = sum(signal.correlate(v,u,method='fft')[n-1-k:n+k] for u,v in zip(x.T,y.T))
    corr = np.abs(cc)/np.sqrt(np.maximum(energy(x,-i)*energy(y,i),1e-24))
    idx = np.argmax(corr)
    lag = int(i[idx])
    p,q = max(0,-lag),max(0,lag)
    size = n-abs(lag)
    alt = corr[abs(i-lag)>max(8,int(sr*.001))].max()
    # Independent agreement in both halves rules out single transients and drift.
    agreement = []
    for u,v in zip(np.array_split(x[p:p+size],2),np.array_split(y[q:q+size],2)):
        agreement.append(np.sign(cc[idx])*np.mean(u*v)/max(rms(u)*rms(v),1e-18))
    score = min(1.,corr[idx],(corr[idx]-alt)/.12,*agreement)
    if abs(lag)==k or min(rms(x),rms(y))<1e-6:
        score = 0
    return lag,float(max(0,score)),float(np.sign(cc[idx]))


def reduction(a,b,sr):
    # Relative attenuation versus quieter active frames, independent of fixed makeup.
    step = round(.05*sr)
    def levels(x):
        z=x[:len(x)//step*step].reshape(-1,step*x.shape[1])
        return db(np.sqrt(np.mean(z*z,axis=1)))
    x,y = levels(a),levels(b)
    active = (x>max(-70,x.max()-35)) & (y>-90)
    x,y=x[active],y[active]
    if len(x)<8 or np.ptp(x)<3:
        return None
    gain=y-x
    base=np.median(gain[x<=np.percentile(x,25)])
    gr=base-gain
    return dict(baselineGainDb=float(base), loudAttenuationDb=float(np.median(gr[x>=np.percentile(x,75)])),
                p95AttenuationDb=float(np.percentile(gr,95)), activeWindows=len(x),windowMs=50)


def compare(a,b,sr,ends,limit):
    positioned = None not in ends
    if positioned:
        end=min(ends)
        a,b=[z[:len(z)-(e-end)] if e-end<len(z) else z[:0] for z,e in zip((a,b),ends)]
    n=min(len(a),len(b),limit+8192)
    result=dict(positioned=positioned,alignmentConfidence=0, effectiveGR=None,
                positionDeltaFrames=ends[1]-ends[0] if positioned else None)
    if n<sr*.5 or a.shape[1]!=b.shape[1]:
        return dict(result, refusal='insufficient overlap or channel mismatch')
    a,b=a[-n:],b[-n:]
    lag,score,polarity=align(a,b,sr)
    result.update(alignmentConfidence=score,residualLagFrames=lag,polarity=polarity)
    if score<.75:
        return dict(result,refusal='ambiguous, silent or incoherent signal')
    m=n-abs(lag)
    a=a[max(0,-lag):max(0,-lag)+m][-limit:]
    b=b[max(0,lag):max(0,lag)+m][-limit:]
    if len(a)<sr*.5:
        return dict(result,refusal='short aligned interval')
    pre,post=metrics(a,sr),metrics(b,sr)
    result.update(pre=pre,post=post)
    if None in (pre['lufs'],post['lufs']):
        return dict(result,refusal='below loudness gate')
    trim=pre['lufs']-post['lufs']
    def delta(k,field):
        x,y=pre[k][field],post[k][field]
        return y-x if None not in (x,y) else None
    bands={k:post['bands'][k]['rmsDb']+trim-pre['bands'][k]['rmsDb']
           for k in NAMES if min(pre['bands'][k]['rmsDb'],post['bands'][k]['rmsDb'])>-100}
    def spatial_delta(before, after):
        if not before or not after:
            return None
        return {key: round(after[key] - before[key], 4)
                if before[key] is not None and after[key] is not None else None
                for key in ('shareDb', 'sideToMidDb', 'correlation', 'monoDeltaDb')}
    common = min(m['lufs'] + min(0, -1 - m['truePeakDbtp']) for m in (pre, post))
    result.update(
        postMinusPreLu=-trim,
        monitorTrimDb={k: common - v['lufs'] for k, v in [('pre', pre), ('post', post)]},
        bandDeltas9={k: spatial_delta(v, post['bands9'][k]) for k, v in pre['bands9'].items()},
        midrangeDelta250to2000=spatial_delta(pre['midrange250to2000'], post['midrange250to2000']))
    # POST timeline origin after common-end trimming, lag alignment and crop.
    origin = (min(ends)-max(0,-lag)-len(b))/sr if positioned else 0
    result.update(spectralTimebase='song' if positioned else 'aligned_window',
                  spectralChanges=spectral_changes(a, b, sr, trim, origin))
    flags=[]
    if post['clippedSamples']: flags.append('post_full_scale')
    if polarity<0: flags.append('polarity_reversed')
    if (post['low120']['monoLossDb'] or 0)>3: flags.append('low_mono_loss')
    if bands.get('sibilance',0)>2: flags.append('5_10k_boost')
    if post['crestDb']-pre['crestDb'] < -3: flags.append('crest_reduced_over_3dB')
    result.update(postTrimDb=trim, matchedBandDeltaDb=bands, audit=flags,
                  crestDeltaDb=post['crestDb']-pre['crestDb'],
                  stereoDelta={k:{f:delta(k,f) for f in pre[k]} for k in ('stereo','low120')},
                  effectiveGR=reduction(a,b,sr))
    if result['effectiveGR'] is None:
        result['refusal']='insufficient dynamic range or active windows for relative GR'
    return result


# Fine bands for listening checks. Compare whole-excerpt LUFS and local
# spectral balance separately so a broadband compressor is not a de-esser.
def spectral_changes(a, b, sr, trim, start):
    size, hop = round(.08*sr), round(.02*sr)
    edges = np.array([1200, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500])
    bins = np.fft.rfftfreq(size, 1/sr)
    taper = np.hanning(size)[:, None]
    def power(x):
        frames = np.lib.stride_tricks.sliding_window_view(x, size, axis=0)[::hop].transpose(0, 2, 1)
        p = (abs(np.fft.rfft(frames*taper, axis=1))**2).mean(axis=2)*2/(size*(taper**2).sum())
        return np.column_stack([p[:, (bins>=lo)&(bins<hi)].sum(axis=1)
                                for lo, hi in [(80, 16000), *zip(edges, edges[1:])]])
    x, y = power(a), power(b)
    def log(p):
        return 10*np.log10(np.maximum(p, 1e-16))
    active = np.minimum(log(x[:, 0]), log(y[:, 0])) > -65
    if active.sum() < 5:
        return None
    changes = []
    for i, (lo, hi) in enumerate(zip(edges, edges[1:]), 1):
        share_a = log(x[:, i])-log(x[:, 0])
        share_b = log(y[:, i])-log(y[:, 0])
        mask = active & (np.maximum(share_a, share_b)>-32) & (np.minimum(share_a, share_b)>-55)
        if mask.sum() < 3:
            continue
        change = share_b-share_a
        matched = log(y[:, i])-log(x[:, i])+trim
        # Both tests must agree for at least three consecutive frames.
        signed = np.where(mask & (matched*change>0),
                          np.sign(change)*np.minimum(abs(matched), abs(change)), 0.)
        scores = [np.lib.stride_tricks.sliding_window_view(sign*signed, 3).min(axis=1)
                  for sign in [1, -1]]
        def region(score):
            j = int(score.argmax())
            left, right = j, j+2
            if score[j]<1.5:
                return None
            sign = np.sign(signed[j])
            while left and sign*signed[left-1]>=1.5:
                left -= 1
            while right+1<len(mask) and sign*signed[right+1]>=1.5:
                right += 1
            return dict(start=round(start+left*hop/sr, 4), end=round(start+(right*hop+size)/sr, 4),
                        sustainedDb=round(float(score[j]*sign), 2))
        changes.append(dict(hz=[int(lo), int(hi)],
                            matchedDb=round(float(log(y[mask,i].sum())-log(x[mask,i].sum())+trim), 2),
                            rise=region(scores[0]), fall=region(scores[1])))
    return changes


def chain_delta(off, on, sr, start):
    raw_peaks = dict(onPeakDbfs=round(float(db(abs(on).max())), 3),
                     offPeakDbfs=round(float(db(abs(off).max())), 3))
    lag, conf, polarity = align(off, on, sr)
    result = dict(lagFrames=lag, alignmentConfidence=round(conf, 5), polarity=polarity, **raw_peaks)
    if conf < .75 or polarity < 0:
        return dict(result, refusal='ambiguous alignment, silence or polarity change')
    n = len(on)-abs(lag)
    off = off[max(0,-lag):max(0,-lag)+n]
    on = on[max(0,lag):max(0,lag)+n]
    a, b = [pyln.Meter(sr).integrated_loudness(x) for x in (off, on)]
    if not np.isfinite([a,b]).all() or min(a,b)<-60:
        return dict(result, refusal='below useful level')
    changes = spectral_changes(off, on, sr, a-b, start+max(0,lag)/sr)
    if changes is None:
        return dict(result, refusal='too few active frames')
    def crest(x):
        return float(db(abs(x).max())-db(rms(x)))
    return dict(result, deltaLu=round(float(b-a), 3), crestDeltaDb=round(crest(on)-crest(off), 3),
                onLufs=round(float(b), 2), bands=changes)


def main(spec):
    sr=spec['rate']
    limit=int(np.floor(sr*spec['seconds']+.5)) if spec['mode']=='chain' else round(sr*spec['seconds'])
    if spec['mode']=='chain':
        pair = [np.frombuffer(base64.b64decode(raw, validate=True), dtype='<f4').astype(float)
                .reshape(limit, spec['channels']) for raw in spec['pair']]
        if len(pair)!=2 or any(not np.isfinite(x).all() or abs(x).max()>1e8 for x in pair):
            raise ValueError('invalid repeat capture')
        return chain_delta(*pair, sr, spec['start'])
    pcm=np.fromfile(spec['path'],dtype='<f4').astype(float)
    if not np.isfinite(pcm).all() or len(pcm)==0 or abs(pcm).max()>1e8:
        raise ValueError('invalid audio')
    tracks=[]
    for frames,ch in spec['sizes']:
        count=frames*ch
        tracks.append(pcm[:count].reshape(frames,ch))
        pcm=pcm[count:]
    if len(pcm): raise ValueError('window size mismatch')
    if len(tracks)==2:
        return compare(*tracks,sr,spec['ends'],limit)
    x=tracks[0][-limit:]
    if len(x)<sr*.5: raise ValueError('play at least 0.5 seconds')
    result=metrics(x,sr,spec['mode'])
    if spec['mode']=='capture':
        path=spec['path'][:-4]+'.wav'
        sf.write(path+'.tmp',x,sr,format='WAV',subtype='FLOAT')
        os.replace(path+'.tmp',path)
        result['path']=path
    return result


if __name__=='__main__':
    print(json.dumps(main(json.load(sys.stdin)),allow_nan=False))
