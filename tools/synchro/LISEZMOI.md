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

# Relais local (synchro automatique, en cours — étape 6 de `docs/sync/PLAN.md`)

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

## Tests

```sh
cd tools/synchro && python3 -m unittest test_runklmrun_relais
```

Le service de déplacement ci-dessus devient inutile une fois l'appli branchée sur le relais (étape 7) ; il sera retiré après l'essai réel.
