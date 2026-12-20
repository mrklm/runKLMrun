import { useEffect, useMemo, useRef, useState } from 'react';
import { acquireOperation, useOperationBusy } from './operation-guard';
import { createSessionRepository } from '../storage/database';
import { useProfileDatabase } from '../storage/profile-context';
import { formatActivityTime } from '../core/analysis/activity-time';
import type { RunningSession } from '../types/session';

export function sessionDeletionLabel(session: RunningSession) {
  const date = session.date.split('-').reverse().join('/');
  const time = session.startTime ? ` à ${formatActivityTime(session.startTime)}` : '';
  const distance = session.distanceMeters === undefined ? '' : ` — ${(session.distanceMeters / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} km`;
  return `${date}${time} — ${session.title}${distance}`;
}

export function SessionDeletion({ sessions }: { sessions: RunningSession[] }) {
  const database = useProfileDatabase();
  const repository = useMemo(() => createSessionRepository(database), [database]);
  const busy = useOperationBusy();
  const sorted = useMemo(() => [...sessions].sort((a, b) => (b.startTime ?? b.date).localeCompare(a.startTime ?? a.date)), [sessions]);
  const [selected, setSelected] = useState('');
  const [confirming, setConfirming] = useState<RunningSession>();
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const cancel = useRef<HTMLButtonElement>(null);
  const target = sorted.find(session => session.id === selected);

  useEffect(() => {
    if (!confirming) return;
    cancel.current?.focus();
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !working) setConfirming(undefined); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [confirming, working]);

  async function remove(session: RunningSession) {
    const release = acquireOperation(); if (!release) return;
    setWorking(true); setError(''); setMessage('');
    try {
      const removed = await repository.remove!(session.id);
      setMessage(removed ? `La sortie « ${sessionDeletionLabel(session)} » a été supprimée.` : 'Cette sortie avait déjà été supprimée.');
      setSelected('');
    } catch {
      setError('La sortie n’a pas pu être supprimée. Réessayez.');
    } finally { setWorking(false); setConfirming(undefined); release(); }
  }

  return <section className="panel settings-panel session-deletion" aria-labelledby="session-deletion-title">
    <h2 id="session-deletion-title">Supprimer une sortie</h2>
    {!sorted.length ? <p>Aucune sortie enregistrée.</p> : <>
    <p>Supprimez une sortie enregistrée par erreur ou en double. Sa fiche, son tracé, ses courbes et son association à une paire de chaussures sont supprimés.</p>
    <label htmlFor="session-deletion-select">Sortie à supprimer</label>
    <select id="session-deletion-select" value={selected} disabled={busy || working} onChange={event => { setSelected(event.currentTarget.value); setMessage(''); setError(''); }}>
      <option value="">Choisissez une sortie</option>
      {sorted.map(session => <option key={session.id} value={session.id}>{sessionDeletionLabel(session)}</option>)}
    </select>
    <button type="button" className="button" disabled={!target || busy || working} onClick={() => setConfirming(target)}>Supprimer cette sortie…</button>
    </>}
    {message && <p role="status">{message}</p>}
    {error && <p role="alert">{error}</p>}
    {confirming && <div className="profile-deletion-backdrop">
      <section role="dialog" aria-modal="true" aria-labelledby="delete-session-title" aria-describedby="delete-session-description" className="panel profile-deletion-dialog confirm-dialog">
        <h2 id="delete-session-title">Supprimer cette sortie ?</h2>
        <p><strong>{sessionDeletionLabel(confirming)}</strong></p>
        <p id="delete-session-description">Cette action est irréversible sur ce poste. Si la synchronisation entre postes est activée, la suppression sera aussi transmise à vos autres postes.</p>
        <div className="dialog-actions">
          <button ref={cancel} type="button" className="button" disabled={working} onClick={() => setConfirming(undefined)}>Annuler</button>
          <button type="button" className="button" disabled={working} onClick={() => void remove(confirming)}>Supprimer définitivement</button>
        </div>
        {working && <p role="status">Suppression en cours…</p>}
      </section>
    </div>}
  </section>;
}
