"""Passerelle de synchronisation runKLMrun pour une vue WebKitGTK (menu de la tablette).

WebKitGTK refuse qu'une page https://mrklm.github.io contacte le relais local en
http://127.0.0.1. Le programme qui héberge la vue web (le menu à tuiles) offre alors
à runKLMrun un canal de messages WebKit, `runklmrunSync`, qui fait le même travail
que le relais, avec les mêmes garde-fous (`runklmrun_relais.Store`) :
fichiers `runklmrun-synchro-<poste>.json.gz` seulement, contrôle gzip, écriture
atomique, jamais de création de ~/Synchro, aucune suppression.

Le canal ne répond qu'à la page runKLMrun : toute autre page affichée dans la
même vue (autres tuiles du menu) reçoit un refus.

Utilisation dans le programme hôte, après la création de la vue :
    import runklmrun_passerelle
    runklmrun_passerelle.installer(vue_web)

Messages (texte JSON) et réponses (texte JSON) :
    {"op": "ping"}                          -> {"ok": true, "service": "runklmrun-passerelle", "version": 1}
    {"op": "list"}                          -> {"files": [{"name", "size", "modified"}]}
    {"op": "read", "name": n}               -> {"data": <base64>}
    {"op": "write", "name": n, "data": b64} -> {"ok": true, "name": n, "size": taille}
    erreur                                  -> {"error": message, "status": code}
"""
import base64
import binascii
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import runklmrun_relais as relais  # noqa: E402  (installé à côté de ce fichier)

HANDLER = 'runklmrunSync'
VERSION = 1
PAGE_PREFIXES = ('https://mrklm.github.io/runKLMrun/', 'https://mrklm.github.io/runKLMrun#')


def allowed_page(uri):
    return bool(uri) and (uri.startswith(PAGE_PREFIXES) or uri == 'https://mrklm.github.io/runKLMrun')


def handle(message, page_uri, store):
    """Traite un message texte et renvoie la réponse texte (fonction pure, sans GTK)."""
    try:
        if not allowed_page(page_uri):
            raise relais.RelayError(403, 'Page non autorisée.')
        try:
            request = json.loads(message)
        except (TypeError, ValueError):
            raise relais.RelayError(400, 'Message invalide.')
        if not isinstance(request, dict):
            raise relais.RelayError(400, 'Message invalide.')
        op = request.get('op')
        if op == 'ping':
            return json.dumps({'ok': True, 'service': 'runklmrun-passerelle', 'version': VERSION})
        if op == 'list':
            return json.dumps({'files': store.list()}, ensure_ascii=False)
        name = request.get('name')
        if not isinstance(name, str):
            raise relais.RelayError(400, 'Nom de fichier refusé.')
        if op == 'read':
            return json.dumps({'data': base64.b64encode(store.read(name)).decode('ascii')})
        if op == 'write':
            encoded = request.get('data')
            if not isinstance(encoded, str) or len(encoded) > relais.MAX_FILE_BYTES * 4 // 3 + 4:
                raise relais.RelayError(413, 'Le fichier est trop volumineux.')
            try:
                data = base64.b64decode(encoded, validate=True)
            except (binascii.Error, ValueError):
                raise relais.RelayError(400, 'Contenu du fichier invalide.')
            store.write(name, data)
            return json.dumps({'ok': True, 'name': name, 'size': len(data)})
        raise relais.RelayError(404, 'Opération inconnue.')
    except relais.RelayError as error:
        return json.dumps({'error': error.message, 'status': error.status}, ensure_ascii=False)
    except Exception as error:  # noqa: BLE001 — la vue web ne doit jamais rester sans réponse
        sys.stderr.write('Passerelle runKLMrun : erreur inattendue {!r}\n'.format(error))
        return json.dumps({'error': 'Erreur interne de la passerelle.', 'status': 500})


def installer(view, root=None):
    """Branche le canal sur la vue WebKit (WebKitGTK 6) ; sans effet si l'API manque."""
    import gi
    gi.require_version('JavaScriptCore', '6.0')
    from gi.repository import JavaScriptCore
    store = relais.Store(root or os.environ.get('RUNKLMRUN_SYNCHRO_RACINE', str(Path.home() / 'Synchro')))
    manager = view.get_user_content_manager()

    def received(_manager, value, reply):
        reply.return_value(JavaScriptCore.Value.new_string(value.get_context(), handle(value.to_string(), view.get_uri(), store)))
        return True

    if not manager.register_script_message_handler_with_reply(HANDLER, None):
        return False
    manager.connect('script-message-with-reply-received::' + HANDLER, received)
    return True
