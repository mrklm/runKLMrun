#!/usr/bin/env python3
"""À l'extinction : attendre que Syncthing ait transmis le dossier synchronisé.

Lancé par l'unité systemd runklmrun-attente-envoi.service au moment où la
session se ferme. Demande à Syncthing (API locale) un examen immédiat du
dossier runklmrun, puis attend que chaque appareil connecté qui partage le
dossier (le NAS en premier lieu) n'ait plus rien à recevoir de ce poste.
Ne bloque jamais l'extinction au-delà du délai (30 s par défaut) et se termine
toujours avec succès : un fichier non transmis partira au prochain allumage.

La clé de l'API est lue dans la configuration locale de Syncthing et n'est
jamais affichée. Bibliothèque standard seulement.
"""
import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ElementTree
from pathlib import Path

DEFAULT_FOLDER = 'synchro-applis'
DEFAULT_SUBFOLDER = 'runklmrun'
DEFAULT_TIMEOUT = 30.0


def config_candidates():
    state = os.environ.get('XDG_STATE_HOME', str(Path.home() / '.local' / 'state'))
    config = os.environ.get('XDG_CONFIG_HOME', str(Path.home() / '.config'))
    return [Path(state) / 'syncthing' / 'config.xml', Path(config) / 'syncthing' / 'config.xml',
            Path.home() / 'Library' / 'Application Support' / 'Syncthing' / 'config.xml']


def read_api(paths):
    """Adresse et clé de l'API locale, ou None si Syncthing n'est pas configuré."""
    for path in paths:
        if not Path(path).is_file():
            continue
        gui = ElementTree.parse(path).getroot().find('gui')
        if gui is None:
            continue
        key = (gui.findtext('apikey') or '').strip()
        address = (gui.findtext('address') or '127.0.0.1:8384').strip()
        if not key:
            continue
        scheme = 'https' if gui.get('tls') == 'true' else 'http'
        if '://' not in address:
            address = '{}://{}'.format(scheme, address)
        return address.rstrip('/'), key
    return None


class Syncthing:
    def __init__(self, address, key, request_timeout=10.0):
        self.address = address
        self.key = key
        self.request_timeout = request_timeout

    def call(self, path, method='GET', **query):
        url = '{}{}'.format(self.address, path)
        if query:
            url += '?' + urllib.parse.urlencode(query)
        request = urllib.request.Request(url, method=method, headers={'X-API-Key': self.key})
        with urllib.request.urlopen(request, timeout=self.request_timeout) as response:
            body = response.read()
        return json.loads(body) if body else None


def pending_devices(api, folder):
    """Appareils connectés qui partagent le dossier et attendent encore des données de ce poste."""
    me = api.call('/rest/system/status')['myID']
    sharing = {entry['deviceID'] for entry in api.call('/rest/config/folders/' + urllib.parse.quote(folder, safe=''))['devices']}
    connections = api.call('/rest/system/connections')['connections']
    connected = [device for device, state in connections.items() if state.get('connected') and device in sharing and device != me]
    waiting = []
    for device in connected:
        completion = api.call('/rest/db/completion', folder=folder, device=device)
        if completion.get('needBytes', 0) or completion.get('needItems', 0) or completion.get('needDeletes', 0):
            waiting.append(device)
    return connected, waiting


def wait_for_upload(api, folder, subfolder, timeout, clock=time.monotonic, sleep=time.sleep, log=print):
    deadline = clock() + timeout
    try:
        api.call('/rest/db/scan', method='POST', folder=folder, sub=subfolder)
    except (OSError, ValueError) as error:
        log('Examen du dossier impossible ({}), attente quand même.'.format(type(error).__name__))
    while True:
        try:
            connected, waiting = pending_devices(api, folder)
            if connected and not waiting:
                log('Fichiers transmis à {} appareil(s) connecté(s).'.format(len(connected)))
                return True
            reason = 'aucun appareil connecté' if not connected else '{} appareil(s) en cours de réception'.format(len(waiting))
        except (OSError, ValueError, KeyError) as error:
            reason = 'API Syncthing indisponible ({})'.format(type(error).__name__)
        if clock() >= deadline:
            log('Délai écoulé ({}) : le fichier partira au prochain allumage.'.format(reason))
            return False
        sleep(1.0)


def main(argv=None):
    parser = argparse.ArgumentParser(description='Attendre que Syncthing ait transmis les fichiers runKLMrun.')
    parser.add_argument('--dossier', default=DEFAULT_FOLDER, help='identifiant du dossier Syncthing')
    parser.add_argument('--sous-dossier', default=DEFAULT_SUBFOLDER)
    parser.add_argument('--delai', type=float, default=DEFAULT_TIMEOUT, help='attente maximale en secondes')
    args = parser.parse_args(argv)
    try:
        api = read_api(config_candidates())
    except (OSError, ElementTree.ParseError):
        api = None
    if api is None:
        print('Configuration Syncthing introuvable : rien à attendre.', file=sys.stderr)
        return 0
    wait_for_upload(Syncthing(*api), args.dossier, args.sous_dossier, args.delai)
    return 0


if __name__ == '__main__':
    sys.exit(main())
