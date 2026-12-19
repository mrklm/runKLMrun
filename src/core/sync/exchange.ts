import type { SessionDetails } from '../../types/session';
import type { CurrentRecord, Ledger } from './ledger';
import { parseRecordKey, type SyncKind, type SyncRecord } from './records';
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
