import { canonicalJson } from '../backup/format';
import { profileSyncValue } from '../core/sync/records';
import { storageChanges } from './changes';
import { DATABASE_NAME } from './database-connection';
import { isProfileActive, readProfileRegistry, subscribeProfileRegistry } from './profile-registry';
import { markPending } from './sync-database';

const PROFILE_PREFIX = 'runklmrun-user-';
/** Clé du rappel pour la liste des profils (création, renommage, suppression). */
export const REGISTRY_PENDING = 'registry';

/** Contenu synchronisé du registre : changer de profil actif ne le modifie pas. */
async function registryFingerprint() {
  const state = await readProfileRegistry();
  return canonicalJson((state?.profiles ?? []).filter(isProfileActive).map(profile => [profile.id, profileSyncValue(profile)]).sort());
}

/**
 * Rappel « non exporté » : chaque écriture validée d'un profil coche son indicateur dans
 * `runklmrun-sync`, seulement si la synchronisation est activée sur ce poste. Aucune écriture
 * dans les bases des profils ; la base historique est ignorée.
 */
export function startSyncTracking(now = () => new Date(), bus: Pick<typeof storageChanges, 'subscribe'> = storageChanges) {
  const mark = (profileId: string) => { void markPending(profileId, now()).catch(() => undefined); };
  const stopStorage = bus.subscribe(change => {
    if (change.database === DATABASE_NAME || !change.database.startsWith(PROFILE_PREFIX)) return;
    mark(change.database.slice(PROFILE_PREFIX.length));
  });
  let baseline = registryFingerprint().catch(() => undefined);
  const stopRegistry = subscribeProfileRegistry(() => {
    baseline = baseline.then(async previous => {
      const next = await registryFingerprint().catch(() => previous);
      if (previous !== undefined && next !== previous) mark(REGISTRY_PENDING);
      return next;
    });
  });
  return () => { stopStorage(); stopRegistry(); };
}
