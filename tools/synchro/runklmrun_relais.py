#!/usr/bin/env python3
"""Relais local de synchronisation runKLMrun.

Permet à la page runKLMrun (GitHub Pages) de lire et d'écrire les fichiers
d'échange du dossier synchronisé par Syncthing, sans téléchargement ni
sélection manuelle. Le relais ne lit ni n'interprète les données : il
transporte des fichiers `runklmrun-synchro-<poste>.json.gz`, et le contrôle
d'intégrité reste dans l'appli.

Garde-fous :
- écoute sur 127.0.0.1 uniquement, en-tête Host contrôlé (rebinding DNS) ;
- requêtes d'un navigateur acceptées seulement depuis les origines autorisées ;
- noms de fichiers limités au motif des fichiers d'échange, taille plafonnée,
  contrôle gzip complet avant écriture, écriture atomique ;
- la racine Syncthing (~/Synchro, qui contient .stfolder) n'est jamais créée ;
- aucune suppression.

Bibliothèque standard seulement (Python 3.8 ou plus récent).
"""
import argparse
import json
import os
import re
import sys
import time
import threading
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

RELAY_VERSION = 1
DEFAULT_PORT = 47615
DEFAULT_ORIGINS = (
    'https://mrklm.github.io',
    'http://localhost:5173', 'http://127.0.0.1:5173',  # npm run dev
    'http://localhost:4173', 'http://127.0.0.1:4173',  # npm run preview
)
FILE_NAME = re.compile(r'^runklmrun-synchro-[a-z0-9]+(?:-[a-z0-9]+)*\.json\.gz$')
MAX_FILE_BYTES = 64 * 1024 * 1024
MAX_UNCOMPRESSED_BYTES = 512 * 1024 * 1024


class RelayError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def check_gzip(data):
    """Décompresse entièrement (sans tout garder en mémoire) pour refuser un fichier tronqué ou altéré."""
    if data[:2] != b'\x1f\x8b':
        raise RelayError(400, 'Le fichier n’est pas compressé au format gzip.')
    decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
    total = 0
    view = memoryview(data)
    try:
        for start in range(0, len(data), 1024 * 1024):
            chunk = view[start:start + 1024 * 1024]
            while chunk:
                total += len(decoder.decompress(chunk, 4 * 1024 * 1024))
                if total > MAX_UNCOMPRESSED_BYTES:
                    raise RelayError(413, 'Le fichier décompressé est trop volumineux.')
                chunk = decoder.unconsumed_tail
        total += len(decoder.flush())
    except zlib.error:
        raise RelayError(400, 'Le fichier gzip est altéré.')
    if not decoder.eof or decoder.unused_data:
        raise RelayError(400, 'Le fichier gzip est incomplet.')


class Store:
    """Accès au dossier d'échange ; `root` est le dossier Syncthing (doit contenir .stfolder)."""

    def __init__(self, root, folder='runklmrun'):
        self.root = Path(root)
        self.folder = self.root / folder
        self.lock = threading.Lock()

    def directory(self, create=False):
        if not (self.root / '.stfolder').is_dir():
            raise RelayError(503, 'Le dossier synchronisé est absent ({}/.stfolder introuvable).'.format(self.root))
        if create:
            self.folder.mkdir(exist_ok=True)
        return self.folder

    @staticmethod
    def check_name(name):
        if not FILE_NAME.match(name):
            raise RelayError(400, 'Nom de fichier refusé.')
        return name

    def list(self):
        folder = self.directory()
        if not folder.is_dir():
            return []
        files = []
        for entry in sorted(folder.iterdir()):
            if entry.is_file() and FILE_NAME.match(entry.name):
                stat = entry.stat()
                files.append({'name': entry.name, 'size': stat.st_size, 'modified': int(stat.st_mtime * 1000)})
        return files

    def read(self, name):
        path = self.directory() / self.check_name(name)
        if not path.is_file():
            raise RelayError(404, 'Fichier introuvable.')
        return path.read_bytes()

    def write(self, name, data):
        self.check_name(name)
        check_gzip(data)
        with self.lock:
            folder = self.directory(create=True)
            target = folder / name
            temporary = folder / '.{}.tmp'.format(name)
            try:
                with open(temporary, 'wb') as handle:
                    handle.write(data)
                    handle.flush()
                    os.fsync(handle.fileno())
                os.replace(temporary, target)
            finally:
                if temporary.exists():
                    temporary.unlink()
            try:
                descriptor = os.open(folder, os.O_RDONLY)
            except OSError:
                return
            try:
                os.fsync(descriptor)
            except OSError:
                pass
            finally:
                os.close(descriptor)


