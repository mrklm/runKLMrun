import type { SessionDetails } from '../../types/session';
import type { CurrentRecord, Ledger } from './ledger';
import { parseRecordKey, SYNC_KINDS, type SyncKind, type SyncRecord } from './records';
import type { VersionVector } from './version-vector';

/**
 * Fichier d'échange d'un poste : document distinct des sauvegardes (il couvre tous les profils).
 * Une restauration ordinaire le refuse ; seule la synchronisation le lit.
 */
export const SYNC_FORMAT = 'runKLMrun-sync';
export const SYNC_FORMAT_VERSION = 1;

export interface ExchangeRecord {
  profileId: string;
  kind: SyncKind;
  recordId: string;
  versions: VersionVector;
  /** Présents ensemble pour un élément vivant ; absents pour une pierre tombale. */
  hash?: string;
  value?: unknown;
  deletedAt?: string;
}
export interface ExchangePayload {
  format: typeof SYNC_FORMAT;
  formatVersion: typeof SYNC_FORMAT_VERSION;
  exportedAt: string;
  appVersion: string;
  device: { deviceId: string; deviceName: string };
  records: ExchangeRecord[];
  /** Détails encore dans la limite de conservation, rangés par profil ; jamais versionnés. */
  details: { profileId: string; detail: SessionDetails }[];
}
export interface ExchangeDocument extends ExchangePayload { integrity: { algorithm: 'SHA-256'; digest: string } }

/** Construit le contenu du fichier à partir du registre déjà mis à jour par `recordLocalChanges`. */
export function buildExchangePayload(input: {
  device: { deviceId: string; deviceName: string };
  ledger: Ledger;
  current: ReadonlyMap<string, CurrentRecord<SyncRecord>>;
  details: { profileId: string; detail: SessionDetails }[];
  exportedAt: string;
  appVersion: string;
}): ExchangePayload {
  const records = [...input.ledger].map(([key, entry]): ExchangeRecord => {
    const id = parseRecordKey(key);
    if (entry.hash === undefined) return { ...id, versions: entry.versions, deletedAt: entry.deletedAt };
    const current = input.current.get(key);
    if (!current || current.hash !== entry.hash) throw new Error('Registre et données ne correspondent pas : relancez l’export.');
    return { ...id, versions: entry.versions, hash: entry.hash, value: current.value.value };
  }).sort((a, b) => compareIds(a, b));
  const details = [...input.details].sort((a, b) => compareText(a.profileId, b.profileId) || compareText(a.detail.id, b.detail.id));
  return { format: SYNC_FORMAT, formatVersion: SYNC_FORMAT_VERSION, exportedAt: input.exportedAt, appVersion: input.appVersion,
    device: { ...input.device }, records, details };
}

/** Nom de fichier stable par poste : le nouvel export remplace l'ancien dans le dossier synchronisé. */
export function exchangeFileName(deviceName: string): string {
  const slug = deviceName.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `runklmrun-synchro-${slug || 'poste'}.json.gz`;
}

const compareText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const compareIds = (a: ExchangeRecord, b: ExchangeRecord) => compareText(a.profileId, b.profileId) || compareText(a.kind, b.kind) || compareText(a.recordId, b.recordId);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown, max = 200): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;
const isInstant = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value) && Number.isFinite(Date.parse(value));
const isDigest = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

/** Structure du fichier reçu ; le contenu des éléments est validé ensuite, profil par profil. */
export function validateExchangeDocument(value: unknown): asserts value is ExchangeDocument {
  const fail = (detail: string): never => { throw new Error(`Fichier de synchronisation invalide : ${detail}.`); };
  if (!isObject(value) || value.format !== SYNC_FORMAT) fail('ce n’est pas un fichier de synchronisation runKLMrun');
  const document = value as Record<string, unknown>;
  if (document.formatVersion !== SYNC_FORMAT_VERSION) fail('version de fichier non prise en charge ; mettez à jour runKLMrun sur ce poste');
  if (!isInstant(document.exportedAt) || !isText(document.appVersion, 40)) fail('en-tête');
  const device = document.device;
  if (!isObject(device) || !isText(device.deviceId, 100) || !isText(device.deviceName, 60)) fail('poste d’origine');
  const integrity = document.integrity;
  if (!isObject(integrity) || integrity.algorithm !== 'SHA-256' || !isDigest(integrity.digest)) fail('empreinte');
  if (!Array.isArray(document.records) || !Array.isArray(document.details)) fail('contenu');
  const seen = new Set<string>();
  for (const record of document.records as unknown[]) {
    if (!isObject(record) || !isText(record.profileId) || !isText(record.recordId, 500) || !(SYNC_KINDS_SET as Set<unknown>).has(record.kind)) fail('élément');
    const item = record as Record<string, unknown>;
    if (!isObject(item.versions) || !Object.entries(item.versions).every(([key, counter]) => key.length > 0 && Number.isSafeInteger(counter) && (counter as number) > 0)) fail('versions');
    const live = item.hash !== undefined;
    if (live ? (!isDigest(item.hash) || item.value === undefined || item.deletedAt !== undefined) : (item.value !== undefined || !isInstant(item.deletedAt))) fail('élément vivant ou supprimé');
    const key = JSON.stringify([item.profileId, item.kind, item.recordId]);
    if (seen.has(key)) fail('élément en double');
    seen.add(key);
  }
  for (const entry of document.details as unknown[])
    if (!isObject(entry) || !isText(entry.profileId) || !isObject(entry.detail) || !isText(entry.detail.id, 500)) fail('détails');
}
const SYNC_KINDS_SET = new Set<string>(SYNC_KINDS);
