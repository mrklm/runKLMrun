import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { deleteDB } from 'idb';
import { gunzipSync } from 'node:zlib';
import { PROFILE_REGISTRY_NAME, updateRunnerProfile, writeProfileRegistry } from './profile-registry';
import { createSessionRepository } from './database';
import { openDatabase } from './database-connection';
import { ensureSyncDevice, readLedger, readPending, readSyncDevice, SYNC_DATABASE_NAME } from './sync-database';
import { createSyncExport, signExchange } from './sync-export';
import { startSyncTracking } from './sync-tracking';
import { createChangeBus } from './changes';
import { canonicalJson } from '../backup/format';
import { readBackupFile } from '../backup/compression';
import { exchangeFileName, type ExchangeDocument } from '../core/sync/exchange';
import type { RunnerProfile } from '../types/runner-profile';

const a: RunnerProfile = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', displayName: 'Klm', databaseName: 'runklmrun-user-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', revision: 1, status: 'active' };
const b: RunnerProfile = { ...a, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', displayName: 'Invité', databaseName: 'runklmrun-user-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
afterEach(async () => { for (const name of [a.databaseName, b.databaseName, SYNC_DATABASE_NAME, PROFILE_REGISTRY_NAME]) await deleteDB(name); });
const read = async (file: Blob) => JSON.parse(gunzipSync(Buffer.from(await file.arrayBuffer())).toString('utf8')) as ExchangeDocument;
const clock = (...times: string[]) => { let i = 0; return () => new Date(times[Math.min(i++, times.length - 1)]); };

async function seed() {
  await writeProfileRegistry({ migration: 'complete', lastUsedProfileId: a.id, profiles: [a, b] });
  await createSessionRepository(a.databaseName).save({ id: 'tcx:recent', title: 'Récente', date: '2026-12-15', durationSeconds: 600 });
  await createSessionRepository(a.databaseName).save({ id: 'tcx:ancienne', title: 'Ancienne', date: '2026-01-15', durationSeconds: 900 });
  await createSessionRepository(b.databaseName).save({ id: 'tcx:invite', title: 'Invité', date: '2026-12-16', durationSeconds: 1200 });
  const db = await openDatabase(a.databaseName);
  await db.put('details', { id: 'tcx:recent', heartRate: [{ timeSeconds: 0, value: 120 }] });
  await db.put('details', { id: 'tcx:ancienne', heartRate: [{ timeSeconds: 0, value: 130 }] });
  db.close();
}

describe('export pour synchronisation', () => {
  it('exige l’activation, puis exporte tous les profils dans un fichier signé, sans détails expirés', async () => {
    await seed();
    await expect(createSyncExport({ appVersion: 't' })).rejects.toThrow('Activez');
    const device = await ensureSyncDevice('Inspiron Klm');
    const result = await createSyncExport({ appVersion: '1.8.0', now: clock('2026-12-19T10:00:00Z', '2026-12-19T10:00:01Z') });
    expect(result.fileName).toBe('runklmrun-synchro-inspiron-klm.json.gz');
    expect(result.summary).toEqual({ profiles: 2, records: 5, tombstones: 0, details: 1 });
    const document = await read(result.file);
    expect(document).toMatchObject({ format: 'runKLMrun-sync', formatVersion: 1, appVersion: '1.8.0', exportedAt: '2026-12-19T10:00:01.000Z', device: { deviceId: device.deviceId, deviceName: 'Inspiron Klm' } });
    expect(document.details.map(d => d.detail.id)).toEqual(['tcx:recent']);
    expect(document.records.map(r => [r.profileId.slice(0, 1), r.kind, r.recordId])).toEqual([
      ['a', 'profile', a.id], ['a', 'session', 'tcx:ancienne'], ['a', 'session', 'tcx:recent'], ['b', 'profile', b.id], ['b', 'session', 'tcx:invite']]);
    expect(document.records.every(r => r.versions[device.deviceId] === 1 && r.hash && r.value)).toBe(true);
    const { integrity, ...payload } = document;
    expect(integrity).toEqual((await signExchange(payload)).integrity);
    expect(JSON.parse(canonicalJson(document))).toEqual(document);
    expect((await readLedger()).size).toBe(5);
    expect((await readSyncDevice())?.lastExportAt).toBe('2026-12-19T10:00:01.000Z');
  });

  it('versionne une modification et pose une pierre tombale, sans toucher aux données exportées', async () => {
    await seed(); const device = await ensureSyncDevice('inspiron');
    await createSyncExport({ appVersion: 't', now: clock('2026-12-19T10:00:00Z') });
    await createSyncExport({ appVersion: 't', now: clock('2026-12-19T10:05:00Z') });
    expect([...(await readLedger()).values()].every(e => e.versions[device.deviceId] === 1)).toBe(true); // rien n'a changé
    const repo = createSessionRepository(a.databaseName);
    await repo.save({ id: 'tcx:recent', title: 'Renommée', date: '2026-12-15', durationSeconds: 600 });
    await repo.remove!('tcx:ancienne');
    const result = await createSyncExport({ appVersion: 't', now: clock('2026-12-19T11:00:00Z') });
    expect(result.summary).toMatchObject({ records: 4, tombstones: 1 });
    const records = (await read(result.file)).records;
    expect(records.find(r => r.recordId === 'tcx:recent')).toMatchObject({ versions: { [device.deviceId]: 2 }, value: { title: 'Renommée' } });
    expect(records.find(r => r.recordId === 'tcx:ancienne')).toEqual({ profileId: a.id, kind: 'session', recordId: 'tcx:ancienne', versions: { [device.deviceId]: 2 }, deletedAt: '2026-12-19T11:00:00.000Z' });
    expect((await repo.list()).map(s => s.title)).toEqual(['Renommée']);
  });

  it('la restauration ordinaire refuse un fichier de synchronisation', async () => {
    await seed(); await ensureSyncDevice('inspiron');
    const { file } = await createSyncExport({ appVersion: 't' });
    await expect(readBackupFile(file)).rejects.toThrow();
  });
  it('nom de fichier stable et lisible', () => {
    expect(exchangeFileName('Mac de travail (Klm)')).toBe('runklmrun-synchro-mac-de-travail-klm.json.gz');
    expect(exchangeFileName('Poste été')).toBe('runklmrun-synchro-poste-ete.json.gz');
    expect(exchangeFileName('!!!')).toBe('runklmrun-synchro-poste.json.gz');
  });
});

describe('rappel « non exporté »', () => {
  const settle = () => new Promise(resolve => setTimeout(resolve, 50));
  // Bus sans BroadcastChannel : sous Node, le canal traverse les fichiers de test exécutés en parallèle.
  const bus = () => createChangeBus(false);
  it('n’écrit rien tant que la synchronisation n’est pas activée', async () => {
    await seed(); const changes = bus(), stop = startSyncTracking(undefined, changes);
    changes.committed(a.databaseName, ['sessions']); await settle(); stop();
    expect(await readPending()).toEqual([]);
    expect((await indexedDB.databases()).some(d => d.name === SYNC_DATABASE_NAME)).toBe(false);
  });
  it('marque le profil modifié et la fiche renommée, pas un simple changement de profil actif ni la base historique', async () => {
    await seed(); await ensureSyncDevice('inspiron');
    const changes = bus(), stop = startSyncTracking(undefined, changes); await settle();
    changes.committed('runklmrun', ['sessions']);
    await writeProfileRegistry({ migration: 'complete', lastUsedProfileId: b.id, profiles: [a, b] }); await settle();
    expect(await readPending()).toEqual([]);
    changes.committed(b.databaseName, ['sessions']);
    await updateRunnerProfile(a.id, { displayName: 'Klm renommé' }, 1); await settle(); stop();
    expect((await readPending()).map(p => p.profileId).sort()).toEqual([b.id, 'registry'].sort());
  });
});
