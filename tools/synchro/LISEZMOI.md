# Export de synchronisation vers le dossier Syncthing (Linux)

Firefox enregistre le fichier de synchronisation dans les téléchargements ; une page web ne peut pas choisir un autre dossier. Ce service utilisateur systemd déplace aussitôt `runklmrun-synchro-*.json.gz` vers `~/Synchro/runklmrun/`, en retirant le suffixe « (1) » ajouté par Firefox, après un contrôle gzip. Un fichier illisible est renommé en `.invalide` et laissé sur place. Aucun autre fichier n'est touché ; la racine `~/Synchro` n'est jamais créée (elle doit contenir `.stfolder`).

## Installation (par poste)

```sh
install -Dm755 tools/synchro/deplacer-export.sh ~/.local/bin/runklmrun-deplacer-export
install -Dm644 tools/synchro/runklmrun-synchro.path tools/synchro/runklmrun-synchro.service -t ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now runklmrun-synchro.path
```

Si le dossier de téléchargement ne s'appelle pas `Téléchargements` (`xdg-user-dir DOWNLOAD`), adapter `PathChanged` dans le fichier `.path` installé.

## Vérification et retrait

```sh
systemctl --user status runklmrun-synchro.path
journalctl --user -u runklmrun-synchro.service -n 20
systemctl --user disable --now runklmrun-synchro.path   # retrait
```

Pour l'import, choisir une fois `~/Synchro/runklmrun/` dans la fenêtre de sélection : elle s'en souvient ensuite.

# Relais local (synchro automatique, utilisé par l'appli depuis la v1.11.0)

`runklmrun_relais.py` permet à la page runKLMrun de lire et d'écrire directement les fichiers de `~/Synchro/runklmrun/`, sans téléchargement ni import manuel. Il écoute uniquement sur `127.0.0.1:47615`, n'accepte que la page runKLMrun (et le serveur de développement), ne connaît que les fichiers `runklmrun-synchro-<poste>.json.gz`, vérifie le gzip avant d'écrire (écriture atomique), ne supprime rien et ne crée jamais `~/Synchro`. Bibliothèque standard Python seulement.

Firefox demande une fois par poste l'autorisation « accès au réseau local » pour la page runKLMrun.

## Installation (Linux, par poste)

```sh
install -Dm755 tools/synchro/runklmrun_relais.py ~/.local/bin/runklmrun-relais
install -Dm644 tools/synchro/runklmrun-relais.service -t ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now runklmrun-relais.service
curl -s http://127.0.0.1:47615/ping
```

## Passerelle pour une vue WebKitGTK (menu de la tablette)

WebKitGTK refuse qu'une page `https://mrklm.github.io` contacte `http://127.0.0.1` : le relais y est injoignable. `runklmrun_passerelle.py` offre à la place un canal de messages WebKit (`runklmrunSync`) au programme qui affiche la vue web. Il utilise le même code de dossier que le relais (`runklmrun_relais.Store`) et ne répond qu'à la page runKLMrun. L'appli choisit d'elle-même la passerelle si elle existe, le relais sinon.

```sh
install -Dm644 tools/synchro/runklmrun_relais.py tools/synchro/runklmrun_passerelle.py -t ~/.local/share/runklmrun/
```

Dans le programme hôte, juste après la création de la vue web (`self.web = WebKit.WebView(...)`) :

```python
        # Synchronisation runKLMrun : passerelle vers ~/Synchro/runklmrun (WebKit bloque le relais http local).
        try:
            import sys
            sys.path.insert(0, os.path.expanduser("~/.local/share/runklmrun"))
            import runklmrun_passerelle
            runklmrun_passerelle.installer(self.web)
        except Exception as erreur:   # passerelle absente ou en défaut : le menu fonctionne sans
            print("Passerelle runKLMrun indisponible :", erreur, file=sys.stderr)
```

## Attente à l'extinction

`runklmrun_attente_envoi.py` s'exécute quand la session se ferme : il demande à Syncthing d'examiner tout de suite `~/Synchro/runklmrun`, puis attend que les appareils connectés qui partagent le dossier (le NAS en premier lieu) aient tout reçu de ce poste. Il n'attend jamais plus de 30 secondes et ne fait jamais échouer l'extinction : un fichier non transmis partira au prochain allumage. Il lit la clé de l'API locale dans la configuration de Syncthing, sans l'afficher.

```sh
install -Dm755 tools/synchro/runklmrun_attente_envoi.py ~/.local/bin/runklmrun-attente-envoi
install -Dm644 tools/synchro/runklmrun-attente-envoi.service -t ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now runklmrun-attente-envoi.service
runklmrun-attente-envoi --delai 10              # essai manuel
journalctl --user -u runklmrun-attente-envoi -b -1   # après un redémarrage : ce qui s'est passé à l'extinction
```

## Tests

```sh
cd tools/synchro && python3 -m unittest test_runklmrun_relais test_runklmrun_attente_envoi test_runklmrun_passerelle
```

Le service de déplacement ci-dessus devient inutile une fois l'appli branchée sur le relais (étape 7) ; il sera retiré après l'essai réel.
