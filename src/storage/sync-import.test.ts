import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it } from 'vitest';
import { gunzipSync, gzipSync } from 'node:zlib';
import { bootstrapProfiles } from './profile-bootstrap';
import { readProfileRegistry, writeProfileRegistry, isProfileActive } from './profile-registry';
import { createSessionRepository } from './database';
import { openDatabase } from './database-connection';
import { readBackupSnapshot } from './backup';
import { ensureSyncDevice, readPending } from './sync-database';
import { createSyncExport } from './sync-export';
import { commitSyncImport, prepareSyncImport } from './sync-import';
import type { RunnerProfile } from '../types/runner-profile';

/** Chaque poste a son propre IndexedDB simulé : aucune donnée réelle, aucun partage entre postes. */
const original = globalThis.indexedDB;
const devices = { inspiron: new IDBFactory(), tablette: new IDBFactory() };
const on = (device: keyof typeof devices) => { globalThis.indexedDB = devices[device]; };
afterEach(() => { globalThis.indexedDB = original; devices.inspiron = new IDBFactory(); devices.tablette = new IDBFactory(); });

const klm: RunnerProfile = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', displayName: 'Klm', databaseName: 'runklmrun-user-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z', revision: 4, status: 'active', heightCm: 177 };
const today = new Date();
const recent = new Date(today.getTime() - 3 * 86_400_000).toISOString().slice(0, 10);
const exportFile = async () => (await createSyncExport({ appVersion: 'test' })).file;
const sessionsOf = async (profile = klm) => (await createSessionRepository(profile.databaseName).list()).map(s => s.title).sort();

async function seedInspiron() {
  on('inspiron');
  await writeProfileRegistry({ migration: 'complete', lastUsedProfileId: klm.id, profiles: [klm] });
  const repo = createSessionRepository(klm.databaseName);
  await repo.save({ id: 'tcx:a', title: 'Sortie A', date: recent, durationSeconds: 1800, distanceMeters: 5000 });
  await repo.save({ id: 'tcx:b', title: 'Sortie B', date: '2025-06-01', durationSeconds: 2400 });
  const db = await openDatabase(klm.databaseName);
  await db.put('details', { id: 'tcx:a', heartRate: [{ timeSeconds: 0, value: 130 }] });
  await db.put('details', { id: 'tcx:b', heartRate: [{ timeSeconds: 0, value: 140 }] });
  await db.put('shoes', { id: 'paire', name: 'Paire du quotidien', status: 'active', isDefault: true, revision: 9 });
  await db.put('shoeAssignments', { sessionId: 'tcx:a', shoeId: 'paire' });
  db.close();
  await ensureSyncDevice('Inspiron');
  return exportFile();
}
async function joinTablet(file: Blob) {
  on('tablette');
  await bootstrapProfiles(); // Firefox neuf : un profil vide créé automatiquement
  await ensureSyncDevice('Tablette');
  const preview = await prepareSyncImport(file);
  return { preview, report: await commitSyncImport(preview, {}) };
}

