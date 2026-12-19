import type { BackupData } from '../../types/backup';
import type { RunnerProfile } from '../../types/runner-profile';
import { RUNNER_PROFILE_VALUE_KEYS } from '../../types/runner-profile';

/**
 * Types d'éléments synchronisés. Les détails (GPS, courbes) n'en font pas partie : ils ne
 * changent jamais après import et suivent la conservation de 30 jours de chaque poste.
 */
export const SYNC_KINDS = ['profile', 'session', 'shoe', 'shoeAssignment', 'shoeSettings', 'coachProfile',
  'evolvingCoach', 'coachPlanning', 'coachSuggestion', 'coachSuggestionV2'] as const;
export type SyncKind = typeof SYNC_KINDS[number];
export interface SyncRecordId { profileId: string; kind: SyncKind; recordId: string }
export interface SyncRecord extends SyncRecordId { value: unknown }

const isKind = (value: unknown): value is SyncKind => (SYNC_KINDS as readonly unknown[]).includes(value);

/** Clé du registre, sans ambiguïté quels que soient les caractères des identifiants. */
export const recordKey = ({ profileId, kind, recordId }: SyncRecordId) => JSON.stringify([profileId, kind, recordId]);
export function parseRecordKey(key: string): SyncRecordId {
  const parsed: unknown = JSON.parse(key);
  if (!Array.isArray(parsed) || parsed.length !== 3 || !parsed.every(part => typeof part === 'string' && part.length > 0) || !isKind(parsed[1]))
    throw new Error('Clé de synchronisation invalide.');
  return { profileId: parsed[0], kind: parsed[1], recordId: parsed[2] };
}

/**
 * `revision` est un compteur propre à chaque poste (contrôle entre onglets) : exclu du contenu
 * comparé et transporté. Il est recalculé localement lorsqu'une version reçue est appliquée.
 */
function withoutRevision<T extends object>(value: T): Omit<T, 'revision'> {
  const { revision: _revision, ...rest } = value as T & { revision?: unknown };
  return rest;
}

/** Fiche du profil synchronisée : pseudonyme compris ; état local (base, suppression en cours) exclu. */
export function profileSyncValue(profile: RunnerProfile) {
  const value: Record<string, unknown> = { createdAt: profile.createdAt };
  for (const key of RUNNER_PROFILE_VALUE_KEYS) if (profile[key] !== undefined) value[key] = profile[key];
  return value;
}

/** Éléments d'un profil, à partir de sa fiche du registre et d'un instantané de sa base. */
export function collectProfileRecords(profile: RunnerProfile, data: BackupData): SyncRecord[] {
  const profileId = profile.id;
  const record = (kind: SyncKind, recordId: string, value: unknown): SyncRecord => ({ profileId, kind, recordId, value });
  return [
    record('profile', profileId, profileSyncValue(profile)),
    ...data.sessions.map(session => record('session', session.id, session)),
    ...(data.shoes ?? []).map(shoe => record('shoe', shoe.id, withoutRevision(shoe))),
    ...(data.shoeAssignments ?? []).map(association => record('shoeAssignment', association.sessionId, association)),
    ...(data.shoeSettings ? [record('shoeSettings', data.shoeSettings.id, withoutRevision(data.shoeSettings))] : []),
    ...(data.coachProfile ? [record('coachProfile', data.coachProfile.id, withoutRevision(data.coachProfile))] : []),
    ...(data.evolvingCoach ? [record('evolvingCoach', data.evolvingCoach.id, withoutRevision(data.evolvingCoach))] : []),
    ...(data.coachPlanning ? [record('coachPlanning', data.coachPlanning.id, withoutRevision(data.coachPlanning))] : []),
    ...(data.coachSuggestions ?? []).map(suggestion => record('coachSuggestion', suggestion.id, withoutRevision(suggestion))),
    ...(data.coachSuggestionsV2 ?? []).map(occurrence => record('coachSuggestionV2', occurrence.id, withoutRevision(occurrence))),
  ];
}
