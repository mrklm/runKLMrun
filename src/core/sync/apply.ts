import { classifyDetails } from '../analysis/detail-retention';
import { nextCoachRevision } from '../coach/configuration';
import type { BackupData } from '../../types/backup';
import type { RunningSession, SessionDetails } from '../../types/session';
import type { Shoe, ShoeAssignment, ShoeSettings } from '../../types/shoe';
import type { CoachProfile } from '../../types/coach-profile';
import type { EvolvingCoachRecord } from '../../types/evolving-coach';
import type { CoachPlanning } from '../../types/coach-planning';
import type { StoredSuggestion } from '../../types/coach-suggestion';
import type { PersistableOccurrenceV2 } from '../coach/persistence-foundations-v2';
import type { SyncKind } from './records';

export type ProfileChange = { kind: Exclude<SyncKind, 'profile'>; recordId: string } & ({ action: 'put'; value: unknown } | { action: 'delete' });
export interface AppliedProfile { data: BackupData; warnings: string[] }

/** Une occurrence V2 qui porte une décision de la personne ne doit jamais être écrasée par un doublon. */
const carriesDecision = (occurrence: PersistableOccurrenceV2) => occurrence.state !== 'active' || occurrence.activityId !== undefined
  || occurrence.realization !== undefined || occurrence.realizationProposal !== undefined;
const next = (revision?: number) => nextCoachRevision(revision ?? 0);

/**
 * Applique à l'instantané d'un profil les changements reçus d'un autre poste (fonction pure).
 * `revision`, propre à chaque poste, est recalculé ; les détails reçus sont ajoutés s'ils
 * manquent et restent dans la limite de conservation. Les règles de cohérence sont rétablies
 * localement : la correction sera exportée comme une modification de ce poste.
 */
export function applyProfileChanges(data: BackupData, changes: readonly ProfileChange[], incomingDetails: readonly SessionDetails[], now: Date): AppliedProfile {
  const warnings: string[] = [];
  const sessions = new Map(data.sessions.map(value => [value.id, value]));
  const details = new Map(data.details.map(value => [value.id, value]));
  const shoes = new Map((data.shoes ?? []).map(value => [value.id, value]));
  const assignments = new Map((data.shoeAssignments ?? []).map(value => [value.sessionId, value]));
  const suggestions = new Map((data.coachSuggestions ?? []).map(value => [value.id, value]));
  const occurrences = new Map<string, PersistableOccurrenceV2>((data.coachSuggestionsV2 ?? []).map(value => [String(value.id), value]));
  let { shoeSettings, coachProfile, evolvingCoach, coachPlanning } = data;
  const incomingDefaults = new Set<string>();

  for (const change of changes) {
    const put = change.action === 'put' ? change.value as Record<string, unknown> : undefined;
    switch (change.kind) {
      case 'session':
        if (put) sessions.set(change.recordId, put as unknown as RunningSession);
        else { sessions.delete(change.recordId); details.delete(change.recordId); }
        break;
      case 'shoe':
        if (put) { shoes.set(change.recordId, { ...put, revision: (shoes.get(change.recordId)?.revision ?? 0) + 1 } as unknown as Shoe); if (put.isDefault) incomingDefaults.add(change.recordId); }
        else shoes.delete(change.recordId);
        break;
      case 'shoeAssignment':
        if (put) assignments.set(change.recordId, put as unknown as ShoeAssignment); else assignments.delete(change.recordId);
        break;
      case 'shoeSettings':
        shoeSettings = put ? { ...put, revision: (shoeSettings?.revision ?? 0) + 1 } as unknown as ShoeSettings : undefined;
        break;
      case 'coachProfile':
        coachProfile = put ? { ...put, revision: next(coachProfile?.revision) } as unknown as CoachProfile : null;
        break;
      case 'evolvingCoach':
        evolvingCoach = put ? { ...put, revision: next(evolvingCoach?.revision) } as unknown as EvolvingCoachRecord : undefined;
        break;
      case 'coachPlanning':
        coachPlanning = put ? { ...put, revision: next(coachPlanning?.revision) } as unknown as CoachPlanning : undefined;
        break;
      case 'coachSuggestion':
        if (put) suggestions.set(change.recordId, { ...put, revision: next(suggestions.get(change.recordId)?.revision) } as unknown as StoredSuggestion);
        else suggestions.delete(change.recordId);
        break;
      case 'coachSuggestionV2': {
        if (!put) { occurrences.delete(change.recordId); break; }
        const incoming = { ...put, revision: next(occurrences.get(change.recordId)?.revision) } as unknown as PersistableOccurrenceV2;
        const duplicate = [...occurrences.values()].find(value => String(value.id) !== change.recordId && value.presentationKey === incoming.presentationKey);
        if (duplicate && carriesDecision(duplicate) && !carriesDecision(incoming)) {
          warnings.push('Une suggestion du Coach reçue double une suggestion de ce poste qui porte votre réponse : celle de ce poste est conservée.');
          break;
        }
        if (duplicate) occurrences.delete(String(duplicate.id));
        occurrences.set(change.recordId, incoming);
        break;
      }
    }
  }

  // Une seule paire par défaut : la dernière choisie sur l'autre poste l'emporte.
  const defaults = [...shoes.values()].filter(shoe => shoe.isDefault);
  if (defaults.length > 1) {
    const kept = defaults.find(shoe => incomingDefaults.has(shoe.id)) ?? defaults[0];
    for (const shoe of defaults) if (shoe.id !== kept.id) shoes.set(shoe.id, { ...shoe, isDefault: false, revision: shoe.revision + 1 });
    warnings.push(`Une seule paire peut être définie par défaut : « ${kept.name} » est conservée.`);
  }
  for (const [sessionId, association] of assignments) if (!sessions.has(sessionId) || !shoes.has(association.shoeId)) {
    assignments.delete(sessionId);
    warnings.push('Une association de chaussures vers une séance ou une paire absente a été retirée.');
  }
  for (const detail of incomingDetails) {
    const session = sessions.get(detail.id);
    if (session && !details.has(detail.id) && classifyDetails(session, now) !== 'expired') details.set(detail.id, detail);
  }

  const shoeData = shoes.size || assignments.size || shoeSettings
    ? { shoes: [...shoes.values()], shoeAssignments: [...assignments.values()], ...(shoeSettings ? { shoeSettings } : {}) } : {};
  return {
    data: {
      sessions: [...sessions.values()], details: [...details.values()], coachProfile, ...shoeData,
      ...(evolvingCoach ? { evolvingCoach } : {}), ...(coachPlanning ? { coachPlanning } : {}),
      ...(suggestions.size ? { coachSuggestions: [...suggestions.values()] } : {}),
      ...(occurrences.size ? { coachSuggestionsV2: [...occurrences.values()] } : {}),
    },
    warnings: [...new Set(warnings)],
  };
}
