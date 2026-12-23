import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrapProfiles } from '../storage/profile-bootstrap';
import { readProfileRegistry, writeProfileRegistry } from '../storage/profile-registry';
import { createSessionRepository } from '../storage/database';
import { ensureSyncDevice, markPending } from '../storage/sync-database';
import { commitSyncImport } from '../storage/sync-import';
import type { RelayClient, RelayFile } from '../storage/sync-relay';
import type { RunnerProfile } from '../types/runner-profile';
import { createAutoSync } from './auto-sync';

/** Chaque poste a son propre IndexedDB simulé ; le dossier synchronisé est une simple table en mémoire. */
const original = globalThis.indexedDB;
const devices = { inspiron: new IDBFactory(), tablette: new IDBFactory() };
const on = (device: keyof typeof devices) => { globalThis.indexedDB = devices[device]; };
let folder = new Map<string, Blob>();
let pings = 0;
afterEach(() => { globalThis.indexedDB = original; devices.inspiron = new IDBFactory(); devices.tablette = new IDBFactory(); folder = new Map(); pings = 0; });

function relay(available = true): RelayClient {
  return {
    async ping() { pings++; return available; },
    async list() { return [...folder].map(([name, file]): RelayFile => ({ name, size: file.size, modified: 0 })).sort((a, b) => a.name.localeCompare(b.name)); },
    async read(name) { const file = folder.get(name); if (!file) throw new Error('absent'); return file; },
    async write(name, file) { folder.set(name, file); },
  };
}
const sync = (available = true) => createAutoSync({ relay: relay(available), appVersion: 'test' });

const klm: RunnerProfile = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', displayName: 'Klm', databaseName: 'runklmrun-user-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z', revision: 4, status: 'active' };
const recent = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
const repository = () => createSessionRepository(klm.databaseName);
// Le suivi des modifications (startSyncTracking) n'est pas lancé ici : on pose l'indicateur, après le court silence qui suit un import.
const touched = () => markPending(klm.id, new Date(Date.now() + 60_000));
const titles = async () => (await repository().list()).map(session => session.title).sort();

async function seedInspiron() {
  on('inspiron');
  await writeProfileRegistry({ migration: 'complete', lastUsedProfileId: klm.id, profiles: [klm] });
  await repository().save({ id: 'tcx:a', title: 'Sortie A', date: recent, durationSeconds: 1800, distanceMeters: 5000 });
  await ensureSyncDevice('Inspiron');
}
/** Inspiron qui publie son fichier, puis tablette neuve raccordée après confirmation. */
async function connectedPair() {
  await seedInspiron();
  expect((await sync().synchronize('manual'))?.exported).toBe(true);
  on('tablette');
  await bootstrapProfiles();
  await ensureSyncDevice('Tablette');
  const tablet = sync();
  await tablet.synchronize('opening');
  const preview = tablet.getState().pendingPreview!;
  await commitSyncImport(preview, {});
  tablet.settlePending(true);
  await new Promise(resolve => setTimeout(resolve, 50));
  while (tablet.getState().running) await new Promise(resolve => setTimeout(resolve, 20));
  return tablet;
}

