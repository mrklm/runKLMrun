"""Tests du relais local (données synthétiques, dossier temporaire, port choisi par le système)."""
import gzip
import http.client
import json
import tempfile
import threading
import unittest
from pathlib import Path

import runklmrun_relais as relais

ORIGIN = 'https://mrklm.github.io'
NAME = 'runklmrun-synchro-tablette.json.gz'


class RelayTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name) / 'Synchro'
        self.root.mkdir()
        (self.root / '.stfolder').mkdir()
        self.server = relais.make_server(self.root, port=0)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.temp.cleanup()

    def request(self, method, path, body=None, headers=None, host=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        all_headers = {'Origin': ORIGIN}
        all_headers.update(headers or {})
        if host is not None:
            connection.putrequest(method, path, skip_host=True)
            connection.putheader('Host', host)
            for key, value in all_headers.items():
                if value is not None:
                    connection.putheader(key, value)
            if body is not None:
                connection.putheader('Content-Length', str(len(body)))
            connection.endheaders(body)
        else:
            connection.request(method, path, body=body, headers={k: v for k, v in all_headers.items() if v is not None})
        response = connection.getresponse()
        data = response.read()
        connection.close()
        return response, data

    def put(self, name, data, headers=None, **kwargs):
        all_headers = {'Content-Type': 'application/gzip'}
        all_headers.update(headers or {})
        return self.request('PUT', '/fichiers/' + name, body=data, headers=all_headers, **kwargs)

    def test_ping_annonce_le_service_avec_cors(self):
        response, data = self.request('GET', '/ping')
        self.assertEqual(response.status, 200)
        self.assertEqual(json.loads(data), {'ok': True, 'service': 'runklmrun-relais', 'version': relais.RELAY_VERSION})
        self.assertEqual(response.getheader('Access-Control-Allow-Origin'), ORIGIN)

    def test_preflight_autorise_le_reseau_local(self):
        response, _ = self.request('OPTIONS', '/fichiers/' + NAME, headers={'Access-Control-Request-Method': 'PUT'})
        self.assertEqual(response.status, 204)
        self.assertIn('PUT', response.getheader('Access-Control-Allow-Methods'))
        self.assertEqual(response.getheader('Access-Control-Allow-Private-Network'), 'true')

    def test_ecriture_puis_lecture_et_liste(self):
        content = gzip.compress(b'{"format":"runKLMrun-sync"}')
        response, _ = self.put(NAME, content)
        self.assertEqual(response.status, 200)
        self.assertEqual((self.root / 'runklmrun' / NAME).read_bytes(), content)
        response, data = self.request('GET', '/fichiers')
        files = json.loads(data)['files']
        self.assertEqual([f['name'] for f in files], [NAME])
        self.assertEqual(files[0]['size'], len(content))
        response, data = self.request('GET', '/fichiers/' + NAME)
        self.assertEqual(response.status, 200)
        self.assertEqual(data, content)

    def test_remplacement_sans_fichier_temporaire_restant(self):
        self.put(NAME, gzip.compress(b'ancien'))
        self.put(NAME, gzip.compress(b'nouveau'))
        folder = self.root / 'runklmrun'
        self.assertEqual(gzip.decompress((folder / NAME).read_bytes()), b'nouveau')
        self.assertEqual(sorted(p.name for p in folder.iterdir()), [NAME])

    def test_liste_ignore_les_autres_fichiers(self):
        folder = self.root / 'runklmrun'
        folder.mkdir()
        for name in ('.{}.tmp'.format(NAME), 'notes.txt', 'runklmrun-synchro-inspiron.sync-conflict-20261220.json.gz',
                     'runklmrun-synchro-inspiron (1).json.gz'):
            (folder / name).write_bytes(b'x')
        (folder / NAME).write_bytes(gzip.compress(b'ok'))
        _, data = self.request('GET', '/fichiers')
        self.assertEqual([f['name'] for f in json.loads(data)['files']], [NAME])

    def test_noms_refuses(self):
        for name in ('..%2F..%2Fsecret.json.gz', '../x.json.gz', 'autre.json.gz', 'runklmrun-synchro-.json.gz',
                     'runklmrun-synchro-Poste.json.gz', 'runklmrun-synchro-a.json', '.runklmrun-synchro-a.json.gz.tmp'):
            response, _ = self.put(name, gzip.compress(b'x'))
            self.assertIn(response.status, (400, 404), name)
            response, _ = self.request('GET', '/fichiers/' + name)
            self.assertIn(response.status, (400, 404), name)
        self.assertFalse((self.root / 'runklmrun').exists())

    def test_gzip_invalide_ou_tronque_refuse(self):
        complete = gzip.compress(b'{"x":1}' * 1000)
        for body in (b'pas du gzip', complete[:-8], complete + b'reste'):
            response, data = self.put(NAME, body)
            self.assertEqual(response.status, 400, data)
        self.assertFalse((self.root / 'runklmrun' / NAME).exists())

    def test_fichier_trop_volumineux_refuse(self):
        original = relais.MAX_FILE_BYTES
        relais.MAX_FILE_BYTES = 10
        try:
            response, _ = self.put(NAME, gzip.compress(b'contenu un peu long'))
        finally:
            relais.MAX_FILE_BYTES = original
        self.assertEqual(response.status, 413)

    def test_racine_syncthing_absente_jamais_creee(self):
        (self.root / '.stfolder').rmdir()
        response, _ = self.put(NAME, gzip.compress(b'x'))
        self.assertEqual(response.status, 503)
        response, _ = self.request('GET', '/fichiers')
        self.assertEqual(response.status, 503)
        self.assertFalse((self.root / 'runklmrun').exists())

    def test_origine_etrangere_refusee(self):
        response, _ = self.request('GET', '/fichiers', headers={'Origin': 'https://exemple.org'})
        self.assertEqual(response.status, 403)
        self.assertIsNone(response.getheader('Access-Control-Allow-Origin'))
        response, _ = self.put(NAME, gzip.compress(b'x'), headers={'Origin': 'https://exemple.org'})
        self.assertEqual(response.status, 403)
        self.assertFalse((self.root / 'runklmrun').exists())

    def test_hote_etranger_refuse(self):
        response, _ = self.request('GET', '/ping', host='attaquant.example:{}'.format(self.port))
        self.assertEqual(response.status, 403)

    def test_outil_local_sans_origine_accepte(self):
        response, _ = self.request('GET', '/ping', headers={'Origin': None})
        self.assertEqual(response.status, 200)
        self.assertIsNone(response.getheader('Access-Control-Allow-Origin'))

    def test_adresse_inconnue(self):
        response, _ = self.request('GET', '/autre')
        self.assertEqual(response.status, 404)


if __name__ == '__main__':
    unittest.main()