def make_handler(store, origins):
    class Handler(BaseHTTPRequestHandler):
        server_version = 'runklmrun-relais/{}'.format(RELAY_VERSION)
        protocol_version = 'HTTP/1.1'

        def log_message(self, format, *args):
            sys.stderr.write('{} {} {}\n'.format(time.strftime('%Y-%m-%d %H:%M:%S'), self.command, format % args))

        def origin(self):
            return self.headers.get('Origin')

        def guard(self):
            port = self.server.server_address[1]
            if self.headers.get('Host') not in ('127.0.0.1:{}'.format(port), 'localhost:{}'.format(port)):
                raise RelayError(403, 'Hôte refusé.')
            origin = self.origin()
            # Un navigateur envoie toujours Origin sur une requête d'un autre site ; sans Origin, c'est un outil local.
            if origin is not None and origin not in origins:
                raise RelayError(403, 'Origine refusée.')

        def cors(self):
            origin = self.origin()
            if origin in origins:
                self.send_header('Access-Control-Allow-Origin', origin)
                self.send_header('Vary', 'Origin')

        def reply(self, status, body=b'', content_type='application/json; charset=utf-8'):
            self.send_response(status)
            self.cors()
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            if self.command != 'HEAD':
                self.wfile.write(body)

        def json(self, status, value):
            self.reply(status, json.dumps(value, ensure_ascii=False).encode('utf-8'))

        def route(self, action):
            try:
                self.guard()
                action()
            except RelayError as error:
                self.close_connection = True
                self.json(error.status, {'error': error.message})
            except Exception as error:  # noqa: BLE001 — le relais ne doit pas s'arrêter sur une requête
                self.close_connection = True
                sys.stderr.write('Erreur inattendue : {!r}\n'.format(error))
                self.json(500, {'error': 'Erreur interne du relais.'})

        def file_name(self):
            prefix = '/fichiers/'
            path = self.path.split('?', 1)[0]
            if not path.startswith(prefix):
                return None
            return path[len(prefix):]

        def do_OPTIONS(self):
            def action():
                self.send_response(204)
                self.cors()
                self.send_header('Access-Control-Allow-Methods', 'GET, PUT')
                self.send_header('Access-Control-Allow-Headers', 'Content-Type')
                self.send_header('Access-Control-Allow-Private-Network', 'true')
                self.send_header('Access-Control-Max-Age', '600')
                self.send_header('Content-Length', '0')
                self.end_headers()
            self.route(action)

        def do_GET(self):
            def action():
                path = self.path.split('?', 1)[0]
                if path == '/ping':
                    self.json(200, {'ok': True, 'service': 'runklmrun-relais', 'version': RELAY_VERSION})
                elif path == '/fichiers':
                    self.json(200, {'files': store.list()})
                elif self.file_name() is not None:
                    self.reply(200, store.read(self.file_name()), 'application/gzip')
                else:
                    raise RelayError(404, 'Adresse inconnue.')
            self.route(action)

        def do_PUT(self):
            def action():
                name = self.file_name()
                if name is None:
                    raise RelayError(404, 'Adresse inconnue.')
                Store.check_name(name)
                length = self.headers.get('Content-Length')
                if length is None or not length.isdigit():
                    raise RelayError(411, 'Longueur du fichier manquante.')
                if int(length) > MAX_FILE_BYTES:
                    raise RelayError(413, 'Le fichier est trop volumineux.')
                data = self.rfile.read(int(length))
                if len(data) != int(length):
                    raise RelayError(400, 'Fichier reçu incomplet.')
                store.write(name, data)
                self.json(200, {'ok': True, 'name': name, 'size': len(data)})
            self.route(action)

    return Handler


def make_server(root, port=DEFAULT_PORT, origins=DEFAULT_ORIGINS):
    store = Store(root)
    server = ThreadingHTTPServer(('127.0.0.1', port), make_handler(store, frozenset(origins)))
    server.daemon_threads = True
    return server


def main(argv=None):
    parser = argparse.ArgumentParser(description='Relais local de synchronisation runKLMrun.')
    parser.add_argument('--racine', default=os.environ.get('RUNKLMRUN_SYNCHRO_RACINE', str(Path.home() / 'Synchro')),
                        help='dossier Syncthing (contient .stfolder) ; par défaut ~/Synchro')
    parser.add_argument('--port', type=int, default=DEFAULT_PORT)
    args = parser.parse_args(argv)
    try:
        server = make_server(args.racine, args.port)
    except OSError as error:
        sys.stderr.write('Impossible d’écouter sur 127.0.0.1:{} : {}\n'.format(args.port, error))
        return 1
    sys.stderr.write('Relais runKLMrun sur http://127.0.0.1:{}, dossier {}/runklmrun\n'.format(args.port, args.racine))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
