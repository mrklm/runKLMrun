import { useEffect, useState } from 'react';
import { readPending, readSyncDevice, subscribeSyncState, type SyncDevice, type SyncPending } from '../storage/sync-database';
import { createSyncExport, type SyncExport } from '../storage/sync-export';

export interface SyncStatus { loaded: boolean; device?: SyncDevice; pending: SyncPending[] }

/** État de la synchronisation de ce poste, rafraîchi après chaque changement et au retour sur l'onglet. */
export function useSyncStatus(): SyncStatus {
  const [status, setStatus] = useState<SyncStatus>({ loaded: false, pending: [] });
  useEffect(() => {
    let generation = 0;
    const refresh = () => {
      const current = ++generation;
      void Promise.all([readSyncDevice(), readPending()]).then(([device, pending]) => {
        if (current === generation) setStatus({ loaded: true, device, pending: device ? pending : [] });
      }).catch(() => { if (current === generation) setStatus({ loaded: true, pending: [] }); });
    };
    const unsubscribe = subscribeSyncState(refresh);
    window.addEventListener('focus', refresh);
    refresh();
    return () => { generation++; unsubscribe(); window.removeEventListener('focus', refresh); };
  }, []);
  return status;
}

/** Export puis téléchargement ; le nom de fichier est stable pour remplacer l'export précédent. */
export async function downloadSyncExport(): Promise<SyncExport['summary']> {
  const { file, fileName, summary } = await createSyncExport({ appVersion: __APP_VERSION__ });
  const url = URL.createObjectURL(file), anchor = document.createElement('a');
  anchor.href = url; anchor.download = fileName;
  document.body.append(anchor); anchor.click(); anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return summary;
}

export function syncErrorMessage(error: unknown) {
  return error instanceof Error && error.message ? error.message : 'L’export a échoué. Vos données ne sont pas modifiées ; réessayez.';
}
export function exportSummaryText({ profiles, records, tombstones, details }: SyncExport['summary']) {
  return `Fichier de synchronisation exporté : ${profiles} profil${profiles > 1 ? 's' : ''}, ${records} élément${records > 1 ? 's' : ''}`
    + `${tombstones ? `, ${tombstones} suppression${tombstones > 1 ? 's' : ''}` : ''}, ${details} séance${details > 1 ? 's' : ''} avec détails. `
    + 'Enregistrez-le dans le dossier synchronisé, en remplaçant le fichier précédent de ce poste.';
}
