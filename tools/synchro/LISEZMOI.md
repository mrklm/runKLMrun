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
