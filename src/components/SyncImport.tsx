import { useRef, useState } from 'react';
import { acquireOperation, useOperationBusy } from './operation-guard';
import { commitSyncImport, prepareSyncImport, type SyncImportPreview, type SyncImportReport } from '../storage/sync-import';
import type { Resolution } from '../core/sync/ledger';
import { syncErrorMessage } from './sync-status';
import { autoSync, useAutoSync } from './auto-sync';

const dateTime = (value: string) => new Date(value).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });
const plural = (count: number, word: string) => `${count} ${word}${count > 1 ? 's' : ''}`;

function reportText(report: SyncImportReport) {
  const parts = [plural(report.added, 'ajout'), plural(report.modified, 'modification'), plural(report.deleted, 'suppression')];
  if (report.conflictsResolved) parts.push(plural(report.conflictsResolved, 'conflit tranché'));
  return `Synchronisation appliquée : ${parts.join(', ')}.`;
}

export function SyncImport() {
  const busy = useOperationBusy();
  const input = useRef<HTMLInputElement>(null);
  const [phase, setPhase] = useState<'idle' | 'reading' | 'applying'>('idle');
  const [manualPreview, setPreview] = useState<SyncImportPreview>();
  // Fichier lu par le relais local qui attend une décision (premier raccordement ou conflit).
  const auto = useAutoSync(), pending = auto.pendingPreview;
  const automatic = !manualPreview && pending !== undefined;
  const preview = manualPreview ?? pending;
  const [choices, setChoices] = useState<Record<string, Resolution>>({});
  const [report, setReport] = useState<SyncImportReport>();
  const [error, setError] = useState('');
  const release = useRef<(() => void) | undefined>(undefined);
  const finish = () => { release.current?.(); release.current = undefined; if (input.current) input.current.value = ''; };

  async function read(file: File) {
    const unlock = acquireOperation(); if (!unlock) return;
    release.current = unlock; setPhase('reading'); setError(''); setReport(undefined); setPreview(undefined); setChoices({});
    try { setPreview(await prepareSyncImport(file)); }
    catch (failure) { setError(syncErrorMessage(failure)); finish(); }
    finally { setPhase('idle'); }
  }
  function cancel() { setPreview(undefined); setChoices({}); finish(); if (automatic) autoSync.settlePending(false); }
  async function apply() {
    if (!preview) return;
    if (automatic) { const unlock = acquireOperation(); if (!unlock) return; release.current = unlock; }
    setPhase('applying'); setError('');
    let applied = false;
    try { setReport(await commitSyncImport(preview, choices)); setPreview(undefined); setChoices({}); applied = true; }
    catch (failure) { setError(syncErrorMessage(failure)); setPreview(undefined); }
    finally {
      setPhase('idle'); finish();
      // Après la décision, la synchronisation reprend : autres fichiers, puis mise à jour du fichier de ce poste.
      if (automatic) autoSync.settlePending(applied);
    }
  }

  const allChosen = preview?.conflicts.every(conflict => choices[conflict.key]) ?? false;
  const from = preview?.document.device.deviceName;
  const nothing = preview && !preview.plan.changes.length && !preview.conflicts.length && !preview.document.details.length;
  return <div className="sync-import">
    <h3>Importer le fichier d’un autre poste</h3>
    <label htmlFor="sync-import-file">Fichier de synchronisation d’un autre poste</label>
    <input id="sync-import-file" ref={input} type="file" accept=".gz,.json,application/gzip,application/json" disabled={busy || phase !== 'idle' || !!preview}
      onChange={event => { const file = event.target.files?.[0]; if (file) void read(file); }} />
    {phase === 'reading' && <p role="status">Lecture et vérification du fichier…</p>}
    {preview && <section className="sync-preview" aria-labelledby="sync-preview-title">
      <h4 id="sync-preview-title">Aperçu de la synchronisation</h4>
      <p>Fichier de « {from} », exporté le {dateTime(preview.document.exportedAt)}{automatic ? ', lu automatiquement dans le dossier synchronisé' : ''}.</p>
      {preview.firstJoin && <p className="notice">Premier raccordement : ce poste n’a pas encore de données et adopte celles de « {from} ».
        {preview.removedEmptyProfiles.length > 0 && ` Le profil vide de ce poste (${preview.removedEmptyProfiles.map(p => `« ${p.displayName} »`).join(', ')}) sera retiré.`}</p>}
      {nothing ? <p>Ce poste est déjà à jour : rien à appliquer.</p> : <ul>
        <li>{plural(preview.summary.added, 'élément')} à ajouter{preview.summary.newProfiles.length > 0 && `, dont ${plural(preview.summary.newProfiles.length, 'profil')} : ${preview.summary.newProfiles.map(n => `« ${n} »`).join(', ')}`}</li>
        <li>{plural(preview.summary.modified, 'élément')} à mettre à jour</li>
        <li>{plural(preview.summary.deleted, 'élément')} à supprimer{preview.summary.deletedProfiles.length > 0 && `, dont ${plural(preview.summary.deletedProfiles.length, 'profil')} : ${preview.summary.deletedProfiles.map(n => `« ${n} »`).join(', ')}`}</li>
      </ul>}
      {preview.conflicts.length > 0 && <>
        <h5>{plural(preview.conflicts.length, 'conflit')} à trancher</h5>
        <p>Ces éléments ont été modifiés sur les deux postes. Choisissez la version à garder ; votre choix sera transmis à l’autre poste au prochain export.</p>
        {preview.conflicts.map((conflict, index) => <fieldset key={conflict.key} className="sync-conflict">
          <legend>{conflict.label}</legend>
          {(['local', 'incoming'] as const).map(choice => <label key={choice}>
            <input type="radio" name={`sync-conflict-${index}`} checked={choices[conflict.key] === choice}
              onChange={() => setChoices(value => ({ ...value, [conflict.key]: choice }))} />
            {choice === 'local' ? `Garder la version de ce poste (${conflict.local.toLowerCase()})` : `Prendre la version de « ${from} » (${conflict.incoming.charAt(0).toLowerCase()}${conflict.incoming.slice(1)})`}
          </label>)}
        </fieldset>)}
      </>}
      <div className="sync-actions">
        <button type="button" className="button" disabled={phase !== 'idle' || !allChosen} onClick={apply}>{nothing ? 'Enregistrer l’import' : 'Appliquer la synchronisation'}</button>
        <button type="button" className="button button-secondary" disabled={phase !== 'idle'} onClick={cancel}>Annuler</button>
      </div>
      {!allChosen && <p>Choisissez une version pour chaque conflit avant d’appliquer.</p>}
    </section>}
    {phase === 'applying' && <p role="status">Application de la synchronisation…</p>}
    {report && <div role="status">
      <p>{reportText(report)}</p>
      {report.warnings.map(warning => <p key={warning}>{warning}</p>)}
      {report.needsExport && auto.relay !== 'present' && <p className="notice">Exportez maintenant le fichier de ce poste pour transmettre vos choix et vos modifications à l’autre poste.</p>}
    </div>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
