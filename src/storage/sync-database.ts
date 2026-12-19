import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { Ledger, LedgerEntry } from '../core/sync/ledger';
import { parseRecordKey, recordKey, type SyncKind } from '../core/sync/records';
import { isVersionVector } from '../core/sync/version-vector';

/**
 * Base propre au poste, distincte des bases des profils et de la base historique :
 * aucune base existante ne change de version. Créée à la première action de synchronisation ;
 * la supprimer désactive la synchronisation sans toucher aux données de course.
 */
export const SYNC_DATABASE_NAME = 'runklmrun-sync';
const VERSION = 1;

export interface SyncDevice {
  id: 'local';
  deviceId: string;
  deviceName: string;
  createdAt: string;
  lastExportAt?: string;
  /** Après un import : les écritures de l'import lui-même ne déclenchent pas le rappel. */
  quietUntil?: string;
  imports: { fromDeviceId: string; fromDeviceName: string; importedAt: string; fileDigest: string }[];
}
/** `profileId` : identifiant d'un profil, ou `registry` pour la liste des profils. */
export interface SyncPending { profileId: string; since: string; last: string }
export interface StoredSyncRecord extends LedgerEntry { profileId: string; kind: SyncKind; recordId: string }
interface SyncDatabase extends DBSchema {
  device: { key: 'local'; value: SyncDevice };
  records: { key: [string, string, string]; value: StoredSyncRecord; indexes: { profileId: string } };
  pending: { key: string; value: SyncPending };
}

export async function syncDatabaseExists(name = SYNC_DATABASE_NAME): Promise<boolean> {
  if (typeof indexedDB.databases !== 'function') return false;
  return (await indexedDB.databases()).some(database => database.name === name);
}
/** À n'appeler que depuis une action de synchronisation : ouvre, et crée au besoin, la base. */
export function openSyncDatabase(name = SYNC_DATABASE_NAME): Promise<IDBPDatabase<SyncDatabase>> {
  if (!name.startsWith(SYNC_DATABASE_NAME)) throw new Error('Nom de base de synchronisation invalide.');
  return openDB<SyncDatabase>(name, VERSION, {
    upgrade(database) {
      if (!database.objectStoreNames.contains('device')) database.createObjectStore('device', { keyPath: 'id' });
      if (!database.objectStoreNames.contains('records'))
        database.createObjectStore('records', { keyPath: ['profileId', 'kind', 'recordId'] }).createIndex('profileId', 'profileId');
      if (!database.objectStoreNames.contains('pending')) database.createObjectStore('pending', { keyPath: 'profileId' });
    },
    blocking() { /* Une version future fermera proprement cette connexion. */ },
  });
}

const validName = (value: string) => value.trim().length > 0 && value.trim().length <= 60;
/** Identité du poste : créée une seule fois ; le nom peut être changé ensuite. */
export async function ensureSyncDevice(deviceName: string, now = new Date(), name = SYNC_DATABASE_NAME): Promise<SyncDevice> {
  if (!validName(deviceName)) throw new Error('Indiquez un nom de poste de 1 à 60 caractères.');
  const db = await openSyncDatabase(name);
  try {
    const tx = db.transaction('device', 'readwrite');
    const existing = await tx.store.get('local');
    const device: SyncDevice = existing ? { ...existing, deviceName: deviceName.trim() }
      : { id: 'local', deviceId: crypto.randomUUID(), deviceName: deviceName.trim(), createdAt: now.toISOString(), imports: [] };
    await tx.store.put(device); await tx.done;
    notifySyncState();
    return device;
  } finally { db.close(); }
}
export async function readSyncDevice(name = SYNC_DATABASE_NAME): Promise<SyncDevice | undefined> {
  if (!await syncDatabaseExists(name)) return undefined;
  const db = await openSyncDatabase(name);
  try { return await db.get('device', 'local'); } finally { db.close(); }
}

function validEntry(record: StoredSyncRecord): LedgerEntry {
  if (!isVersionVector(record.versions) || (record.hash === undefined) === (record.deletedAt === undefined))
    throw new Error('Registre de synchronisation altéré.');
  return record.hash === undefined ? { versions: record.versions, deletedAt: record.deletedAt } : { versions: record.versions, hash: record.hash };
}
export async function readLedger(name = SYNC_DATABASE_NAME): Promise<Map<string, LedgerEntry>> {
  if (!await syncDatabaseExists(name)) return new Map();
  const db = await openSyncDatabase(name);
  try { return new Map((await db.getAll('records')).map(record => [recordKey(record), validEntry(record)])); } finally { db.close(); }
}
/** Remplace tout le registre en une transaction : jamais d'état à moitié écrit. */
export async function writeLedger(ledger: Ledger, name = SYNC_DATABASE_NAME): Promise<void> {
  const records = [...ledger].map(([key, entry]): StoredSyncRecord => ({ ...parseRecordKey(key), ...validEntry({ ...entry } as StoredSyncRecord) }));
  const db = await openSyncDatabase(name);
  try {
    const tx = db.transaction('records', 'readwrite');
    await tx.store.clear();
    for (const record of records) await tx.store.put(record);
    await tx.done;
  } finally { db.close(); }
}

