import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { deleteDB } from 'idb';
import { PROFILE_REGISTRY_NAME, writeProfileRegistry } from './profile-registry';
import { createSessionRepository } from './database';
import { commitExport, ensureSyncDevice, markPending, openSyncDatabase, readLedger, readPending, readSyncDevice, syncDatabaseExists, writeLedger } from './sync-database';
import { readCurrentSyncRecords, readProfileSnapshots, recordHash } from './sync-records';
import { collectProfileRecords, parseRecordKey, recordKey } from '../core/sync/records';
import { recordLocalChanges, type LedgerEntry } from '../core/sync/ledger';
import { fixture } from '../backup/test-fixture';
import type { RunnerProfile } from '../types/runner-profile';

const names: string[] = [];
const syncName = () => { const name = `runklmrun-sync-test-${crypto.randomUUID()}`; names.push(name); return name; };
afterEach(async () => { for (const name of names.splice(0)) await deleteDB(name); await deleteDB(PROFILE_REGISTRY_NAME); });
const profile = (id: string, displayName: string, extra: Partial<RunnerProfile> = {}): RunnerProfile => ({ id, displayName, databaseName: `runklmrun-user-${id}`,
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z', revision: 3, status: 'active', ...extra });

describe('éléments synchronisés (fonctions pures)', () => {
  it('clés sans ambiguïté, y compris avec des caractères spéciaux', () => {
    const id = { profileId: 'p/1', kind: 'session' as const, recordId: 'tcx:a"b/c' };
    expect(parseRecordKey(recordKey(id))).toEqual(id);
    for (const bad of ['[]', '["p","inconnu","x"]', '["p","session",""]', '["p","session",3]']) expect(() => parseRecordKey(bad)).toThrow();
  });
  it('exclut révisions et détails, garde le pseudonyme et ignore l’état local du profil', () => {
    const data = { ...fixture(), shoes: [{ id: 's', name: 'Paire', status: 'active' as const, isDefault: true, revision: 7 }],
      shoeSettings: { id: 'local' as const, mode: 'manual' as const, revision: 4 }, shoeAssignments: [{ sessionId: 'polar:synthetic', shoeId: 's' }] };
    const records = collectProfileRecords(profile('p', 'Clem', { weightKg: 70, deletion: undefined }), data);
    expect(records.map(r => r.kind)).toEqual(['profile', 'session', 'shoe', 'shoeAssignment', 'shoeSettings', 'coachProfile']);
    expect(records[0].value).toEqual({ createdAt: '2026-01-01T00:00:00.000Z', displayName: 'Clem', weightKg: 70 });
    expect(records.find(r => r.kind === 'shoe')!.value).not.toHaveProperty('revision');
    expect(records.find(r => r.kind === 'coachProfile')!.value).not.toHaveProperty('revision');
    expect(JSON.stringify(records)).not.toContain('latitude');
    expect(data.shoes[0].revision).toBe(7); // l'instantané n'est pas modifié
  });
  it('empreinte indépendante de l’ordre des clés et de la révision locale', async () => {
    expect(await recordHash({ a: 1, b: [1, 2] })).toBe(await recordHash({ b: [1, 2], a: 1 }));
    expect(await recordHash({ a: [1, 2] })).not.toBe(await recordHash({ a: [2, 1] }));
    const one = collectProfileRecords(profile('p', 'X'), { ...fixture(), shoes: [{ id: 's', name: 'P', status: 'active', isDefault: false, revision: 1 }] });
    const two = collectProfileRecords(profile('p', 'X', { revision: 9 }), { ...fixture(), shoes: [{ id: 's', name: 'P', status: 'active', isDefault: false, revision: 5 }] });
    expect(await Promise.all(one.map(r => recordHash(r.value)))).toEqual(await Promise.all(two.map(r => recordHash(r.value))));
  });
});

describe('base runklmrun-sync', () => {
  it('n’existe pas avant la première action et ne se crée pas à la lecture', async () => {
    const name = syncName();
    expect(await readSyncDevice(name)).toBeUndefined(); expect(await readLedger(name)).toEqual(new Map());
    await markPending('p', new Date(), name); expect(await readPending(name)).toEqual([]);
    expect(await syncDatabaseExists(name)).toBe(false);
  });
  it('crée une identité de poste stable, renommable, et refuse un nom vide ou un autre nom de base', async () => {
    const name = syncName();
    await expect(ensureSyncDevice('  ', new Date(), name)).rejects.toThrow('nom de poste');
    const first = await ensureSyncDevice(' inspiron ', new Date('2026-12-19T10:00:00Z'), name);
    expect(first).toMatchObject({ deviceName: 'inspiron', createdAt: '2026-12-19T10:00:00.000Z', imports: [] });
    const renamed = await ensureSyncDevice('Inspiron Klm', new Date(), name);
    expect(renamed.deviceId).toBe(first.deviceId); expect(renamed.deviceName).toBe('Inspiron Klm');
    expect(() => openSyncDatabase('runklmrun')).toThrow();
  });
  it('conserve le registre, pierres tombales comprises, et refuse une entrée altérée', async () => {
    const name = syncName();
    const key = recordKey({ profileId: 'p', kind: 'session', recordId: 'x' }), gone = recordKey({ profileId: 'p', kind: 'shoe', recordId: 'y' });
    const ledger = new Map<string, LedgerEntry>([[key, { versions: { A: 2 }, hash: 'h' }], [gone, { versions: { A: 1, B: 3 }, deletedAt: '2026-12-01T00:00:00.000Z' }]]);
    await writeLedger(ledger, name);
    expect(await readLedger(name)).toEqual(ledger);
    await writeLedger(new Map([[key, { versions: { A: 3 }, hash: 'h2' }]]), name);
    expect([...(await readLedger(name)).keys()]).toEqual([key]);
    await expect(writeLedger(new Map([[key, { versions: { A: 0 }, hash: 'h' }]]), name)).rejects.toThrow('altéré');
    expect((await readLedger(name)).get(key)).toEqual({ versions: { A: 3 }, hash: 'h2' }); // rien d'écrit
  });
  it('rappel « non exporté » une fois la synchronisation en place, sans perdre une saisie faite pendant l’export', async () => {
    const name = syncName(); await ensureSyncDevice('inspiron', new Date(), name);
    await markPending('p', new Date('2026-12-19T10:00:00Z'), name); await markPending('p', new Date('2026-12-19T11:00:00Z'), name);
    expect(await readPending(name)).toEqual([{ profileId: 'p', since: '2026-12-19T10:00:00.000Z', last: '2026-12-19T11:00:00.000Z' }]);
    await markPending('q', new Date('2026-12-19T12:30:00Z'), name);
    // Export commencé à 12 h : « p » est effacé, « q » (modifié pendant l'export) garde son rappel.
    await commitExport(new Map(), '2026-12-19T13:00:00.000Z', '2026-12-19T12:00:00.000Z', name);
    expect((await readPending(name)).map(p => p.profileId)).toEqual(['q']);
    expect((await readSyncDevice(name))?.lastExportAt).toBe('2026-12-19T13:00:00.000Z');
  });
});

describe('lecture de tous les profils', () => {
  it('lit chaque profil actif dans sa base, ignore un profil en suppression et ne modifie rien', async () => {
    const a = profile('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Klm'), b = profile('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Invité');
    const deleting = profile('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'Ancien', { status: 'deleting' });
    names.push(a.databaseName, b.databaseName, deleting.databaseName);
    await writeProfileRegistry({ migration: 'complete', lastUsedProfileId: a.id, profiles: [a, b, deleting] });
    await createSessionRepository(a.databaseName).save({ id: 'tcx:1', title: 'Synthétique', date: '2026-12-01', durationSeconds: 600 });
    await createSessionRepository(b.databaseName).save({ id: 'tcx:1', title: 'Même identifiant, autre profil', date: '2026-12-02', durationSeconds: 900 });
    const snapshots = await readProfileSnapshots();
    expect(snapshots.map(s => s.profile.id)).toEqual([a.id, b.id]);
    const current = await readCurrentSyncRecords(snapshots);
    expect([...current.keys()].map(parseRecordKey)).toEqual([
      { profileId: a.id, kind: 'profile', recordId: a.id }, { profileId: a.id, kind: 'session', recordId: 'tcx:1' },
      { profileId: b.id, kind: 'profile', recordId: b.id }, { profileId: b.id, kind: 'session', recordId: 'tcx:1' }]);
    const again = await readCurrentSyncRecords(await readProfileSnapshots());
    expect([...again].map(([k, v]) => [k, v.hash])).toEqual([...current].map(([k, v]) => [k, v.hash]));
    // Premier relevé : chaque élément reçoit sa première version, à l'identifiant du poste.
    const ledger = recordLocalChanges(new Map(), current, 'poste-A', '2026-12-19T00:00:00.000Z');
    expect([...ledger.values()].every(entry => entry.versions['poste-A'] === 1 && entry.hash)).toBe(true);
    expect(await syncDatabaseExists()).toBe(false); // la lecture ne crée pas la base de synchro
  });
  it('refuse de lire tant que la migration des profils n’est pas terminée', async () => {
    await writeProfileRegistry({ migration: 'copying', profiles: [] });
    await expect(readProfileSnapshots()).rejects.toThrow('pas encore prêts');
  });
});
