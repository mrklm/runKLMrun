import { canonicalJson, sha256 } from '../backup/format';
import type { CurrentRecord } from '../core/sync/ledger';
import { collectProfileRecords, recordKey, type SyncRecord } from '../core/sync/records';
import type { BackupData } from '../types/backup';
import type { RunnerProfile } from '../types/runner-profile';
import { DATABASE_NAME } from './database-connection';
import { readBackupSnapshot } from './backup';
import { isProfileActive, profileDatabaseName, readProfileRegistry } from './profile-registry';

export interface ProfileSnapshot { profile: RunnerProfile; data: BackupData }

/** Empreinte du contenu transporté : SHA-256 du JSON canonique (clés triées). */
export const recordHash = (value: unknown) => sha256(canonicalJson(value));

export async function hashRecords(records: readonly SyncRecord[]): Promise<Map<string, CurrentRecord<SyncRecord>>> {
  const entries = await Promise.all(records.map(async (record): Promise<[string, CurrentRecord<SyncRecord>]> =>
    [recordKey(record), { value: record, hash: await recordHash(record.value) }]));
  return new Map(entries);
}

/**
 * Lecture seule de tous les profils actifs, chacun dans sa propre base. La base historique
 * n'est jamais ouverte ; un profil en cours de suppression est ignoré (il deviendra une pierre tombale).
 */
export async function readProfileSnapshots(): Promise<ProfileSnapshot[]> {
  const registry = await readProfileRegistry();
  if (!registry || registry.migration !== 'complete') throw new Error('Les profils ne sont pas encore prêts. Réessayez dans un instant.');
  const snapshots: ProfileSnapshot[] = [];
  for (const profile of registry.profiles.filter(isProfileActive)) {
    if (profile.databaseName !== profileDatabaseName(profile.id) || profile.databaseName === DATABASE_NAME) throw new Error('Base de profil invalide.');
    snapshots.push({ profile, data: await readBackupSnapshot(profile.databaseName) });
  }
  return snapshots;
}

export async function readCurrentSyncRecords(snapshots: readonly ProfileSnapshot[]) {
  return hashRecords(snapshots.flatMap(({ profile, data }) => collectProfileRecords(profile, data)));
}
