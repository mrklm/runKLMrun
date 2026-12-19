import { describe, expect, it } from 'vitest';
import { compareVectors, incrementVector, isVersionVector, mergeVectors } from './version-vector';
import { planMerge, recordLocalChanges, resolveConflict, type CurrentRecord, type IncomingRecord, type Ledger, type LedgerEntry } from './ledger';

const current = (entries: Record<string, string>) => new Map(Object.entries(entries).map(([key, value]): [string, CurrentRecord<string>] => [key, { value, hash: `h:${value}` }]));
const exported = (ledger: Ledger, values: Map<string, CurrentRecord<string>>) => new Map([...ledger].map(([key, entry]): [string, IncomingRecord<string>] =>
  [key, entry.hash === undefined ? entry : { ...entry, value: values.get(key)!.value }]));

describe('vecteurs de versions', () => {
  it('compare, réunit et incrémente sans dépendre de l’ordre des clés', () => {
    expect(compareVectors({}, {})).toBe('equal');
    expect(compareVectors({ a: 1 }, { a: 1, b: 1 })).toBe('before');
    expect(compareVectors({ a: 2, b: 1 }, { b: 1, a: 1 })).toBe('after');
    expect(compareVectors({ a: 2 }, { b: 1 })).toBe('concurrent');
    expect(mergeVectors({ b: 1, a: 3 }, { a: 2, c: 4 })).toEqual({ a: 3, b: 1, c: 4 });
    expect(Object.keys(incrementVector({ z: 1 }, 'a'))).toEqual(['a', 'z']);
    expect(() => incrementVector({}, '')).toThrow();
  });
  it('valide la forme reçue d’un fichier', () => {
    expect(isVersionVector({ a: 1 })).toBe(true);
    for (const value of [null, [], { a: 0 }, { a: 1.5 }, { a: -1 }, { '': 1 }, { a: '1' }]) expect(isVersionVector(value)).toBe(false);
  });
});

