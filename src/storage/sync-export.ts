import { canonicalJson, sha256Bytes } from '../backup/format';
import { BackupError } from '../backup/validation';
import { classifyDetails } from '../core/analysis/detail-retention';
import { recordLocalChanges } from '../core/sync/ledger';
import { buildExchangePayload, exchangeFileName, type ExchangeDocument } from '../core/sync/exchange';
import { commitExport, readLedger, readSyncDevice, SYNC_DATABASE_NAME, withSyncLock } from './sync-database';
import { readCurrentSyncRecords, readProfileSnapshots } from './sync-records';

export interface SyncExport {
  file: Blob;
  fileName: string;
  summary: { profiles: number; records: number; tombstones: number; details: number };
}

/** Document signé : empreinte SHA-256 du JSON canonique sans le champ `integrity`. */
export async function signExchange(payload: Omit<ExchangeDocument, 'integrity'>): Promise<ExchangeDocument> {
  const digest = await sha256Bytes(new TextEncoder().encode(canonicalJson(payload)));
  return { ...payload, integrity: { algorithm: 'SHA-256', digest } };
}
async function gzip(text: string): Promise<Blob> {
  if (typeof CompressionStream === 'undefined') throw new BackupError('Votre navigateur ne permet pas de créer un fichier compressé. Utilisez un navigateur compatible.');
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Response(stream).blob();
}

/**
 * Lecture seule des profils, puis enregistrement du registre exporté dans `runklmrun-sync`.
 * Les bases des profils ne sont jamais modifiées.
 */
export function createSyncExport({ appVersion, now = () => new Date(), name = SYNC_DATABASE_NAME }: { appVersion: string; now?: () => Date; name?: string }): Promise<SyncExport> {
  return withSyncLock(name, () => exportUnderLock(appVersion, now, name));
}
async function exportUnderLock(appVersion: string, now: () => Date, name: string): Promise<SyncExport> {
  const device = await readSyncDevice(name);
  if (!device) throw new BackupError('Activez d’abord la synchronisation sur ce poste.');
  const startedAt = now().toISOString();
  const snapshots = await readProfileSnapshots();
  const current = await readCurrentSyncRecords(snapshots);
  const exportedAt = now().toISOString();
  const ledger = recordLocalChanges(await readLedger(name), current, device.deviceId, exportedAt);
  const reference = new Date(exportedAt);
  const details = snapshots.flatMap(({ profile, data }) => {
    const sessions = new Map(data.sessions.map(session => [session.id, session]));
    // Même règle que la conservation automatique : rien d'expiré ne quitte le poste.
    return data.details.filter(detail => classifyDetails(sessions.get(detail.id) ?? {}, reference) !== 'expired')
      .map(detail => ({ profileId: profile.id, detail }));
  });
  const payload = buildExchangePayload({ device: { deviceId: device.deviceId, deviceName: device.deviceName }, ledger, current, details, exportedAt, appVersion });
  const document = await signExchange(payload);
  const file = await gzip(canonicalJson(document));
  await commitExport(ledger, exportedAt, startedAt, name);
  return {
    file, fileName: exchangeFileName(device.deviceName),
    summary: { profiles: snapshots.length, records: payload.records.filter(r => r.hash !== undefined).length,
      tombstones: payload.records.filter(r => r.hash === undefined).length, details: details.length },
  };
}
