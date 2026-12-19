import { canonicalJson } from '../backup/format';
import { BACKUP_LIMITS } from '../backup/limits';
import { BackupError, validateBackupData } from '../backup/validation';
import { validateOccurrenceV2 } from '../core/coach/persistence-foundations-v2';
import { applyProfileChanges, type ProfileChange } from '../core/sync/apply';
import { validateExchangeDocument, type ExchangeDocument } from '../core/sync/exchange';
import { planMerge, recordLocalChanges, resolveConflict, type Change, type Conflict, type CurrentRecord, type IncomingRecord, type LedgerEntry, type MergePlan, type Resolution } from '../core/sync/ledger';
import { parseRecordKey, recordKey, type SyncKind, type SyncRecord } from '../core/sync/records';
import type { BackupData } from '../types/backup';
import type { RunnerProfileValues } from '../types/runner-profile';
import { storageChanges } from './changes';
import { openDatabase } from './database-connection';
import { applySyncedProfiles, deleteRunnerProfileDatabase, isProfileActive, markRunnerProfileDeleting, profileDatabaseName, profileRevision, readProfileRegistry } from './profile-registry';
import { commitImport, readLedger, readSyncDevice, SYNC_DATABASE_NAME, withSyncLock } from './sync-database';
import { signExchange } from './sync-export';
import { readCurrentSyncRecords, readProfileSnapshots, recordHash, type ProfileSnapshot } from './sync-records';

const MAX_EXPANDED_BYTES = BACKUP_LIMITS.jsonBytes;
const kindLabels: Record<SyncKind, string> = {
  profile: 'Profil', session: 'Sortie', shoe: 'Paire de chaussures', shoeAssignment: 'Chaussures d’une sortie', shoeSettings: 'Réglage des chaussures',
  coachProfile: 'Profil du Coach', evolvingCoach: 'Configuration du Coach', coachPlanning: 'Planning du Coach', coachSuggestion: 'Suggestion du Coach', coachSuggestionV2: 'Suggestion du Coach',
};

/** Lecture bornée (gzip ou JSON), structure, signature et empreinte de chaque élément. */
export async function readExchangeFile(file: Blob): Promise<{ document: ExchangeDocument; fileDigest: string }> {
  if (file.size > BACKUP_LIMITS.compressedBytes) throw new BackupError('Le fichier est trop volumineux.');
  const header = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  const gzip = header[0] === 0x1f && header[1] === 0x8b;
  if (gzip && typeof DecompressionStream === 'undefined') throw new BackupError('Votre navigateur ne permet pas de lire ce fichier compressé.');
  const reader = (gzip ? file.stream().pipeThrough(new DecompressionStream('gzip')) : file.stream()).getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true }), parts: string[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_EXPANDED_BYTES) throw new BackupError('Le fichier décompressé est trop volumineux.');
      parts.push(decoder.decode(value, { stream: true }));
    }
    parts.push(decoder.decode());
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (error instanceof BackupError) throw error;
    throw new BackupError('Le fichier est corrompu ou tronqué.');
  } finally { reader.releaseLock(); }
  let parsed: unknown;
  try { parsed = JSON.parse(parts.join('')); } catch { throw new BackupError('Le fichier ne contient pas un JSON valide.'); }
  try { validateExchangeDocument(parsed); } catch (error) { throw new BackupError((error as Error).message); }
  const { integrity, ...payload } = parsed;
  const expected = await signExchange(payload);
  if (expected.integrity.digest !== integrity.digest) throw new BackupError('Le fichier a été modifié depuis son export : son empreinte ne correspond pas.');
  for (const record of payload.records) if (record.hash !== undefined && await recordHash(record.value) !== record.hash)
    throw new BackupError('Un élément du fichier a été altéré : son empreinte ne correspond pas.');
  return { document: parsed, fileDigest: integrity.digest };
}

export interface ConflictView { key: string; label: string; local: string; incoming: string }
export interface SyncImportPreview {
  document: ExchangeDocument;
  fileDigest: string;
  firstJoin: boolean;
  /** Profils vides de ce poste retirés au premier raccordement. */
  removedEmptyProfiles: { id: string; displayName: string }[];
  baseline: string;
  ledgerBase: string;
  capturedLocalChanges: number;
  plan: MergePlan<SyncRecord>;
  summary: { added: number; modified: number; deleted: number; newProfiles: string[]; deletedProfiles: string[] };
  conflicts: ConflictView[];
}
export interface SyncImportReport { added: number; modified: number; deleted: number; conflictsResolved: number; warnings: string[]; needsExport: boolean }