describe('synchronisation automatique par le relais local', () => {
  it('ne contacte pas le relais tant que la synchronisation n’est pas activée', async () => {
    on('inspiron');
    const auto = sync();
    expect(await auto.synchronize('opening')).toBeUndefined();
    expect(pings).toBe(0);
    expect(auto.getState()).toMatchObject({ relay: 'unknown', running: false, opening: false });
  });

  it('relais absent ou refusé : rien ne change, l’échange manuel reste disponible', async () => {
    await seedInspiron();
    const auto = sync(false);
    expect(await auto.synchronize('opening')).toBeUndefined();
    expect(auto.getState().relay).toBe('absent');
    expect(folder.size).toBe(0);
  });

  it('un poste jamais raccordé n’exporte pas seul à l’ouverture, mais sur demande s’il est le premier', async () => {
    await seedInspiron();
    const auto = sync();
    expect(await auto.synchronize('opening')).toMatchObject({ exported: false });
    expect(folder.size).toBe(0);
    expect(await auto.synchronize('manual')).toMatchObject({ exported: true });
    expect([...folder.keys()]).toEqual(['runklmrun-synchro-inspiron.json.gz']);
  });

  it('premier raccordement : l’aperçu attend la confirmation, rien n’est appliqué ni exporté', async () => {
    await seedInspiron();
    await sync().synchronize('manual');
    on('tablette');
    await bootstrapProfiles();
    await ensureSyncDevice('Tablette');
    const tablet = sync();
    await tablet.synchronize('opening');
    expect(tablet.getState().pendingPreview?.firstJoin).toBe(true);
    expect((await readProfileRegistry())!.profiles.map(profile => profile.id)).not.toContain(klm.id);
    expect([...folder.keys()]).toEqual(['runklmrun-synchro-inspiron.json.gz']);
  });

  it('sortie saisie sur la tablette, reçue sur l’Inspiron à l’ouverture sans question, puis suppression renvoyée', async () => {
    const tablet = await connectedPair();
    expect([...folder.keys()]).toEqual(['runklmrun-synchro-inspiron.json.gz', 'runklmrun-synchro-tablette.json.gz']);
    await repository().save({ id: 'manual:test', title: 'TEST', date: recent, durationSeconds: 600 });
    await touched();
    expect(await tablet.synchronize('change')).toMatchObject({ imported: 0, exported: true });

    on('inspiron');
    const inspiron = sync();
    expect(await inspiron.synchronize('opening')).toMatchObject({ imported: 1, added: 1, exported: false });
    expect(await titles()).toEqual(['Sortie A', 'TEST']);
    expect(inspiron.getState().message).toBe('Synchronisation effectuée : 1 ajout, 0 modification, 0 suppression reçus.');
    // Le même fichier n'est pas réappliqué.
    expect(await inspiron.synchronize('opening')).toMatchObject({ imported: 0 });

    await repository().remove!('manual:test');
    await touched();
    expect(await inspiron.synchronize('change')).toMatchObject({ exported: true });
    on('tablette');
    expect(await sync().synchronize('opening')).toMatchObject({ imported: 1, deleted: 1 });
    expect(await titles()).toEqual(['Sortie A']);
  });

  it('avant de quitter la page, l’envoi en cours est attendu jusqu’au fichier écrit', async () => {
    const tablet = await connectedPair();
    const before = folder.get('runklmrun-synchro-tablette.json.gz');
    await repository().save({ id: 'tcx:b', title: 'Sortie B (tablette)', date: recent, durationSeconds: 1200, distanceMeters: 3000 });
    await touched();
    void tablet.synchronize('change');
    expect(tablet.getState().running).toBe(true);
    await tablet.settle();
    expect(tablet.getState().running).toBe(false);
    expect(folder.get('runklmrun-synchro-tablette.json.gz')).not.toBe(before);
    await tablet.settle(); // rien en attente : réponse immédiate
  });

  it('conflit : l’aperçu attend un choix, sans rien appliquer', async () => {
    const tablet = await connectedPair();
    await repository().save({ id: 'tcx:a', title: 'Sortie A (tablette)', date: recent, durationSeconds: 1800, distanceMeters: 5000 });
    await touched();
    await tablet.synchronize('change');
    on('inspiron');
    await repository().save({ id: 'tcx:a', title: 'Sortie A (Inspiron)', date: recent, durationSeconds: 1800, distanceMeters: 5000 });
    await touched();
    const inspiron = sync();
    expect(await inspiron.synchronize('opening')).toMatchObject({ imported: 0, exported: false });
    expect(inspiron.getState().pendingPreview?.conflicts.map(conflict => conflict.label)).toEqual(['Sortie « Sortie A (Inspiron) du ' + recent.split('-').reverse().join('/') + ' » (profil « Klm »)']);
    expect(await titles()).toEqual(['Sortie A (Inspiron)']);
  });

  it('un fichier illisible est signalé et n’empêche pas les autres', async () => {
    const tablet = await connectedPair();
    await repository().save({ id: 'manual:b', title: 'Sortie B', date: recent, durationSeconds: 900 });
    await touched();
    await tablet.synchronize('change');
    folder.set('runklmrun-synchro-abime.json.gz', new Blob([new Uint8Array([0x1f, 0x8b, 1, 2, 3])]));
    on('inspiron');
    const inspiron = sync();
    const result = await inspiron.synchronize('opening');
    expect(result).toMatchObject({ imported: 1, added: 1 });
    expect(result?.skipped).toHaveLength(1);
    expect(result?.skipped[0]).toContain('runklmrun-synchro-abime.json.gz');
    expect(inspiron.getState().message).toContain('Fichier ignoré');
  });
});