/** Rappel « non exporté » : n'écrit que si la synchronisation a déjà été mise en place sur ce poste. */
export async function markPending(profileId: string, now = new Date(), name = SYNC_DATABASE_NAME): Promise<void> {
  if (!await syncDatabaseExists(name)) return;
  const db = await openSyncDatabase(name);
  let previous: SyncPending | undefined;
  try {
    const tx = db.transaction(['pending', 'device'], 'readwrite'), at = now.toISOString();
    const device = await tx.objectStore('device').get('local');
    if (device?.quietUntil && at < device.quietUntil) { await tx.done; return; }
    const store = tx.objectStore('pending');
    previous = await store.get(profileId);
    await store.put({ profileId, since: previous?.since ?? at, last: previous && previous.last > at ? previous.last : at });
    await tx.done;
  } finally { db.close(); }
  if (!previous) notifySyncState();
}
export async function readPending(name = SYNC_DATABASE_NAME): Promise<SyncPending[]> {
  if (!await syncDatabaseExists(name)) return [];
  const db = await openSyncDatabase(name);
  try { return await db.getAll('pending'); } finally { db.close(); }
}
/**
 * Fin d'un export, en une transaction : registre exporté, date d'export, et rappel effacé
 * seulement pour les modifications antérieures au début de l'export (une saisie faite pendant
 * l'export garde son rappel).
 */
export async function commitExport(ledger: Ledger, exportedAt: string, startedAt: string, name = SYNC_DATABASE_NAME): Promise<SyncDevice> {
  const records = [...ledger].map(([key, entry]): StoredSyncRecord => ({ ...parseRecordKey(key), ...validEntry({ ...entry } as StoredSyncRecord) }));
  const db = await openSyncDatabase(name);
  try {
    const tx = db.transaction(['device', 'records', 'pending'], 'readwrite');
    const device = await tx.objectStore('device').get('local');
    if (!device) throw new Error('La synchronisation n’est pas activée sur ce poste.');
    const updated = { ...device, lastExportAt: exportedAt };
    await tx.objectStore('device').put(updated);
    await tx.objectStore('records').clear();
    for (const record of records) await tx.objectStore('records').put(record);
    for (const pending of await tx.objectStore('pending').getAll()) if (pending.last < startedAt) await tx.objectStore('pending').delete(pending.profileId);
    await tx.done;
    notifySyncState();
    return updated;
  } finally { db.close(); }
}

const QUIET_MS = 3000;
/**
 * Fin d'un import, en une transaction : registre fusionné, trace de l'import, et rappel :
 * effacé si rien n'est à exporter, posé sinon. Un court silence absorbe les notifications
 * des écritures de l'import (dans cet onglet et les autres).
 */
export async function commitImport(ledger: Ledger, entry: SyncDevice['imports'][number], needsExport: boolean, at: Date, name = SYNC_DATABASE_NAME): Promise<void> {
  const records = [...ledger].map(([key, value]): StoredSyncRecord => ({ ...parseRecordKey(key), ...validEntry({ ...value } as StoredSyncRecord) }));
  const db = await openSyncDatabase(name);
  try {
    const tx = db.transaction(['device', 'records', 'pending'], 'readwrite');
    const device = await tx.objectStore('device').get('local');
    if (!device) throw new Error('La synchronisation n’est pas activée sur ce poste.');
    await tx.objectStore('device').put({ ...device, quietUntil: new Date(at.getTime() + QUIET_MS).toISOString(), imports: [entry, ...device.imports].slice(0, 20) });
    await tx.objectStore('records').clear();
    for (const record of records) await tx.objectStore('records').put(record);
    await tx.objectStore('pending').clear();
    if (needsExport) await tx.objectStore('pending').put({ profileId: 'registry', since: at.toISOString(), last: at.toISOString() });
    await tx.done;
  } finally { db.close(); }
  notifySyncState();
}

/** Un seul export ou import à la fois, tous onglets confondus. */
export function withSyncLock<T>(name: string, action: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  return locks ? locks.request(`runklmrun-sync-${name}`, action) as Promise<T> : action();
}

/** Avertit les rappels ouverts (cet onglet et les autres) qu'un état de synchronisation a changé. */
const SYNC_CHANNEL = 'runklmrun-sync-changed';
const syncListeners = new Set<() => void>();
export function notifySyncState() {
  syncListeners.forEach(listener => listener());
  if (typeof BroadcastChannel !== 'undefined') try { const channel = new BroadcastChannel(SYNC_CHANNEL); channel.postMessage('changed'); channel.close(); } catch { /* Rafraîchissement local seulement. */ }
}
export function subscribeSyncState(listener: () => void) {
  syncListeners.add(listener);
  let channel: BroadcastChannel | undefined;
  if (typeof BroadcastChannel !== 'undefined') try { channel = new BroadcastChannel(SYNC_CHANNEL); channel.onmessage = () => listener(); } catch { /* Sans canal. */ }
  return () => { syncListeners.delete(listener); channel?.close(); };
}
