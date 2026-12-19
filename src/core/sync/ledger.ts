import { compareVectors, incrementVector, mergeVectors, type VersionVector } from './version-vector';

/**
 * Registre de synchronisation, en fonctions pures : aucune lecture ni écriture de stockage ici.
 * Une clé désigne un élément (profil, type, identifiant) ; son format est fixé par l'appelant.
 * `hash` est l'empreinte du contenu au dernier export ou import ; absente pour une pierre tombale.
 */
export interface LedgerEntry {
  versions: VersionVector;
  hash?: string;
  deletedAt?: string;
}
export type Ledger = ReadonlyMap<string, LedgerEntry>;
/** État actuel d'un élément présent localement. */
export interface CurrentRecord<T> { value: T; hash: string }
/** Élément tel qu'il figure dans le fichier d'échange d'un autre poste. */
export interface IncomingRecord<T> extends LedgerEntry { value?: T }

export const isTombstone = (entry: LedgerEntry) => entry.hash === undefined;

/**
 * Enregistre les modifications locales depuis le dernier passage : élément nouveau ou dont
 * l'empreinte a changé → compteur du poste incrémenté ; élément disparu → pierre tombale.
 * À appeler avant chaque export et avant chaque import.
 */
export function recordLocalChanges<T>(ledger: Ledger, current: ReadonlyMap<string, CurrentRecord<T>>, device: string, now: string): Map<string, LedgerEntry> {
  const next = new Map(ledger);
  for (const [key, { hash }] of current) {
    const previous = ledger.get(key);
    if (previous?.hash === hash) continue;
    next.set(key, { versions: incrementVector(previous?.versions ?? {}, device), hash });
  }
  for (const [key, previous] of ledger) {
    if (current.has(key) || isTombstone(previous)) continue;
    next.set(key, { versions: incrementVector(previous.versions, device), deletedAt: now });
  }
  return next;
}

export type Change<T> = { key: string; action: 'put'; value: T } | { key: string; action: 'delete' };
export interface Conflict<T> {
  key: string;
  local: { entry: LedgerEntry; value?: T };
  incoming: IncomingRecord<T>;
}
export interface MergePlan<T> {
  /** Registre après application des changements sans conflit ; les conflits gardent l'entrée locale. */
  ledger: Map<string, LedgerEntry>;
  changes: Change<T>[];
  conflicts: Conflict<T>[];
}

/**
 * Fusion d'un fichier reçu. Le registre local doit déjà contenir les modifications locales
 * (`recordLocalChanges`). Version reçue qui descend de la locale → appliquée ; locale plus
 * récente → conservée ; versions concurrentes au contenu identique → réunies sans conflit ;
 * sinon → conflit, tranché par la personne.
 */
export function planMerge<T>(ledger: Ledger, current: ReadonlyMap<string, CurrentRecord<T>>, incoming: ReadonlyMap<string, IncomingRecord<T>>): MergePlan<T> {
  const next = new Map(ledger), changes: Change<T>[] = [], conflicts: Conflict<T>[] = [];
  for (const [key, received] of incoming) {
    const local = ledger.get(key);
    const receivedEntry = entryOf(received);
    if (!local) {
      next.set(key, receivedEntry);
      if (!isTombstone(receivedEntry)) changes.push({ key, action: 'put', value: received.value as T });
      continue;
    }
    const order = compareVectors(local.versions, receivedEntry.versions);
    if (order === 'equal' || order === 'after') continue;
    if (order === 'before') {
      next.set(key, receivedEntry);
      if (local.hash !== receivedEntry.hash) changes.push(changeFor(key, received));
      continue;
    }
    // Concurrentes : même contenu (ou deux suppressions) → simple réunion des historiques.
    if (local.hash === receivedEntry.hash) {
      const versions = mergeVectors(local.versions, receivedEntry.versions);
      // Deux suppressions : la date la plus ancienne, pour un registre identique sur tous les postes.
      next.set(key, isTombstone(local) ? { versions, deletedAt: earliest(local.deletedAt, receivedEntry.deletedAt) } : { versions, hash: local.hash });
      continue;
    }
    conflicts.push({ key, local: { entry: local, value: current.get(key)?.value }, incoming: received });
  }
  return { ledger: next, changes, conflicts };
}

export type Resolution = 'local' | 'incoming';
/**
 * Résolution d'un conflit : la version retenue descend des deux, puis le poste qui tranche
 * incrémente son compteur, pour que les autres postes l'adoptent sans nouveau conflit.
 */
export function resolveConflict<T>(conflict: Conflict<T>, choice: Resolution, device: string, now: string): { entry: LedgerEntry; change?: Change<T> } {
  const versions = incrementVector(mergeVectors(conflict.local.entry.versions, conflict.incoming.versions), device);
  if (choice === 'local') {
    const { hash } = conflict.local.entry;
    return { entry: hash === undefined ? { versions, deletedAt: conflict.local.entry.deletedAt ?? now } : { versions, hash } };
  }
  const received = entryOf(conflict.incoming);
  return {
    entry: isTombstone(received) ? { versions, deletedAt: received.deletedAt ?? now } : { versions, hash: received.hash },
    change: changeFor(conflict.key, conflict.incoming),
  };
}

function earliest(a?: string, b?: string) { return a === undefined ? b : b === undefined || a <= b ? a : b; }
function entryOf<T>(record: IncomingRecord<T>): LedgerEntry {
  if (record.hash === undefined) return { versions: record.versions, deletedAt: record.deletedAt };
  if (record.value === undefined) throw new Error('Élément reçu sans contenu.');
  return { versions: record.versions, hash: record.hash };
}
function changeFor<T>(key: string, record: IncomingRecord<T>): Change<T> {
  return record.hash === undefined ? { key, action: 'delete' } : { key, action: 'put', value: record.value as T };
}
