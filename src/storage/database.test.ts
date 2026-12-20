import { afterEach, describe, expect, it, vi } from 'vitest';
import { deleteDB } from 'idb';
import { createSessionRepository } from './database';
import { openDatabase } from './database-connection';
import { storageChanges } from './changes';
import type { RunningSession } from '../types/session';

const databaseNames: string[] = [];
function repository() {
  const name = `runklmrun-test-${crypto.randomUUID()}`;
  databaseNames.push(name);
  return { name, repository: createSessionRepository(name) };
}

afterEach(async () => {
  await Promise.all(databaseNames.splice(0).map((name) => deleteDB(name)));
});

describe('stockage des sorties', () => {
  it('démarre sans aucune donnée sportive', async () => {
    expect(await repository().repository.list()).toEqual([]);
  });

  it('conserve une sortie après réouverture et met à jour sans doublon', async () => {
    const { name, repository: storage } = repository();
    // Jeu de test isolé, jamais chargé dans l'application.
    const session: RunningSession = {
      id: 'test-session', title: 'Sortie de test', date: '2026-01-01',
      distanceMeters: 1000, durationSeconds: 600,
    };
    await storage.save(session);
    const reopened = createSessionRepository(name);
    expect(await reopened.list()).toEqual([session]);
    await reopened.save({ ...session, title: 'Titre corrigé' });
    expect(await reopened.list()).toEqual([{ ...session, title: 'Titre corrigé' }]);
  });

  it('supprime une sortie avec ses détails et son association de chaussures, sans toucher aux autres', async () => {
    const { name, repository: storage } = repository();
    const kept: RunningSession = { id: 'gardee', title: 'Sortie gardée', date: '2026-01-02', distanceMeters: 5000, durationSeconds: 1800 };
    const removed: RunningSession = { id: 'a-supprimer', title: 'Sortie TEST', date: '2026-01-03', distanceMeters: 1000, durationSeconds: 600 };
    await storage.addImported(kept, { id: kept.id });
    await storage.addImported(removed, { id: removed.id });
    const database = await openDatabase(name);
    await database.put('shoeAssignments', { sessionId: removed.id, shoeId: 'paire' });
    await database.put('shoeAssignments', { sessionId: kept.id, shoeId: 'paire' });
    database.close();
    const committed = vi.spyOn(storageChanges, 'committed');

    expect(await storage.remove!(removed.id)).toBe(true);

    expect(await storage.list()).toEqual([kept]);
    expect(await storage.getDetails(removed.id)).toBeUndefined();
    expect(await storage.getDetails(kept.id)).toEqual({ id: kept.id });
    const reopened = await openDatabase(name);
    expect(await reopened.getAll('shoeAssignments')).toEqual([{ sessionId: kept.id, shoeId: 'paire' }]);
    reopened.close();
    expect(committed).toHaveBeenCalledWith(name, ['sessions']);
    committed.mockRestore();
    expect(await storage.remove!(removed.id)).toBe(false);
  });
});
