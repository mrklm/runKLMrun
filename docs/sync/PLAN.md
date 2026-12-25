# Synchronisation multiposte — plan validé

Validé le 19/12/2026. Postes : Inspiron (Linux) et Mac, Firefox partout, jamais utilisés en même temps.

## Décisions

- **Échange par fichier**, un fichier par poste, déposé dans `~/Synchro/runklmrun/` et transporté par Syncthing (réseau local uniquement). Firefox n'offre pas d'accès automatique à un dossier : export par téléchargement (« Toujours demander où enregistrer »), import par sélection du fichier.
- **Hors de la maison** : pas d'échange, rattrapage au retour.
- **Tous les profils** sont synchronisés, création et suppression comprises. Le **pseudonyme est synchronisé** ; la restauration d'une sauvegarde ordinaire, elle, ne le restaure toujours pas.
- **Raccordement du Mac** : son Firefox est vide ; il adopte le fichier de l'Inspiron. Un poste qui a déjà des données ne fusionne jamais à l'aveugle au premier raccordement : l'appli s'arrête et explique.
- **Conflits** tranchés au cas par cas par la personne : « garder la version de ce poste » ou « prendre celle de l'autre poste ».
- **Suggestions du Coach V2** synchronisées (elles portent les réponses et associations).
- **Pas d'import entre postes** tant que la fusion complète n'est pas livrée : la fusion actuelle n'ajoute que les éléments absents.

## Modèle

- **Vecteurs de versions** par élément (`{poste: compteur}`), jamais de dates pour décider : insensible aux horloges, correct pour A → B → A et pour 3 postes ou plus.
- **Suivi par empreinte, au moment de l'export ou de l'import** (`recordLocalChanges`) : empreinte SHA-256 du JSON canonique ; changement → compteur du poste incrémenté ; disparition → pierre tombale. Aucune fonction d'écriture existante n'est modifiée.
- **Fusion** (`planMerge`) : version reçue qui descend de la locale → appliquée ; locale plus récente → conservée ; concurrentes au contenu identique → réunies sans conflit ; sinon conflit. Deux suppressions concurrentes gardent la date la plus ancienne.
- **Résolution** (`resolveConflict`) : la version retenue descend des deux et le poste qui tranche incrémente son compteur, pour que les autres l'adoptent sans nouveau conflit.
- **Détails (GPS, courbes)** : non versionnés. Ils ne changent jamais après import (identifiant = empreinte du fichier) ; on réunit ceux des deux postes en respectant la limite des 30 jours. Jamais de pierre tombale : la conservation automatique d'un poste n'efface rien sur l'autre.

Types suivis : fiche du profil (registre), sortie, paire, association paire–sortie, réglage des chaussures, profil du Coach, configuration du Coach évolutif, planning, suggestions V1 et V2.

## Stockage : base séparée `runklmrun-sync`

Aucune base existante ne change de version (`runklmrun`, `runklmrun-user-…`, `runklmrun-profiles`). Créée à la première action de synchro, jamais au démarrage. La supprimer désactive la synchro sans toucher aux données de course.

