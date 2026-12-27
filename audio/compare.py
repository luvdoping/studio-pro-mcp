"""Read two bounded WAV excerpts. Return metrics only, without titles or paths."""
import json
import sys
import numpy as np
import soundfile as sf
from scipy import signal
from analyze import loudness, peaks, r

EDGES = [20, 60, 120, 250, 500, 1000, 2000, 4000, 8000, 20000]


def power_db(num, denom):
    return r(10 * np.log10(num / denom)) if denom > 0 and num > 0 else None


def image(ll, rr, lr):
    total = ll + rr
    mid = max(0, .5 * total + lr)
    side = max(0, .5 * total - lr)
    if not total:
        return None
    # Treat roundoff near pure mid/side as a limit rather than a giant dB value.
    pure = 'mid' if side <= 1e-12*total else 'side' if mid <= 1e-12*total else None
    return dict(correlation=r(np.clip(lr / np.sqrt(ll * rr), -1, 1), 4) if ll and rr else None,
                sideToMidDb=None if pure else power_db(side, mid), pure=pure,
                monoDeltaDb=None if pure == 'side' else power_db(mid, total))


def spectrum(x, rate):
    # The same Welch grid and window for L, R and their real cross-spectrum.
    n = min(len(x), 16384)
    freq, lr = signal.csd(x[:, 0], x[:, 1], rate, nperseg=n)
    _, psd = signal.welch(x, rate, nperseg=n, axis=0)
    matrix = np.column_stack((psd, lr.real))
    def band(lo, hi):
        return matrix[(freq >= lo) & (freq < hi)].sum(axis=0)
    total = band(20, 20000)[:2].sum()
    def band_stats(lo, hi):
        ll, rr, cross = band(lo, hi)
        if ll + rr <= 1e-6 * total:
            return None
        return dict(shareDb=power_db(ll + rr, total), **image(ll, rr, cross))
    bands = {f'{a}-{b}': band_stats(a,b) for a,b in zip(EDGES, EDGES[1:])}
    return bands, band_stats(250,2000)


def excerpt(file, start, duration):
    with sf.SoundFile(file) as h:
        sr = h.samplerate
        if h.format not in ('WAV', 'WAVEX', 'RF64') or h.channels not in (1, 2) or not 32000 <= sr <= 192000:
            raise ValueError('Expected a mono or stereo WAV at 32 to 192 kHz.')
        pos, count = round(start * sr), round(duration * sr)
        if pos + count > h.frames:
            raise ValueError('Window exceeds WAV length. Shorten it or move the start earlier.')
        h.seek(pos)
        x = h.read(count, dtype='float64', always_2d=True)
    if len(x) != count or not np.isfinite(x).all():
        raise ValueError('Incomplete WAV or invalid samples.')
    if np.max(np.abs(x)) < 1e-6:
        raise ValueError('Near-silent excerpt. Check the source and routing.')
    # Mono is a single loudness channel. Duplicate only for spatial comparison.
    ld, _ = loudness(x,sr)
    pk = peaks(x,sr,ld['integratedLufs'])
    mono = x.shape[1] == 1
    if mono:
        x = np.repeat(x,2,axis=1)
    bands, focus = spectrum(x,sr)
    return dict(start=start, sampleRate=sr, channels=1 if mono else 2, loudness=ld, peaks=pk,
                stereo=image(np.sum(x[:,0]**2),np.sum(x[:,1]**2), np.sum(x[:,0]*x[:,1])),
                midrange250to2000=focus, bands=bands)


def compare(file, reference, start, ref_start, duration):
    if not .5 <= duration <= 60 or min(start, ref_start) < 0:
        raise ValueError('Invalid window.')
    a = excerpt(file, start, duration)
    b = excerpt(reference, ref_start, duration)
    la, lb = (s['loudness']['meanLufsUngated'] for s in (a,b))
    if la is None or lb is None:
        raise ValueError('No measurable loudness.')
    def delta(m,n,key):
        return r(m[key]-n[key]) if m and n and m.get(key) is not None and n.get(key) is not None else None
    diffs = {k:{name:delta(v,b['bands'][k],name) for name in ('shareDb','sideToMidDb')} for k,v in a['bands'].items()}
    common = min(la,lb,la-1-a['peaks']['truePeakDbtp'],lb-1-b['peaks']['truePeakDbtp'])
    return dict(seconds=duration, mix=a, reference=b, mixMinusReferenceLu=r(la-lb),
                monitorTrimDb=dict(mix=r(common-la),reference=r(common-lb)), bandDeltas=diffs,
                note='Ungated 400 ms windows. Suggested monitor trims only. No processing applied. Mono loss uses (L+R)/2. Null band is below -60 dB or unavailable. Pure side cancels in mono. Top band ends at Nyquist if lower.')


if __name__ == '__main__':
    try:
        a, b, offset, other, length = sys.argv[1:]
        print(json.dumps(compare(a,b,float(offset),float(other),float(length)), allow_nan=False))
    except (OSError, RuntimeError, ValueError, OverflowError) as err:
        msg = str(err) if type(err) is ValueError and str(err).startswith(('Expected ', 'Window ', 'Invalid window', 'Incomplete ', 'Near-silent ', 'No measurable ')) else 'Cannot read or measure the requested WAV excerpt.'
        print(json.dumps(dict(error=msg)))
        sys.exit(1)