const fingerprint = (current: ReadonlyMap<string, CurrentRecord<SyncRecord>>) => canonicalJson([...current].map(([key, value]) => [key, value.hash]).sort());
const ledgerFingerprint = (ledger: ReadonlyMap<string, LedgerEntry>) => canonicalJson([...ledger].sort(([a], [b]) => a < b ? -1 : 1));

/** Premier raccordement : profils locaux sans aucune donnée, retirés du suivi puis remplacés. */
function firstJoinFilter(snapshots: ProfileSnapshot[], current: Map<string, CurrentRecord<SyncRecord>>) {
  const withData = new Set([...current.values()].filter(record => record.value.kind !== 'profile').map(record => record.value.profileId));
  if (withData.size) throw new BackupError('Ce poste contient déjà des données runKLMrun. Pour un premier raccordement, il doit être vide : sauvegardez puis supprimez ces données, ou demandez de l’aide avant d’aller plus loin.');
  for (const key of [...current.keys()]) current.delete(key);
  return snapshots.map(({ profile }) => ({ id: profile.id, displayName: profile.displayName }));
}

async function readState(name: string) {
  const device = await readSyncDevice(name);
  if (!device) throw new BackupError('Activez d’abord la synchronisation sur ce poste.');
  const snapshots = await readProfileSnapshots();
  const current = await readCurrentSyncRecords(snapshots);
  const ledger = await readLedger(name);
  const firstJoin = ledger.size === 0 && device.imports.length === 0 && device.lastExportAt === undefined;
  return { device, snapshots, current, ledger, firstJoin };
}

function describe(record: SyncRecord | undefined, kind: SyncKind, profileName: string) {
  const value = record?.value as Record<string, unknown> | undefined;
  const detail = kind === 'session' && value ? `${String(value.title ?? '')} du ${String(value.date ?? '').split('-').reverse().join('/')}`
    : kind === 'shoe' && value ? String(value.name ?? '') : kind === 'profile' && value ? String(value.displayName ?? '') : '';
  return `${kindLabels[kind]}${detail ? ` « ${detail} »` : ''}${kind === 'profile' ? '' : ` (profil « ${profileName} »)`}`;
}

export async function prepareSyncImport(file: Blob, { name = SYNC_DATABASE_NAME, now = () => new Date() } = {}): Promise<SyncImportPreview> {
  const { document, fileDigest } = await readExchangeFile(file);
  const { device, snapshots, current, ledger: stored, firstJoin } = await readState(name);
  if (document.device.deviceId === device.deviceId) throw new BackupError('Ce fichier a été exporté par ce poste. Choisissez le fichier d’un autre poste.');
  const removedEmptyProfiles = firstJoin ? firstJoinFilter(snapshots, current) : [];
  const ledger = recordLocalChanges(stored, current, device.deviceId, now().toISOString());
  const capturedLocalChanges = [...ledger].filter(([key, entry]) => stored.get(key) !== entry).length;
  const incoming = new Map(document.records.map(record => [recordKey(record), {
    versions: record.versions, ...(record.hash === undefined ? { deletedAt: record.deletedAt } : { hash: record.hash, value: { profileId: record.profileId, kind: record.kind, recordId: record.recordId, value: record.value } }),
  } as IncomingRecord<SyncRecord>]));
  const plan = planMerge(ledger, current, incoming);
  const names = new Map<string, string>(snapshots.map(({ profile }) => [profile.id, profile.displayName]));
  for (const record of document.records) if (record.kind === 'profile' && record.value) names.set(record.profileId, String((record.value as { displayName?: unknown }).displayName ?? ''));
  const nameOf = (profileId: string) => names.get(profileId) || 'sans nom';
  const summary: SyncImportPreview['summary'] = { added: 0, modified: 0, deleted: 0, newProfiles: [], deletedProfiles: [] };
  for (const change of plan.changes) {
    const { kind, profileId } = parseRecordKey(change.key);
    if (change.action === 'delete') { summary.deleted++; if (kind === 'profile') summary.deletedProfiles.push(nameOf(profileId)); }
    else if (current.has(change.key)) summary.modified++;
    else { summary.added++; if (kind === 'profile') summary.newProfiles.push(nameOf(profileId)); }
  }
  const from = document.device.deviceName;
  const conflicts = plan.conflicts.map((conflict): ConflictView => {
    const { kind, profileId } = parseRecordKey(conflict.key);
    return { key: conflict.key, label: describe(conflict.local.value ?? conflict.incoming.value, kind, nameOf(profileId)),
      local: conflict.local.entry.hash === undefined ? 'Supprimé sur ce poste' : 'Modifié sur ce poste',
      incoming: conflict.incoming.hash === undefined ? `Supprimé sur « ${from} »` : `Modifié sur « ${from} »` };
  });
  return { document, fileDigest, firstJoin, removedEmptyProfiles, baseline: fingerprint(current), ledgerBase: ledgerFingerprint(stored),
    capturedLocalChanges, plan, summary, conflicts };
}

