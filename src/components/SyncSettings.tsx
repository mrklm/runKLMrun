import { useState } from 'react';
import { acquireOperation, useOperationBusy } from './operation-guard';
import { ensureSyncDevice } from '../storage/sync-database';
import { SyncImport } from './SyncImport';
import { downloadSyncExport, exportSummaryText, syncErrorMessage, useSyncStatus } from './sync-status';

const dateTime = (value: string) => new Date(value).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });

export function SyncSettings() {
  const status = useSyncStatus();
  const busy = useOperationBusy();
  const [deviceName, setDeviceName] = useState('');
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  async function run(action: () => Promise<string>) {
    const release = acquireOperation(); if (!release) return;
    setWorking(true); setMessage(''); setError('');
    try { setMessage(await action()); } catch (failure) { setError(syncErrorMessage(failure)); } finally { setWorking(false); release(); }
  }
  if (!status.loaded) return <p role="status">Lecture de l’état de la synchronisation…</p>;
  const disabled = working || busy;
  return <div className="sync-settings">
    <p>Utilisez runKLMrun sur plusieurs postes en échangeant un fichier par poste, par exemple dans un dossier synchronisé. Tous les profils sont concernés. Rien n’est envoyé à un serveur.</p>
    {!status.device ? <>
      <label htmlFor="sync-device-name">Nom de ce poste</label>
      <input id="sync-device-name" value={deviceName} maxLength={60} onChange={event => setDeviceName(event.target.value)} placeholder="Par exemple : Inspiron" />
      <button type="button" className="button" disabled={disabled || !deviceName.trim()}
        onClick={() => run(async () => { await ensureSyncDevice(deviceName); return 'Synchronisation activée sur ce poste. Exportez son fichier, ou importez celui d’un autre poste.'; })}>
        Activer la synchronisation sur ce poste
      </button>
    </> : <>
      <p>Ce poste : <strong>{status.device.deviceName}</strong>. {status.device.lastExportAt ? `Dernier export : ${dateTime(status.device.lastExportAt)}.` : 'Aucun export pour l’instant.'}</p>
      {status.device.imports[0] && <p>Dernier import : {dateTime(status.device.imports[0].importedAt)}, fichier de « {status.device.imports[0].fromDeviceName} ».</p>}
      {status.pending.length > 0 && <p className="notice">Des modifications n’ont pas encore été exportées.</p>}
      <button type="button" className="button" disabled={disabled}
        onClick={() => run(async () => exportSummaryText(await downloadSyncExport()))}>
        Exporter le fichier de synchronisation
      </button>
      <p>Enregistrez le fichier dans le dossier synchronisé, en remplaçant le précédent de ce poste. Dans Firefox, l’option « Toujours demander où enregistrer les fichiers » permet de choisir ce dossier.</p>
      <SyncImport />
    </>}
    {working && <p role="status">Préparation du fichier…</p>}
    {message && <p role="status">{message}</p>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