| Magasin | Clé | Contenu |
|---|---|---|
| `device` | `'local'` | identifiant du poste (UUID), nom du poste, date du dernier export, fichiers importés (poste d'origine, date, empreinte) |
| `records` | `[profil, type, identifiant]` | empreinte au dernier export ou import, vecteur de versions, date de suppression pour une pierre tombale |
| `pending` | profil | indicateur « modifié depuis le dernier export » (rappel) |

Seule écriture hors des actions de synchro : l'indicateur `pending`, alimenté par l'abonnement existant `storageChanges`.

## Fichier d'échange

Document distinct des sauvegardes : `runKLMrun-sync`, version 1 (`src/core/sync/exchange.ts`), et non une sauvegarde au format 12 comme prévu d'abord. Il couvre tous les profils, ce que le format de sauvegarde (un profil) ne permet pas, et la restauration ordinaire le refuse au lieu de l'interpréter à moitié. Contenu : identifiant et nom du poste, chaque élément avec son vecteur de versions (les pierres tombales sans contenu), et les détails encore dans la limite de conservation, rangés par profil. Signé (SHA-256 du JSON canonique sans `integrity`) et compressé en gzip. Nom stable par poste : `runklmrun-synchro-<poste>.json.gz`.

## Étapes

1. **Fondations pures** — `src/core/sync/` : vecteurs, registre, fusion, résolution. Tests unitaires et simulations de 2, 3 et 4 postes (ordre aléatoire, horloges fausses, conflits tranchés au hasard), qui doivent converger. ✅
2. **Base `runklmrun-sync`** et lecture des éléments de tous les profils (clés, empreintes) — `src/storage/sync-database.ts`, `src/storage/sync-records.ts`, `src/core/sync/records.ts`. Le champ local `revision` est exclu du contenu comparé et transporté ; il sera recalculé à l’application d’une version reçue. ✅
3. **Export pour synchronisation** et rappel « non exporté » (v1.8.0). Le rappel ignore un simple changement de profil actif et ne perd pas une saisie faite pendant un export. ✅
4. **Import et fusion** (v1.9.0) — `src/core/sync/apply.ts`, `src/storage/sync-import.ts`, `src/components/SyncImport.tsx`. Aperçu avant application, conflits au cas par cas, une transaction par profil avec contrôle que rien n'a changé depuis l'aperçu, création, mise à jour et suppression de profils (identifiant conservé). Révisions locales recalculées ; suggestions V2 en double : celle qui porte une réponse est conservée, sinon la reçue remplace la locale ; une seule paire par défaut ; associations orphelines retirées. Premier raccordement : profils vides du poste retirés après adoption. Court silence du rappel après un import, qui n'est posé que s'il reste quelque chose à exporter. Tests : deux postes simulés (IndexedDB distincts) et test navigateur à deux contextes. ✅
5. **Essai réel** par Klm, le 2026-12-20, entre l'Inspiron et la tablette Acer (Fedora) : premier raccordement de la tablette vide, sortie TEST saisie sur la tablette et retrouvée sur l'Inspiron, modification de TEST sur l'Inspiron retrouvée sur la tablette. ✅ La suppression n'a pas pu être essayée : l'interface ne permet pas de supprimer une sortie (couverte par les tests unitaires). Les exports sont déplacés de Téléchargements vers `~/Synchro/runklmrun/` par un service utilisateur systemd (`tools/synchro/`).

## Synchro automatique par relais local — validé le 2026-12-20

Constat après l'étape 5 : l'échange manuel (télécharger, déplacer, importer) est trop lourd pour un usage quotidien. Essai de faisabilité du 2026-12-20 sur l'Inspiron : depuis https://mrklm.github.io, Firefox demande une fois l'autorisation « accès au réseau local », puis la page joint un service sur `127.0.0.1` (`RÉSULTAT { ok: true }`). L'appli peut donc rester sur GitHub Pages.

**Principe.** Un petit service Python par poste (bibliothèque standard seulement), lancé à l'ouverture de session (systemd utilisateur sous Linux, launchd sur Mac), ne fait que lire et écrire les fichiers de `~/Synchro/runklmrun/`. Syncthing et le NAS (isolé, réseau local uniquement) transportent les fichiers comme aujourd'hui. Le format `runKLMrun-sync` v1, la fusion et la résolution des conflits ne changent pas.

**Service local (`tools/synchro/`)**
- Écoute sur `127.0.0.1:47615` uniquement ; refuse un en-tête `Host` autre que `127.0.0.1:47615` ou `localhost:47615` ; CORS limité à `https://mrklm.github.io` (et l'origine de développement).
- `GET /ping` → version du service et nom de fichier attendu ; `GET /fichiers` → liste des `runklmrun-synchro-*.json.gz` (nom, taille, date) ; `GET /fichiers/<nom>` → contenu ; `PUT /fichiers/<nom>` → écriture du fichier de ce poste.
- Noms limités au motif `runklmrun-synchro-<poste>.json.gz`, taille plafonnée, contrôle gzip avant écriture ; écriture atomique (temporaire, `fsync`, renommage) ; jamais de création de `~/Synchro` (absence de `.stfolder` → erreur) ; fichiers `.*`, `*.tmp`, `*.sync-conflict-*` ignorés. Aucune suppression.
- Le service ne lit ni n'interprète les données : le contrôle d'intégrité reste dans l'appli.

**Dans l'appli**
- À l'ouverture : si le service répond, lecture des fichiers des autres postes. Un fichier déjà importé (même empreinte) est ignoré. Sans conflit ni premier raccordement, la fusion s'applique toute seule, avec un message bref. Sinon l'aperçu actuel s'affiche et la personne tranche.
- Après une modification : export silencieux quelques secondes plus tard (l'indicateur « non exporté » existant sert de déclencheur), puis envoi au service. Le rappel « non exporté » disparaît tant que le relais fonctionne.
- Bouton « Synchroniser maintenant » dans les réglages de synchro.
- Service absent (poste non équipé, hors session) : export et import manuels inchangés, en secours.

**Étapes**
6. Service local (`tools/synchro/runklmrun_relais.py`) + tests Python (noms refusés, écriture atomique, absence de `.stfolder`, `Host` et origine refusés), unité systemd. Remplace le service `.path` de déplacement des téléchargements.
7. Branchement dans l'appli (v1.11.0) : client du relais (`src/storage/sync-relay.ts`), orchestration (`src/components/auto-sync.ts`) : import automatique à l'ouverture sous l'écran de lancement, export 5 s après une modification, 1 s depuis la v1.13.1 (ou dès que l'onglet est masqué), bouton « Synchroniser maintenant » ; aperçu présenté pour un premier raccordement ou un conflit. Un poste jamais raccordé n'exporte pas seul (sauf sur demande s'il est le premier). Le relais n'est contacté que si la synchronisation est activée. Tests unitaires (deux postes simulés) et test navigateur avec relais simulé. ✅
7 bis. **Tablette (v1.12.0)** : runKLMrun y tourne dans la vue WebKitGTK du menu à tuiles, pas dans Firefox ; WebKit bloque `http://127.0.0.1` depuis https (essai du 2026-12-20). Le menu offre une passerelle de messages WebKit (`tools/synchro/runklmrun_passerelle.py`), choisie automatiquement par l'appli. Essai WebKit réel concluant (profil éphémère, dossier temporaire). ✅
8. Essai réel Inspiron–tablette, le 2026-12-20 (v1.12.0, relais sur l'Inspiron, passerelle du menu sur la tablette) : sortie TEST supprimée sur la tablette, disparue sur l'Inspiron après un simple rafraîchissement, sans aucune manipulation. ✅ Puis, le même jour, essais concluants : sens Inspiron → tablette, conflit volontaire, extinction juste après une modification. ✅
9. mac-taf (2026-12-20) : relais en LaunchAgent (`tools/synchro/macos/installer-macos.sh`), anciennes données runKLMrun de Firefox mises de côté à la demande de Klm, premier raccordement ; sortie créée sur le Mac reçue sur la tablette et l'Inspiron. ✅
10. Corrections après essais (2026-12-23, v1.13.1) :
    - une modification faite juste avant de revenir au menu de la tablette, ou d'éteindre le Mac, ne partait qu'à l'ouverture suivante : l'export attendait 5 s et la page était remplacée ou fermée avant. Export désormais 1 s après une modification, et aussitôt à la sortie de page (`pagehide`) ; le menu de la tablette attend la fin de l'envoi (5 s au plus, `retenir_sortie`) avant de revenir au menu.
    - macOS arrête Syncthing en même temps que les services à la fermeture de session : pas d'attente d'envoi sur le Mac, le fichier part au prochain allumage.
    - journal du relais horodaté.
11. Relais injoignable (2026-12-23, v1.13.2) : Firefox avait enregistré l'accès au réseau local comme bloqué sur l'Inspiron et le Mac, et l'appli se taisait. Bandeau explicite quand le relais, déjà vu sur l'appareil, ne répond plus. Les tests navigateur ne joignent plus jamais le vrai relais.

**Moments de synchro (décidé le 2026-12-20)** : à l'ouverture de l'appli (un rafraîchissement compte comme une ouverture) pour recevoir ; après chaque modification, export différé d'une seconde (aussitôt si la page est quittée), de sorte que le fichier est déjà à jour au moment d'éteindre. Port 47615 fixe sur tous les postes.

**À l'extinction (décidé le 2026-12-20)** : un service utilisateur attend, 30 s au plus, que Syncthing ait transmis le dossier aux appareils connectés (NAS en premier lieu) — `tools/synchro/runklmrun_attente_envoi.py`. À l'ouverture, l'écran de lancement reste affiché avec « Synchronisation en cours » pendant la lecture des fichiers des autres postes.

**Suppression d'une sortie** (v1.10.0) : Paramètres > Données > Supprimer une sortie, avec confirmation ; la suppression devient une pierre tombale au prochain export, comme prévu par le modèle.

## Règles

- Jamais d'accès à la base historique `runklmrun` ; tests sur données synthétiques uniquement.
- Vouvoiement dans l'interface.