const STORES = ['sessions', 'details', 'shoes', 'shoeAssignments', 'shoeSettings', 'coachProfile', 'evolvingCoach', 'coachPlanning', 'coachSuggestions', 'coachSuggestionsV2'] as const;
type Store = typeof STORES[number];
const storeKey = (store: Store, value: Record<string, unknown>) => String(store === 'shoeAssignments' ? value.sessionId : value.id);
function storeValues(data: BackupData): Record<Store, Record<string, unknown>[]> {
  return { sessions: data.sessions as never, details: data.details as never, shoes: (data.shoes ?? []) as never, shoeAssignments: (data.shoeAssignments ?? []) as never,
    shoeSettings: data.shoeSettings ? [data.shoeSettings as never] : [], coachProfile: data.coachProfile ? [data.coachProfile as never] : [],
    evolvingCoach: data.evolvingCoach ? [data.evolvingCoach as never] : [], coachPlanning: data.coachPlanning ? [data.coachPlanning as never] : [],
    coachSuggestions: (data.coachSuggestions ?? []) as never, coachSuggestionsV2: (data.coachSuggestionsV2 ?? []) as never };
}
/** Une transaction par profil : vérification que rien n'a changé depuis la lecture, puis écritures différentielles. */
async function writeProfile(databaseName: string, before: BackupData, after: BackupData) {
  const old = storeValues(before), next = storeValues(after);
  const db = await openDatabase(databaseName);
  const tx = db.transaction(STORES, 'readwrite');
  try {
    for (const store of STORES) {
      const actual = await tx.objectStore(store).getAll() as unknown as Record<string, unknown>[];
      const sorted = (values: Record<string, unknown>[]) => canonicalJson([...values].sort((a, b) => storeKey(store, a) < storeKey(store, b) ? -1 : 1));
      if (sorted(actual) !== sorted(old[store])) throw new BackupError('Les données ont changé pendant la synchronisation, peut-être dans un autre onglet. Rien n’a été modifié pour ce profil ; relancez l’import.');
    }
    // Suppressions d'abord : l'index unique des suggestions V2 accepte alors le remplaçant.
    for (const store of STORES) {
      const kept = new Set(next[store].map(value => storeKey(store, value)));
      for (const value of old[store]) if (!kept.has(storeKey(store, value))) await tx.objectStore(store).delete(storeKey(store, value));
    }
    for (const store of STORES) {
      const previous = new Map(old[store].map(value => [storeKey(store, value), canonicalJson(value)]));
      for (const value of next[store]) if (previous.get(storeKey(store, value)) !== canonicalJson(value)) await tx.objectStore(store).put(value as never);
    }
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* Transaction déjà terminée. */ }
    await tx.done.catch(() => undefined); throw error;
  } finally { db.close(); }
  storageChanges.committed(databaseName, ['sessions', 'profile', 'configuration', 'planning', 'shoes', 'suggestions', 'suggestions-v2', 'feelings']);
}

const emptyData = (): BackupData => ({ sessions: [], details: [], coachProfile: null });
function profileValues(value: unknown): { createdAt: string; values: RunnerProfileValues } {
  const { createdAt, ...values } = value as Record<string, unknown>;
  if (typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt))) throw new BackupError('Fiche de profil reçue invalide.');
  try { validateBackupData({ ...emptyData(), runnerProfile: values }); } catch { throw new BackupError('Fiche de profil reçue invalide.'); }
  return { createdAt, values: values as unknown as RunnerProfileValues };
}

async function removeProfile(id: string, warnings: string[]) {
  const state = await readProfileRegistry(), profile = state?.profiles.find(value => value.id === id && isProfileActive(value));
  if (!state || !profile) return;
  const others = state.profiles.filter(value => value.id !== id && isProfileActive(value));
  const destination = others.find(value => value.id === state.lastUsedProfileId) ?? others[0];
  if (!destination) { warnings.push(`Le profil « ${profile.displayName} » n’a pas été supprimé : c’est le seul profil de ce poste.`); return; }
  try {
    const marked = await markRunnerProfileDeleting(id, destination.id, profileRevision(profile));
    await deleteRunnerProfileDatabase(id, marked.deletion!.operationId);
  } catch { warnings.push(`La suppression du profil « ${profile.displayName} » reprendra automatiquement au prochain démarrage.`); }
}

