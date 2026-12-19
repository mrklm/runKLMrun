import { useState } from 'react';
import { acquireOperation, useOperationBusy } from './operation-guard';
import { downloadSyncExport, exportSummaryText, syncErrorMessage, useSyncStatus } from './sync-status';

/** Rappel discret, affiché seulement si la synchronisation est activée et que des modifications attendent. */
export function SyncReminder() {
  const status = useSyncStatus();
  const busy = useOperationBusy();
  const [working, setWorking] = useState(false);
  const [result, setResult] = useState<{ text: string; error: boolean }>();
  if (!status.device || (!status.pending.length && !result)) return null;
  async function exportNow() {
    const release = acquireOperation(); if (!release) return;
    setWorking(true); setResult(undefined);
    try { setResult({ text: exportSummaryText(await downloadSyncExport()), error: false }); }
    catch (error) { setResult({ text: syncErrorMessage(error), error: true }); }
    finally { setWorking(false); release(); }
  }
  return <div className="sync-reminder" role="region" aria-label="Synchronisation entre postes">
    {status.pending.length > 0 && <>
      <p>Des modifications n’ont pas encore été exportées pour la synchronisation entre postes.</p>
      <button type="button" className="button" disabled={working || busy} onClick={exportNow}>{working ? 'Export…' : 'Exporter maintenant'}</button>
    </>}
    {result && <p role={result.error ? 'alert' : 'status'}>{result.text}
      {!result.error && <button type="button" className="sync-reminder-close" onClick={() => setResult(undefined)}>Fermer</button>}</p>}
  </div>;
}