describe('registre de synchronisation', () => {
  it('versionne les créations et modifications, ignore les éléments inchangés et pose une pierre tombale', () => {
    const first = recordLocalChanges(new Map(), current({ x: '1', y: '1' }), 'A', 't1');
    expect(first.get('x')).toEqual({ versions: { A: 1 }, hash: 'h:1' });
    const second = recordLocalChanges(first, current({ x: '2', y: '1' }), 'A', 't2');
    expect(second.get('x')!.versions).toEqual({ A: 2 }); expect(second.get('y')).toBe(first.get('y'));
    const third = recordLocalChanges(second, current({ y: '1' }), 'A', 't3');
    expect(third.get('x')).toEqual({ versions: { A: 3 }, deletedAt: 't3' });
    expect(recordLocalChanges(third, current({ y: '1' }), 'A', 't4').get('x')).toEqual(third.get('x'));
    // Recréation après suppression : nouvelle version qui descend de la pierre tombale.
    expect(recordLocalChanges(third, current({ x: '9', y: '1' }), 'A', 't5').get('x')).toEqual({ versions: { A: 4 }, hash: 'h:9' });
  });

  it('applique une version qui descend de la locale et conserve une locale plus récente', () => {
    const valuesA = current({ x: '1' }), ledgerA = recordLocalChanges(new Map(), valuesA, 'A', 't');
    const planB = planMerge(new Map(), new Map(), exported(ledgerA, valuesA));
    expect(planB.changes).toEqual([{ key: 'x', action: 'put', value: '1' }]);
    const valuesB = current({ x: '2' }), ledgerB = recordLocalChanges(planB.ledger, valuesB, 'B', 't');
    const back = planMerge(ledgerA, valuesA, exported(ledgerB, valuesB));
    expect(back.changes).toEqual([{ key: 'x', action: 'put', value: '2' }]); expect(back.conflicts).toEqual([]);
    expect(planMerge(ledgerB, valuesB, exported(ledgerA, valuesA)).changes).toEqual([]);
  });

  it('A → B → A : le retour à une valeur antérieure se propage, quelles que soient les horloges', () => {
    const v0 = current({ x: 'origine' }), a0 = recordLocalChanges(new Map(), v0, 'A', '2030-01-01');
    const b0 = planMerge(new Map(), new Map(), exported(a0, v0)).ledger;
    const v1 = current({ x: 'modifiée' }), b1 = recordLocalChanges(b0, v1, 'B', '2026-01-01');
    const a1 = planMerge(a0, v0, exported(b1, v1));
    expect(a1.changes).toEqual([{ key: 'x', action: 'put', value: 'modifiée' }]);
    const a2 = recordLocalChanges(a1.ledger, v0, 'A', '1999-01-01'); // A revient à « origine »
    const b2 = planMerge(b1, v1, exported(a2, v0));
    expect(b2.conflicts).toEqual([]); expect(b2.changes).toEqual([{ key: 'x', action: 'put', value: 'origine' }]);
  });

  it('réunit sans conflit deux modifications concurrentes identiques', () => {
    const base = recordLocalChanges(new Map(), current({ x: '1' }), 'A', 't');
    const a = recordLocalChanges(base, current({ x: '2' }), 'A', 't'), b = recordLocalChanges(base, current({ x: '2' }), 'B', 't');
    const plan = planMerge(a, current({ x: '2' }), exported(b, current({ x: '2' })));
    expect(plan.conflicts).toEqual([]); expect(plan.changes).toEqual([]);
    expect(plan.ledger.get('x')!.versions).toEqual({ A: 2, B: 1 });
  });

  it('signale suppression contre modification et produit une résolution qui descend des deux', () => {
    const base = recordLocalChanges(new Map(), current({ x: '1' }), 'A', 't');
    const deleted = recordLocalChanges(base, current({}), 'A', 't2');
    const modified = recordLocalChanges(base, current({ x: '2' }), 'B', 't2');
    const plan = planMerge(deleted, current({}), exported(modified, current({ x: '2' })));
    expect(plan.conflicts).toHaveLength(1); expect(plan.changes).toEqual([]);
    const conflict = plan.conflicts[0];
    const keep = resolveConflict(conflict, 'local', 'A', 't3');
    expect(keep.change).toBeUndefined(); expect(keep.entry).toEqual({ versions: { A: 3, B: 1 }, deletedAt: 't2' });
    const take = resolveConflict(conflict, 'incoming', 'A', 't3');
    expect(take.change).toEqual({ key: 'x', action: 'put', value: '2' }); expect(take.entry).toEqual({ versions: { A: 3, B: 1 }, hash: 'h:2' });
    expect(compareVectors(modified.get('x')!.versions, take.entry.versions)).toBe('before');
  });

  it('deux suppressions concurrentes gardent la date la plus ancienne, sans conflit', () => {
    const base = recordLocalChanges(new Map(), current({ x: '1' }), 'A', 't');
    const a = recordLocalChanges(base, current({}), 'A', '2026-02-01'), b = recordLocalChanges(base, current({}), 'B', '2026-01-01');
    const plan = planMerge(a, current({}), exported(b, current({})));
    expect(plan.conflicts).toEqual([]); expect(plan.ledger.get('x')).toEqual({ versions: { A: 2, B: 1 }, deletedAt: '2026-01-01' });
  });
  it('n’ajoute pas un élément reçu déjà supprimé et refuse un élément sans contenu', () => {
    const tombstone: LedgerEntry = { versions: { A: 2 }, deletedAt: 't' };
    const plan = planMerge(new Map(), new Map(), new Map([['x', tombstone]]));
    expect(plan.changes).toEqual([]); expect(plan.ledger.get('x')).toEqual(tombstone);
    expect(() => planMerge(new Map(), new Map(), new Map([['x', { versions: { A: 1 }, hash: 'h' }]]))).toThrow();
  });
});