/** Applique l'aperçu confirmé ; chaque conflit doit avoir reçu un choix. */
export async function commitSyncImport(preview: SyncImportPreview, choices: Readonly<Record<string, Resolution>>, { name = SYNC_DATABASE_NAME, now = () => new Date() } = {}): Promise<SyncImportReport> {
  return withSyncLock(name, async () => {
    const state = await readState(name);
    if (state.firstJoin !== preview.firstJoin) throw new BackupError('L’état de la synchronisation a changé depuis l’aperçu. Relancez l’import.');
    if (preview.firstJoin) firstJoinFilter(state.snapshots, state.current);
    if (fingerprint(state.current) !== preview.baseline || ledgerFingerprint(state.ledger) !== preview.ledgerBase)
      throw new BackupError('Les données de ce poste ont changé depuis l’aperçu. Relancez l’import.');
    const at = now(), ledger = new Map(preview.plan.ledger), changes: Change<SyncRecord>[] = [...preview.plan.changes];
    for (const conflict of preview.plan.conflicts as Conflict<SyncRecord>[]) {
      const choice = choices[conflict.key];
      if (choice !== 'local' && choice !== 'incoming') throw new BackupError('Choisissez une version pour chaque conflit.');
      const resolved = resolveConflict(conflict, choice, state.device.deviceId, at.toISOString());
      ledger.set(conflict.key, resolved.entry);
      if (resolved.change) changes.push(resolved.change);
    }
    const warnings: string[] = [];
    const upserts = [], deletedProfiles = new Set<string>(), byProfile = new Map<string, ProfileChange[]>();
    for (const change of changes) {
      const { profileId, kind, recordId } = parseRecordKey(change.key);
      if (kind === 'profile') {
        if (change.action === 'put') upserts.push({ id: profileId, ...profileValues(change.value.value) });
        else deletedProfiles.add(profileId);
        continue;
      }
      const list = byProfile.get(profileId) ?? [];
      list.push(change.action === 'put' ? { kind, recordId, action: 'put', value: change.value.value } : { kind, recordId, action: 'delete' });
      byProfile.set(profileId, list);
    }
    const firstIncoming = preview.firstJoin ? upserts[0]?.id : undefined;
    await applySyncedProfiles(upserts, firstIncoming, at);
    const registry = await readProfileRegistry();
    const active = new Map((registry?.profiles ?? []).filter(isProfileActive).map(profile => [profile.id, profile]));
    const snapshots = new Map(state.snapshots.map(snapshot => [snapshot.profile.id, snapshot.data]));
    const detailsByProfile = new Map<string, ExchangeDocument['details'][number]['detail'][]>();
    for (const { profileId, detail } of preview.document.details) detailsByProfile.set(profileId, [...(detailsByProfile.get(profileId) ?? []), detail]);
    for (const profileId of new Set([...byProfile.keys(), ...detailsByProfile.keys()])) {
      if (deletedProfiles.has(profileId)) continue;
      const profile = active.get(profileId);
      if (!profile) { if (byProfile.has(profileId)) warnings.push('Des éléments d’un profil absent de ce poste n’ont pas été repris.'); continue; }
      if (profile.databaseName !== profileDatabaseName(profile.id)) throw new BackupError('Base de profil invalide.');
      const before = snapshots.get(profileId) ?? emptyData();
      const applied = applyProfileChanges(before, byProfile.get(profileId) ?? [], detailsByProfile.get(profileId) ?? [], at);
      if (canonicalJson(applied.data) === canonicalJson(before)) continue;
      try {
        validateBackupData(applied.data);
        for (const occurrence of applied.data.coachSuggestionsV2 ?? []) await validateOccurrenceV2(occurrence);
      } catch { throw new BackupError(`Les données reçues pour le profil « ${profile.displayName} » sont incompatibles avec ce poste. Rien n’a été modifié pour ce profil.`); }
      await writeProfile(profile.databaseName, before, applied.data);
      warnings.push(...applied.warnings);
    }
    for (const profileId of deletedProfiles) await removeProfile(profileId, warnings);
    if (preview.firstJoin && upserts.length) for (const { id } of preview.removedEmptyProfiles) await removeProfile(id, []);
    // Ce poste a-t-il quelque chose de nouveau à exporter (choix de conflits, corrections, saisies non exportées) ?
    const after = await readCurrentSyncRecords(await readProfileSnapshots());
    const drift = [...recordLocalChanges(ledger, after, state.device.deviceId, at.toISOString())].some(([key, entry]) => ledger.get(key) !== entry);
    const needsExport = preview.plan.conflicts.length > 0 || preview.capturedLocalChanges > 0 || drift;
    await commitImport(ledger, { fromDeviceId: preview.document.device.deviceId, fromDeviceName: preview.document.device.deviceName, importedAt: at.toISOString(), fileDigest: preview.fileDigest }, needsExport, at, name);
    const summary = preview.summary;
    return { added: summary.added, modified: summary.modified, deleted: summary.deleted, conflictsResolved: preview.plan.conflicts.length, warnings: [...new Set(warnings)], needsExport };
  });
}
