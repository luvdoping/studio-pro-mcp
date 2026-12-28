import tempfile
import unittest
from pathlib import Path
import numpy as np
import soundfile as sf
from harmony import run, tempo, tuning_reference, tempo_consensus


class HarmonyTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)

    def source(self, chords, tuning=440, role="mix"):
        path = self.folder / (role+".wav")
        t = np.arange(16000)/8000
        x = np.concatenate([sum((np.sin(2*np.pi*t*tuning*2**((n-69)/12)) for n in chord),
                                np.zeros_like(t)) for chord in chords])
        sf.write(path,np.stack([x,-x],axis=1)*.15,8000)
        return dict(file=str(path),role=role)

    def test_tuning(self):
        for hz in [432,440,442]:
            r = run(dict(sources=[self.source([[69]],hz)]))
            self.assertAlmostEqual(r["sources"][0]["tuning"]["a4Hz"],hz,delta=.1)
            self.assertIsNone(r["overall"]["key"])
            self.assertIsNone(r["autoTune"])

    def test_major_minor(self):
        for tonic, third, expected in [(60+i,third,n+" "+mode) for i,n in enumerate("C C# D D# E F F# G G# A A# B".split()) for third,mode in [(4,"Major"),(3,"Minor")]]:
            progression = [[0,third,7],[5,5+third,12],[7,7+third,14],[0,third,7]]
            src = self.source([[tonic+n for n in chord] for chord in progression]*2,442,"instrumental")
            r = run(dict(sources=[src],midi=True))
            self.assertEqual(r["overall"]["key"],expected)
            self.assertEqual(r["overall"]["chords"][0]["value"],expected)
            self.assertEqual(r["fourBarIdea"]["key"],expected)
            self.assertAlmostEqual(r["autoTune"]["a4Hz"],442,delta=.1)

    def test_sections(self):
        src = self.source([[60,64,67],[65,69,72],[67,71,74],[60,64,67]]*2+
                          [[66,69,73],[71,74,78],[73,76,80],[66,69,73]]*2)
        r = run(dict(sources=[src],duration=30))
        self.assertTrue(r["overall"]["possibleKeyChange"])
        self.assertIsNone(r["autoTune"])
        self.assertEqual(r["sources"][0]["seconds"],30)

    def test_conflict(self):
        a = self.source([[60,64,67]]*5,432,"harmony")
        b = self.source([[36]]*5,440,"bass")
        r = run(dict(sources=[a,b]))
        self.assertTrue(r["overall"]["tuningConflict"])
        self.assertEqual(r["sources"][1]["notes"][0]["value"],36)
        self.assertIsNone(r["autoTune"])

    def test_silence_and_guard(self):
        src = self.source([[]])
        self.assertIsNone(run(dict(sources=[src]))["overall"]["key"])
        Path(src["file"]+".source.json").touch()
        with self.assertRaises(ValueError):
            run(dict(sources=[src]))

    def test_semitone_boundary(self):
        self.assertEqual(tuning_reference([49,-49]),(None,False,True))
        self.assertEqual(tuning_reference([49,49]),(None,False,True))
        self.assertEqual(tuning_reference([38,-38]),(None,True,False))
        a = self.source([[60,64,67]]*5,440*2**(49/1200),"harmony")
        b = self.source([[36]]*5,440*2**(-49/1200),"bass")
        result = run(dict(sources=[a,b]))
        self.assertTrue(result['overall']['tuningBoundaryAmbiguous'])
        self.assertFalse(result['overall']['tuningConflict'])
        self.assertIsNone(result['overall']['referenceCents'])
        self.assertIsNone(result['autoTune'])
        self.assertNotIn('outsideScale',result['sources'][1])

    def test_detune_grid(self):
        for cents in [-45,-38,-15,0,20,38,45]:
            src = self.source([[62,65,69],[67,70,74],[69,72,76],[62,65,69]],440*2**(cents/1200))
            estimate=run(dict(sources=[src]))['overall']['referenceCents']
            self.assertAlmostEqual(estimate,cents,delta=.4)

    def test_fractional_pulse(self):
        for bpm in [78,98,118,136,157,175]:
            attacks=np.zeros(1500)
            attacks[np.rint(np.arange(0,1499,3000/bpm)).astype(int)]=1
            r=tempo(attacks)
            self.assertTrue(r['refined'])
            self.assertAlmostEqual(r['bpm'],bpm,delta=.25)

    def test_percussion_and_consensus(self):
        src = self.source([[60,64,67]]*5,role='drums')
        result = run(dict(sources=[src]))
        self.assertIsNone(result['overall']['key'])
        self.assertIsNone(result['sources'][0]['tuning']['cents'])
        self.assertIsNone(result['autoTune'])
        def source(role, choices):
            return dict(role=role,tempo=dict(candidates=[dict(bpm=b,score=s) for b,s in choices]))
        reports=[source('harmony',[(196,.6),(98,.55)]),source('drums',[(98,.7),(196,.5)]),
                 source('bass',[(97.9,.45)]),source('vocal',[(196,.9)])]
        result=tempo_consensus(reports)
        self.assertEqual(result['bpm'],98)
        self.assertEqual(result['candidates'][0]['support'],3)
        self.assertFalse(result['ambiguous'])
        self.assertTrue(tempo_consensus(reports[:1])['ambiguous'])

    def test_bpm(self):
        self.assertEqual(tempo((np.arange(1000)%25==0).astype(float))["bpm"],120)


if __name__=="__main__":
    unittest.main()
