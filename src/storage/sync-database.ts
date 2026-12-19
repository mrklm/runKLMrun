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
  imports: { fromDeviceId: string; fromDeviceName: string; importedAt: string; fileDigest: string }[];
}
export interface StoredSyncRecord extends LedgerEntry { profileId: string; kind: SyncKind; recordId: string }
interface SyncDatabase extends DBSchema {
  device: { key: 'local'; value: SyncDevice };
  records: { key: [string, string, string]; value: StoredSyncRecord; indexes: { profileId: string } };
  pending: { key: string; value: { profileId: string; since: string } };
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
  try {
    const tx = db.transaction('pending', 'readwrite');
    if (!await tx.store.get(profileId)) await tx.store.put({ profileId, since: now.toISOString() });
    await tx.done;
  } finally { db.close(); }
}
export async function readPending(name = SYNC_DATABASE_NAME): Promise<{ profileId: string; since: string }[]> {
  if (!await syncDatabaseExists(name)) return [];
  const db = await openSyncDatabase(name);
  try { return await db.getAll('pending'); } finally { db.close(); }
}
export async function clearPending(name = SYNC_DATABASE_NAME): Promise<void> {
  const db = await openSyncDatabase(name);
  try { await db.clear('pending'); } finally { db.close(); }
}
