import { describe, expect, it } from 'vitest';
import { applyProfileChanges } from './apply';
import type { BackupData } from '../../types/backup';
import type { PersistableOccurrenceV2 } from '../coach/persistence-foundations-v2';

const now = new Date('2026-12-19T12:00:00Z');
const base = (extra: Partial<BackupData> = {}): BackupData => ({ sessions: [{ id: 's1', title: 'Une', date: '2026-12-18', durationSeconds: 60 }], details: [], coachProfile: null, ...extra });
/** Forme minimale : la fonction pure ne valide pas, la validation complète a lieu avant écriture. */
const occurrence = (id: string, extra: Record<string, unknown> = {}) => ({ id, presentationKey: 'k-2026-12-20', state: 'active', revision: 3, ...extra }) as unknown as PersistableOccurrenceV2;

describe('application des changements reçus', () => {
  it('recalcule les révisions locales sans modifier l’instantané', () => {
    const data = base({ shoes: [{ id: 'p', name: 'Ancienne', status: 'active', isDefault: false, revision: 7 }], shoeSettings: { id: 'local', mode: 'manual', revision: 2 } });
    const before = JSON.stringify(data);
    const { data: next } = applyProfileChanges(data, [
      { kind: 'shoe', recordId: 'p', action: 'put', value: { id: 'p', name: 'Nouvelle', status: 'active', isDefault: false } },
      { kind: 'shoe', recordId: 'n', action: 'put', value: { id: 'n', name: 'Neuve', status: 'active', isDefault: false } },
      { kind: 'shoeSettings', recordId: 'local', action: 'put', value: { id: 'local', mode: 'automatic' } },
    ], [], now);
    expect(next.shoes).toEqual([{ id: 'p', name: 'Nouvelle', status: 'active', isDefault: false, revision: 8 }, { id: 'n', name: 'Neuve', status: 'active', isDefault: false, revision: 1 }]);
    expect(next.shoeSettings).toEqual({ id: 'local', mode: 'automatic', revision: 3 });
    expect(JSON.stringify(data)).toBe(before);
  });

  it('supprime une sortie avec ses détails et retire une association devenue orpheline', () => {
    const data = base({ details: [{ id: 's1' }], shoes: [{ id: 'p', name: 'P', status: 'active', isDefault: false, revision: 1 }], shoeAssignments: [{ sessionId: 's1', shoeId: 'p' }] });
    const { data: next, warnings } = applyProfileChanges(data, [{ kind: 'session', recordId: 's1', action: 'delete' }], [], now);
    expect(next.sessions).toEqual([]); expect(next.details).toEqual([]); expect(next.shoeAssignments).toEqual([]);
    expect(warnings).toHaveLength(1);
  });

  it('une seule paire par défaut : celle reçue l’emporte, la locale est corrigée', () => {
    const data = base({ shoes: [{ id: 'locale', name: 'Locale', status: 'active', isDefault: true, revision: 4 }] });
    const { data: next, warnings } = applyProfileChanges(data, [{ kind: 'shoe', recordId: 'recue', action: 'put', value: { id: 'recue', name: 'Reçue', status: 'active', isDefault: true } }], [], now);
    expect(next.shoes!.map(s => [s.id, s.isDefault, s.revision])).toEqual([['locale', false, 5], ['recue', true, 1]]);
    expect(warnings[0]).toContain('Reçue');
  });

  it('suggestions V2 en double : celle qui porte une réponse est conservée, sinon la reçue remplace la locale', () => {
    const answered = base({ coachSuggestionsV2: [occurrence('locale', { state: 'associated', activityId: 's1' })] });
    const kept = applyProfileChanges(answered, [{ kind: 'coachSuggestionV2', recordId: 'recue', action: 'put', value: occurrence('recue') }], [], now);
    expect(kept.data.coachSuggestionsV2!.map(o => String(o.id))).toEqual(['locale']); expect(kept.warnings).toHaveLength(1);
    const plain = base({ coachSuggestionsV2: [occurrence('locale')] });
    const replaced = applyProfileChanges(plain, [{ kind: 'coachSuggestionV2', recordId: 'recue', action: 'put', value: occurrence('recue') }], [], now);
    expect(replaced.data.coachSuggestionsV2!.map(o => [String(o.id), o.revision])).toEqual([['recue', 1]]);
  });

  it('ajoute les détails reçus manquants, seulement dans la limite de conservation et pour une sortie présente', () => {
    const data = base({ sessions: [{ id: 'recente', title: 'R', date: '2026-12-18', durationSeconds: 60 }, { id: 'ancienne', title: 'A', date: '2025-01-01', durationSeconds: 60 }], details: [{ id: 'recente', cadence: [] }] });
    const { data: next } = applyProfileChanges(data, [], [{ id: 'recente', heartRate: [] }, { id: 'ancienne', heartRate: [] }, { id: 'absente', heartRate: [] }], now);
    expect(next.details).toEqual([{ id: 'recente', cadence: [] }]);
    const fresh = applyProfileChanges(base({ sessions: [{ id: 'recente', title: 'R', date: '2026-12-18', durationSeconds: 60 }] }), [], [{ id: 'recente', heartRate: [] }], now);
    expect(fresh.data.details).toEqual([{ id: 'recente', heartRate: [] }]);
  });
});
