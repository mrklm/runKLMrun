"""Tests de la passerelle WebKit (sans GTK : seule la fonction de traitement est appelée)."""
import base64
import gzip
import json
import tempfile
import unittest
from pathlib import Path

import runklmrun_passerelle as passerelle
import runklmrun_relais as relais

PAGE = 'https://mrklm.github.io/runKLMrun/#/parametres'
NAME = 'runklmrun-synchro-tablette.json.gz'


class BridgeTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name) / 'Synchro'
        (self.root / '.stfolder').mkdir(parents=True)
        self.store = relais.Store(self.root)

    def tearDown(self):
        self.temp.cleanup()

    def call(self, request, page=PAGE):
        return json.loads(passerelle.handle(json.dumps(request) if not isinstance(request, str) else request, page, self.store))

    def test_ping(self):
        self.assertEqual(self.call({'op': 'ping'}), {'ok': True, 'service': 'runklmrun-passerelle', 'version': 1})

    def test_ecriture_lecture_liste(self):
        content = gzip.compress(b'{"format":"runKLMrun-sync"}')
        reply = self.call({'op': 'write', 'name': NAME, 'data': base64.b64encode(content).decode()})
        self.assertEqual(reply, {'ok': True, 'name': NAME, 'size': len(content)})
        self.assertEqual((self.root / 'runklmrun' / NAME).read_bytes(), content)
        self.assertEqual([f['name'] for f in self.call({'op': 'list'})['files']], [NAME])
        self.assertEqual(base64.b64decode(self.call({'op': 'read', 'name': NAME})['data']), content)

    def test_autres_pages_refusees(self):
        for page in ('https://mrklm.github.io/clocklm/', 'https://mrklm.github.io/runKLMrunX/', 'http://192.168.1.200:5000/',
                     'file:///home/musse/page.html', None, 'https://exemple.org/runKLMrun/'):
            self.assertEqual(self.call({'op': 'ping'}, page=page)['status'], 403, page)
        for page in ('https://mrklm.github.io/runKLMrun/', 'https://mrklm.github.io/runKLMrun', 'https://mrklm.github.io/runKLMrun/#/courses'):
            self.assertTrue(self.call({'op': 'ping'}, page=page)['ok'], page)

    def test_noms_contenus_et_messages_refuses(self):
        self.assertEqual(self.call({'op': 'read', 'name': '../secret.json.gz'})['status'], 400)
        self.assertEqual(self.call({'op': 'write', 'name': NAME, 'data': 'pas du base64 !'})['status'], 400)
        self.assertEqual(self.call({'op': 'write', 'name': NAME, 'data': base64.b64encode(b'pas du gzip').decode()})['status'], 400)
        self.assertEqual(self.call({'op': 'read', 'name': NAME})['status'], 404)
        self.assertEqual(self.call('pas du json')['status'], 400)
        self.assertEqual(self.call({'op': 'supprimer', 'name': NAME})['status'], 404)
        self.assertFalse((self.root / 'runklmrun' / NAME).exists())

    def test_racine_syncthing_absente(self):
        (self.root / '.stfolder').rmdir()
        self.assertEqual(self.call({'op': 'list'})['status'], 503)
        self.assertFalse((self.root / 'runklmrun').exists())


if __name__ == '__main__':
    unittest.main()
