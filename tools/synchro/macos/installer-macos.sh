#!/bin/sh
# Installe sur macOS le relais local runKLMrun comme LaunchAgent de l'utilisateur.
# À lancer depuis n'importe où : ./installer-macos.sh — retrait : ./installer-macos.sh --retirer
#
# Pas d'attente d'envoi à l'extinction sur macOS : la fermeture de session arrête Syncthing en même
# temps que les LaunchAgents (essai du 2026-12-23). Un fichier écrit juste avant l'extinction part
# au prochain allumage. L'installeur retire l'ancien LaunchAgent d'attente s'il est présent.
set -eu

ici=$(cd "$(dirname "$0")/.." && pwd)
dest="$HOME/.local/share/runklmrun"
agents="$HOME/Library/LaunchAgents"
journaux="$HOME/Library/Logs/runklmrun"
python=${PYTHON:-/usr/bin/python3}
domaine="gui/$(id -u)"
relais=fr.klm.runklmrun-relais
attente=fr.klm.runklmrun-attente-envoi

retirer() {
  for label in "$relais" "$attente"; do
    launchctl bootout "$domaine/$label" 2>/dev/null || true
    rm -f "$agents/$label.plist"
  done
}

if [ "${1:-}" = "--retirer" ]; then
  retirer
  echo "Services runKLMrun retirés (les fichiers de $dest sont conservés)."
  exit 0
fi

if ! "$python" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)' 2>/dev/null; then
  echo "Python 3.8 ou plus récent est nécessaire ($python). Installez les outils de ligne de commande : xcode-select --install" >&2
  exit 1
fi
if [ ! -d "$HOME/Synchro/.stfolder" ]; then
  echo "Dossier Syncthing absent ($HOME/Synchro/.stfolder) : rien n'est installé." >&2
  exit 1
fi

mkdir -p "$dest" "$agents" "$journaux"
install -m 644 "$ici/runklmrun_relais.py" "$dest/"
rm -f "$dest/runklmrun_attente_envoi.py"

# plist(label, script, arguments supplémentaires…, garder_actif)
ecrire_plist() {
  label=$1 script=$2 garder=$3 extra=${4:-}
  {
    printf '%s\n' '<?xml version="1.0" encoding="UTF-8"?>' \
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">' \
      '<plist version="1.0"><dict>' \
      "  <key>Label</key><string>$label</string>" \
      '  <key>ProgramArguments</key><array>' \
      "    <string>$python</string><string>-I</string><string>$dest/$script</string>"
    [ -n "$extra" ] && printf '    <string>%s</string>\n' "$extra"
    printf '%s\n' '  </array>' \
      '  <key>RunAtLoad</key><true/>' \
      "  <key>KeepAlive</key><$garder/>" \
      '  <key>ExitTimeOut</key><integer>40</integer>' \
      "  <key>StandardErrorPath</key><string>$journaux/$label.log</string>" \
      "  <key>StandardOutPath</key><string>$journaux/$label.log</string>" \
      '</dict></plist>'
  } > "$agents/$label.plist"
  plutil -lint "$agents/$label.plist" >/dev/null
}

retirer
ecrire_plist "$relais" runklmrun_relais.py true
launchctl bootstrap "$domaine" "$agents/$relais.plist"

sleep 1
if curl -s -m 3 http://127.0.0.1:47615/ping | grep -q runklmrun-relais; then
  echo "Relais runKLMrun actif sur http://127.0.0.1:47615."
else
  echo "Le relais ne répond pas : voir $journaux/$relais.log" >&2
  exit 1
fi
