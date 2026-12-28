import unittest
import numpy as np
from inspector_dsp import compare, metrics


class Inspector(unittest.TestCase):
    def setUp(self):
        self.sr = 44100
        self.n = 2*self.sr
        self.rng = np.random.default_rng(42)
        self.x = self.rng.normal(size=(self.n,2)) * np.repeat([.01,.1],self.sr)[:,None]

    def test_positions(self):
        r=compare(self.x[:-2048],self.x*.5,self.sr,[self.n-2048,self.n],self.n)
        self.assertEqual(r['positionDeltaFrames'],2048)
        self.assertEqual(r['residualLagFrames'],0)
        self.assertGreater(r['alignmentConfidence'],.99)
        self.assertAlmostEqual(r['postTrimDb'],6.0206,places=3)
        self.assertAlmostEqual(r['effectiveGR']['loudAttenuationDb'],0)
        self.assertLess(max(map(abs,r['matchedBandDeltaDb'].values())),.001)

    def test_delay_and_compression(self):
        y=self.x.copy()
        y[self.sr:]*=.5
        y=np.roll(y,2048,axis=0)
        r=compare(self.x,y,self.sr,[None,None],self.n)
        self.assertEqual(r['residualLagFrames'],2048)
        self.assertAlmostEqual(r['effectiveGR']['loudAttenuationDb'],6.02,places=2)

    def test_spatial_grid(self):
        m, s = self.x.T
        def lr(scale):
            return np.column_stack((m+s*scale, m-s*scale))
        result = compare(lr(.2), lr(.4)*.5, self.sr, [None,None], self.n)
        self.assertEqual(len(result['bandDeltas9']), 9)
        self.assertAlmostEqual(result['midrangeDelta250to2000']['sideToMidDb'], 6.02, delta=.02)
        trims = result['monitorTrimDb']
        self.assertLessEqual(max(trims.values()), 0)
        self.assertAlmostEqual(trims['pre']-trims['post'], result['postMinusPreLu'])
        for key in trims:
            self.assertLessEqual(result[key]['truePeakDbtp']+trims[key], -1+1e-6)
        for channels, pure in [(m[:,None], 'mid'), (np.column_stack((m,-m)), 'side')]:
            focus = metrics(channels, self.sr, 'stereo')['midrange250to2000']
            self.assertEqual(focus['pure'], pure)
            self.assertIsNone(focus['sideToMidDb'])
        self.assertIsNone(metrics(np.zeros_like(self.x),self.sr,'spectrum')['midrange250to2000'])

    def test_unreliable(self):
        for y in [self.x*0,self.rng.normal(size=self.x.shape),np.vstack([self.x[:self.sr],-self.x[self.sr:]])]:
            r=compare(self.x,y,self.sr,[None,None],self.n)
            self.assertLess(r['alignmentConfidence'],.75)
            self.assertIsNone(r['effectiveGR'])

    def test_stereo_and_sibilance(self):
        t=np.arange(self.n)/self.sr
        x=.1*np.sin(2*np.pi*60*t)
        x+=.3*np.sin(2*np.pi*7000*t)*((t>.5)&(t<.6))
        m=metrics(np.column_stack((x,-x)),self.sr)
        self.assertAlmostEqual(m['low120']['correlation'],-1)
        self.assertGreater(m['low120']['monoLossDb'],60)
        self.assertTrue(.47<m['events']['sibilance'][0]['peak']<.62)


if __name__=='__main__':
    unittest.main()