describe('import d’un fichier de synchronisation', () => {
  it('premier raccordement : la tablette vide adopte l’Inspiron, sans garder son profil vide', async () => {
    const file = await seedInspiron();
    const { preview, report } = await joinTablet(file);
    expect(preview.firstJoin).toBe(true);
    expect(preview.removedEmptyProfiles.map(p => p.displayName)).toEqual(['Profil principal']);
    expect(preview.summary).toMatchObject({ added: 5, modified: 0, deleted: 0, newProfiles: ['Klm'] });
    expect(report).toMatchObject({ added: 5, conflictsResolved: 0, needsExport: false });
    const registry = await readProfileRegistry();
    expect(registry!.profiles.filter(isProfileActive).map(p => [p.id, p.displayName, p.heightCm])).toEqual([[klm.id, 'Klm', 177]]);
    expect(registry!.lastUsedProfileId).toBe(klm.id);
    const data = await readBackupSnapshot(klm.databaseName);
    expect(data.sessions.map(s => s.title).sort()).toEqual(['Sortie A', 'Sortie B']);
    expect(data.details.map(d => d.id)).toEqual(['tcx:a']); // détails expirés restés sur l'Inspiron
    expect(data.shoes).toEqual([{ id: 'paire', name: 'Paire du quotidien', status: 'active', isDefault: true, revision: 1 }]);
    expect(data.shoeAssignments).toEqual([{ sessionId: 'tcx:a', shoeId: 'paire' }]);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(await readPending()).toEqual([]);
    // Un second import du même fichier ne change rien.
    const again = await prepareSyncImport(file);
    expect(again.plan.changes).toEqual([]); expect(again.conflicts).toEqual([]);
  });

  it('essai réel : sortie TEST saisie sur la tablette, retrouvée sur l’Inspiron, supprimée, suppression revenue', async () => {
    await joinTablet(await seedInspiron());
    await createSessionRepository(klm.databaseName).save({ id: 'manual:test', title: 'TEST', date: recent, durationSeconds: 600 });
    const fromTablet = await exportFile();
    on('inspiron');
    const preview = await prepareSyncImport(fromTablet);
    expect(preview.firstJoin).toBe(false);
    expect(preview.summary).toMatchObject({ added: 1, modified: 0, deleted: 0 });
    await commitSyncImport(preview, {});
    expect(await sessionsOf()).toEqual(['Sortie A', 'Sortie B', 'TEST']);
    await createSessionRepository(klm.databaseName).remove!('manual:test');
    const fromInspiron = await exportFile();
    on('tablette');
    const back = await prepareSyncImport(fromInspiron);
    expect(back.summary).toMatchObject({ added: 0, deleted: 1 });
    await commitSyncImport(back, {});
    expect(await sessionsOf()).toEqual(['Sortie A', 'Sortie B']);
  });

  it('conflit tranché sur la tablette, choix transmis à l’Inspiron sans nouveau conflit', async () => {
    await joinTablet(await seedInspiron());
    await createSessionRepository(klm.databaseName).save({ id: 'tcx:a', title: 'Sortie A (tablette)', date: recent, durationSeconds: 1800, distanceMeters: 5000 });
    on('inspiron');
    await createSessionRepository(klm.databaseName).save({ id: 'tcx:a', title: 'Sortie A (Inspiron)', date: recent, durationSeconds: 1800, distanceMeters: 5000 });
    const fromInspiron = await exportFile();
    on('tablette');
    const preview = await prepareSyncImport(fromInspiron);
    expect(preview.conflicts).toHaveLength(1);
    expect(preview.conflicts[0]).toMatchObject({ local: 'Modifié sur ce poste', incoming: 'Modifié sur « Inspiron »' });
    expect(preview.conflicts[0].label).toContain('Sortie A');
    await expect(commitSyncImport(preview, {})).rejects.toThrow('Choisissez une version');
    const report = await commitSyncImport(preview, { [preview.conflicts[0].key]: 'local' });
    expect(report).toMatchObject({ conflictsResolved: 1, needsExport: true });
    expect(await sessionsOf()).toEqual(['Sortie A (tablette)', 'Sortie B']);
    expect((await readPending()).length).toBe(1);
    const fromTablet = await exportFile();
    on('inspiron');
    const final = await prepareSyncImport(fromTablet);
    expect(final.conflicts).toEqual([]); expect(final.summary.modified).toBe(1);
    await commitSyncImport(final, {});
    expect(await sessionsOf()).toEqual(['Sortie A (tablette)', 'Sortie B']);
  });

  it('refuse son propre fichier, un fichier altéré, un poste non activé et un premier raccordement sur un poste qui a des données', async () => {
    const file = await seedInspiron();
    await expect(prepareSyncImport(file)).rejects.toThrow('exporté par ce poste');
    const document = JSON.parse(gunzipSync(Buffer.from(await file.arrayBuffer())).toString('utf8'));
    document.records.find((r: { kind: string }) => r.kind === 'session').value.title = 'Falsifiée';
    on('tablette'); await bootstrapProfiles();
    await expect(prepareSyncImport(file)).rejects.toThrow('Activez');
    await ensureSyncDevice('Tablette');
    await expect(prepareSyncImport(new Blob([gzipSync(JSON.stringify(document))]))).rejects.toThrow('modifié depuis son export');
    const registry = await readProfileRegistry();
    await createSessionRepository(registry!.profiles[0].databaseName).save({ id: 'local', title: 'Locale', date: recent, durationSeconds: 60 });
    await expect(prepareSyncImport(file)).rejects.toThrow('contient déjà des données');
  });

  it('refuse d’appliquer un aperçu si les données ont changé entre-temps, sans rien modifier', async () => {
    await joinTablet(await seedInspiron());
    on('inspiron');
    await createSessionRepository(klm.databaseName).save({ id: 'tcx:c', title: 'Sortie C', date: recent, durationSeconds: 60 });
    const fromInspiron = await exportFile();
    on('tablette');
    const preview = await prepareSyncImport(fromInspiron);
    await createSessionRepository(klm.databaseName).save({ id: 'entre-temps', title: 'Entre-temps', date: recent, durationSeconds: 60 });
    await expect(commitSyncImport(preview, {})).rejects.toThrow('ont changé depuis l’aperçu');
    expect(await sessionsOf()).toEqual(['Entre-temps', 'Sortie A', 'Sortie B']);
    // Au premier raccordement, une donnée apparue entre-temps est refusée par la règle du poste vide.
  });
});
