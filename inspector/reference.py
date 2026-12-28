"""Generate PCM reference WAVs and compare the C++ meter with independent DSP."""
from pathlib import Path
import tempfile
import json
import wave
import subprocess
import numpy as np
from scipy import signal
import pyloudnorm as pyln

exe = Path(__file__).parent / "build/x64/InspectorTests.exe"
errors = {}


def check(name, value, target, tolerance):
    diff = abs(value-target)
    errors[name] = max(diff, errors.get(name, 0))
    assert diff <= tolerance, (name, value, target, tolerance)


def read(path, x, rate):
    pcm = np.clip(np.round(x*32768), -32768, 32767).astype('<i2')
    with wave.open(str(path), 'wb') as f:
        f.setnchannels(x.shape[1])
        f.setsampwidth(2)
        f.setframerate(rate)
        f.writeframes(pcm.tobytes())
    return json.loads(subprocess.check_output([exe, path])), pcm.astype(float)/32768


with tempfile.TemporaryDirectory() as d:
    path = Path(d)/'meter.wav'
    for rate in [44100, 48000, 88200, 96000]:
        t = np.arange(rate*5)/rate
        meter = pyln.Meter(rate, filter_class='DeMan')
        for channels in [1, 2]:
            tone = .45*np.sin(2*np.pi*1000*t)+.002
            x = np.column_stack([tone, -.7*tone])[:, :channels]
            y, x = read(path, x, rate)
            peak = np.max(np.abs(x))
            rms = np.sqrt(np.mean(x*x))
            check('peak', y['peakDbfs'], 20*np.log10(peak), .00001)
            check('rms', y['rmsDbfs'], 20*np.log10(rms), .00001)
            check('crest', y['crestDb'], 20*np.log10(peak/rms), .00001)
            for i, dc in enumerate(y['dcOffset']):
                check('dc', dc, np.mean(x[:, i]), 1e-6)
            for key, n in [('momentary', .4), ('shortTerm', 3), ('integrated', 5)]:
                check(key, y[key+'Lufs'], meter.integrated_loudness(x[-int(rate*n):]), .02)
            check('LRA', y['lraLu'], 0, .02)
        # Inter-sample peaks of a quarter-rate sine are higher than its samples.
        x = .9*np.sin(np.pi*.5*np.arange(rate)+np.pi/4)*signal.windows.tukey(rate)
        y, x = read(path, x[:, None], rate)
        reference = signal.resample_poly(x[:, 0], 4, 1, window=('kaiser', 10))
        check('truePeak', y['truePeakDbtp'], 20*np.log10(max(abs(reference))), .03)
        assert y['truePeakDbtp']-y['peakDbfs'] > 2.9
    t = np.arange(48000*24)/48000
    y, _ = read(path, (.5*np.sin(2*np.pi*1000*t)*np.where(t<12, .25, 1))[:, None], 48000)
    check('LRA', y['lraLu'], 20*np.log10(4), .05)
    y, _ = read(path, np.zeros((48000, 1)), 48000)
    assert y['integratedLufs'] is None and y['peakDbfs'] is None
    y, _ = read(path, np.array([[-1., .2], [-1., -1.]]), 48000)
    assert y['clippedSamples']==3
print('Maximum absolute errors:', errors)
