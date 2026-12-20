"""Tests de l'attente à l'extinction (Syncthing simulé, aucune vraie configuration lue)."""
import tempfile
import unittest
from pathlib import Path

import runklmrun_attente_envoi as attente

ME, NAS, TABLETTE, AUTRE = 'MOI', 'NAS', 'TABLETTE', 'HORS-DOSSIER'


class FakeApi:
    def __init__(self, connected, needs, fail_scan=False):
        self.connected = connected
        self.needs = needs  # appareil -> liste de besoins successifs (le dernier se répète)
        self.fail_scan = fail_scan
        self.scans = []

    def call(self, path, method='GET', **query):
        if path == '/rest/db/scan':
            if self.fail_scan:
                raise OSError('refus')
            self.scans.append(query)
            return None
        if path == '/rest/system/status':
            return {'myID': ME}
        if path.startswith('/rest/config/folders/'):
            return {'devices': [{'deviceID': ME}, {'deviceID': NAS}, {'deviceID': TABLETTE}]}
        if path == '/rest/system/connections':
            return {'connections': {device: {'connected': device in self.connected} for device in (NAS, TABLETTE, AUTRE)}}
        if path == '/rest/db/completion':
            queue = self.needs[query['device']]
            need = queue.pop(0) if len(queue) > 1 else queue[0]
            return {'needBytes': need, 'needItems': 1 if need else 0, 'needDeletes': 0}
        raise AssertionError(path)


class Clock:
    def __init__(self):
        self.now = 0.0

    def __call__(self):
        return self.now

    def sleep(self, seconds):
        self.now += seconds


def run(api, timeout=30):
    clock = Clock()
    messages = []
    result = attente.wait_for_upload(api, 'synchro-applis', 'runklmrun', timeout, clock=clock, sleep=clock.sleep, log=messages.append)
    return result, clock.now, messages


class WaitTest(unittest.TestCase):
    def test_termine_des_que_le_nas_a_tout_recu(self):
        api = FakeApi({NAS, AUTRE}, {NAS: [500, 200, 0]})
        result, elapsed, _ = run(api)
        self.assertTrue(result)
        self.assertEqual(elapsed, 2)
        self.assertEqual(api.scans, [{'folder': 'synchro-applis', 'sub': 'runklmrun'}])

    def test_attend_tous_les_appareils_connectes_du_dossier(self):
        result, elapsed, _ = run(FakeApi({NAS, TABLETTE}, {NAS: [0], TABLETTE: [10, 10, 10, 0]}))
        self.assertTrue(result)
        self.assertEqual(elapsed, 3)

    def test_delai_respecte_sans_appareil_connecte(self):
        result, elapsed, messages = run(FakeApi(set(), {}), timeout=5)
        self.assertFalse(result)
        self.assertEqual(elapsed, 5)
        self.assertIn('aucun appareil connecté', messages[-1])

    def test_delai_respecte_si_le_transfert_traine(self):
        result, elapsed, _ = run(FakeApi({NAS}, {NAS: [100]}), timeout=4)
        self.assertFalse(result)
        self.assertEqual(elapsed, 4)

    def test_examen_refuse_n_empeche_pas_l_attente(self):
        result, _, messages = run(FakeApi({NAS}, {NAS: [0]}, fail_scan=True))
        self.assertTrue(result)
        self.assertIn('Examen du dossier impossible', messages[0])


class ConfigTest(unittest.TestCase):
    def test_lecture_de_l_adresse_et_de_la_cle(self):
        with tempfile.TemporaryDirectory() as folder:
            missing = Path(folder) / 'absent.xml'
            config = Path(folder) / 'config.xml'
            config.write_text('<configuration><gui tls="false"><address>127.0.0.1:8384</address><apikey>cle-de-test</apikey></gui></configuration>')
            self.assertEqual(attente.read_api([missing, config]), ('http://127.0.0.1:8384', 'cle-de-test'))

    def test_configuration_absente_ou_sans_cle(self):
        with tempfile.TemporaryDirectory() as folder:
            config = Path(folder) / 'config.xml'
            config.write_text('<configuration><gui><address>127.0.0.1:8384</address></gui></configuration>')
            self.assertIsNone(attente.read_api([Path(folder) / 'absent.xml', config]))


if __name__ == '__main__':
    unittest.main()
