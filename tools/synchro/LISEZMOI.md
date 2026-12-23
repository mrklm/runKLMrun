# Outils de synchronisation runKLMrun

L'appli lit et écrit elle-même les fichiers de `~/Synchro/runklmrun/` (dossier synchronisé par Syncthing) :
- dans Firefox, par le **relais local** (Inspiron, Mac) ;
- dans la vue WebKitGTK du menu de la tablette, par la **passerelle** offerte par le menu.

L'ancien service qui déplaçait les exports depuis Téléchargements (`runklmrun-synchro.path`) a été retiré le 2026-12-20, une fois la synchro automatique validée sur les vrais postes. Pour le désinstaller d'un poste où il serait resté :

```sh
systemctl --user disable --now runklmrun-synchro.path
rm -f ~/.config/systemd/user/runklmrun-synchro.path ~/.config/systemd/user/runklmrun-synchro.service ~/.local/bin/runklmrun-deplacer-export
systemctl --user daemon-reload
```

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

Au début de la méthode qui quitte la page (retour au menu, avant `load_uri("about:blank")`), pour laisser runKLMrun finir l'envoi de ses modifications (5 s au plus ; sans effet pour les autres pages) :

```python
        try:
            import runklmrun_passerelle
            if runklmrun_passerelle.retenir_sortie(self.web, lambda: self.revenir_menu(_bouton)):
                return
        except Exception as erreur:
            print("Passerelle runKLMrun : retour immédiat", erreur)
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

Sur macOS, pas d'attente possible : la fermeture de session arrête Syncthing en même temps que les services (essai du 2026-12-23). Un fichier écrit juste avant l'extinction part au prochain allumage du Mac.

## macOS (mac-taf)

Relais seulement, en LaunchAgent (`fr.klm.runklmrun-relais`), journal dans `~/Library/Logs/runklmrun/`. Python 3 vient des outils de ligne de commande (`xcode-select --install`).

```sh
sh tools/synchro/macos/installer-macos.sh            # installe ou met à jour
sh tools/synchro/macos/installer-macos.sh --retirer  # retire
```

## Tests

```sh
cd tools/synchro && python3 -m unittest test_runklmrun_relais test_runklmrun_attente_envoi test_runklmrun_passerelle
```
