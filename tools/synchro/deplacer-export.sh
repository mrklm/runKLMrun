#!/bin/sh
# Déplace les fichiers de synchronisation runKLMrun téléchargés par Firefox
# vers le dossier synchronisé par Syncthing. Ne touche à aucun autre fichier.
#   Source      : dossier de téléchargement (xdg-user-dir DOWNLOAD)
#   Destination : ~/Synchro/runklmrun/ (RUNKLMRUN_SYNCHRO pour un autre chemin)
# La racine ~/Synchro n'est jamais créée : si elle manque (dossier Syncthing absent),
# rien n'est déplacé.
set -eu

source_dir=${RUNKLMRUN_TELECHARGEMENTS:-$(xdg-user-dir DOWNLOAD 2>/dev/null || printf '%s/Téléchargements' "$HOME")}
root=${RUNKLMRUN_SYNCHRO_RACINE:-$HOME/Synchro}
target=${RUNKLMRUN_SYNCHRO:-$root/runklmrun}

if [ ! -d "$root/.stfolder" ]; then
  echo "Dossier Syncthing absent ($root/.stfolder) : rien n'est déplacé." >&2
  exit 0
fi
mkdir -p "$target"

# Du plus ancien au plus récent : le dernier export l'emporte.
ls -1tr "$source_dir" 2>/dev/null | grep -E '^runklmrun-synchro-[a-z0-9-]+( ?\([0-9]+\))?\.json\.gz$' | while IFS= read -r name; do
  # Firefox ajoute « (1) » quand un fichier du même nom existe déjà.
  clean=$(printf '%s' "$name" | sed -E 's/ ?\([0-9]+\)(\.json\.gz)$/\1/')
  tmp="$target/.$clean.tmp"
  cp -- "$source_dir/$name" "$tmp"
  # Contrôle gzip complet avant de remplacer le fichier synchronisé.
  if gzip -t -- "$tmp" 2>/dev/null; then
    mv -f -- "$tmp" "$target/$clean"
    rm -f -- "$source_dir/$name"
    echo "Déplacé : $name -> $target/$clean"
  else
    rm -f -- "$tmp"
    mv -f -- "$source_dir/$name" "$source_dir/$name.invalide"
    echo "Ignoré (fichier incomplet ou altéré), renommé en $name.invalide" >&2
  fi
done
