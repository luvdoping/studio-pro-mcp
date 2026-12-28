import unittest
import numpy as np
from inspector_dsp import compare, metrics, chain_delta


class Inspector(unittest.TestCase):
    def setUp(self):
        self.sr = 44100
        self.n = 2*self.sr
        self.rng = np.random.default_rng(42)
        self.x = self.rng.normal(size=(self.n,2)) * np.repeat([.01,.1],self.sr)[:,None]

    def test_chain_match_static_gain_and_delay(self):
        r = chain_delta(self.x, np.roll(self.x*.5,2048,axis=0),self.sr,30)
        self.assertEqual(r['lagFrames'],2048)
        self.assertAlmostEqual(r['deltaLu'],-6.021,places=3)
        self.assertTrue(all(not b['rise'] and not b['fall'] for b in r['bands']))

    def test_chain_event_and_reversal(self):
        t = np.arange(self.n)/self.sr
        y = self.x.copy()
        y += (.09*np.sin(2*np.pi*3400*t)*((t>1.3)&(t<1.6)))[:,None]
        for ends, base, start in [([self.n+25*self.sr]*2, 'song', 25), ([None,None], 'aligned_window', 0)]:
            pair = compare(self.x, y*.55, self.sr, ends, self.n)
            self.assertEqual(pair['spectralTimebase'], base)
            rise = next(b['rise'] for b in pair['spectralChanges'] if b['hz']==[3150,4000])
            self.assertAlmostEqual(rise['start'], start+1.3, delta=.1)
        for a,b,key in [(self.x,y*.55,'rise'),(y*.55,self.x,'fall')]:
            r = chain_delta(a,b,self.sr,25)
            event = next(b[key] for b in r['bands'] if b['hz']==[3150,4000])
            self.assertLess(abs(event['start']-26.3),.1)
            self.assertLess(abs(event['end']-26.6),.1)
            self.assertGreater(abs(event['sustainedDb']),5)

    def test_chain_refuse_unusable(self):
        for y in (self.x*0, -self.x, self.rng.normal(size=self.x.shape)):
            self.assertIn('refusal',chain_delta(self.x,y,self.sr,0))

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
