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

Sauvegarde complète au **format 12** (nouveaux champs persistants), signée comme les sauvegardes actuelles, avec l'identifiant et le nom du poste, tous les profils, et pour chaque élément son vecteur de versions ; les pierres tombales n'ont pas de contenu.

## Étapes

1. **Fondations pures** — `src/core/sync/` : vecteurs, registre, fusion, résolution. Tests unitaires et simulations de 2, 3 et 4 postes (ordre aléatoire, horloges fausses, conflits tranchés au hasard), qui doivent converger. ✅
2. **Base `runklmrun-sync`** et lecture des éléments de tous les profils (clés, empreintes) — `src/storage/sync-database.ts`, `src/storage/sync-records.ts`, `src/core/sync/records.ts`. Le champ local `revision` est exclu du contenu comparé et transporté ; il sera recalculé à l’application d’une version reçue. ✅
3. **Export pour synchronisation** (format 12) et rappel « non exporté ».
4. **Import et fusion** : bilan avant application, choix des conflits, transaction unique, contrôles de cohérence (une seule paire par défaut, associations vers des sorties existantes, une seule occurrence V2 par activité) ; création et suppression de profils. Tests navigateur avec deux contextes jouant deux postes, données synthétiques.
5. **Essai réel** par Klm : sortie TEST saisie sur un poste, retrouvée sur l'autre, supprimée, suppression vérifiée sur le premier.

## Règles

- Jamais d'accès à la base historique `runklmrun` ; tests sur données synthétiques uniquement.
- Vouvoiement dans l'interface.
