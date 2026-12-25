import { useSyncExternalStore } from 'react';
import { exchangeFileName } from '../core/sync/exchange';
import { storageChanges } from '../storage/changes';
import { DATABASE_NAME } from '../storage/database-connection';
import { subscribeProfileRegistry } from '../storage/profile-registry';
import { readPending, readSyncDevice, SYNC_DATABASE_NAME } from '../storage/sync-database';
import { createSyncExport } from '../storage/sync-export';
import { commitSyncImport, prepareSyncImport, type SyncImportPreview } from '../storage/sync-import';
import { createLocalSyncClient, type RelayClient } from '../storage/sync-relay';
import { acquireOperation } from './operation-guard';

/**
 * Synchronisation automatique par le relais local : à l'ouverture, les fichiers des autres postes
 * sont lus et appliqués sans question ; après une modification, le fichier de ce poste est
 * réexporté une seconde plus tard, ou aussitôt si la page est quittée. La personne n'intervient que pour un premier
 * raccordement ou un conflit : l'aperçu habituel lui est alors présenté.
 * Sans relais (ou sans autorisation de Firefox), rien ne change : export et import manuels.
 */
export type SyncReason = 'opening' | 'manual' | 'change';
export interface AutoSyncState {
  /** `unknown` tant que la synchronisation n'est pas activée ou pas encore essayée. */
  relay: 'unknown' | 'present' | 'absent';
  running: boolean;
  /** Le relais a déjà répondu sur cet appareil : son absence devient alors anormale (Firefox qui bloque, service arrêté). */
  relayKnown: boolean;
  /** Synchronisation d'ouverture en cours : l'écran de lancement reste affiché. */
  opening: boolean;
  /** Fichier d'un autre poste qui attend une décision (premier raccordement ou conflit). */
  pendingPreview?: SyncImportPreview;
  lastSyncAt?: string;
  message?: string;
  error?: string;
}
export interface SyncResult { imported: number; added: number; modified: number; deleted: number; exported: boolean; skipped: string[] }

// Court : une modification suivie d'une extinction ou d'un retour au menu doit partir à temps.
const CHANGE_DELAY_MS = 1000;
const EXIT_WAIT_MS = 4500;
const BUSY_RETRY_MS = 3000;
const PROFILE_PREFIX = 'runklmrun-user-';
/** Réglage de l'appareil (comme le thème), jamais sauvegardé ni synchronisé. */
export const RELAY_KNOWN_KEY = 'runklmrun.relais-connu';
function readRelayKnown() { try { return globalThis.localStorage?.getItem(RELAY_KNOWN_KEY) === 'oui'; } catch { return false; } }
function rememberRelay() { try { globalThis.localStorage?.setItem(RELAY_KNOWN_KEY, 'oui'); } catch { /* Pour cette visite seulement. */ } }

const plural = (count: number, word: string) => `${count} ${word}${count > 1 ? 's' : ''}`;
export function syncResultText(result: SyncResult) {
  const parts: string[] = [];
  if (result.imported) parts.push(`${plural(result.added, 'ajout')}, ${plural(result.modified, 'modification')}, ${plural(result.deleted, 'suppression')} reçus`);
  if (result.exported) parts.push('fichier de ce poste mis à jour');
  return parts.length ? `Synchronisation effectuée : ${parts.join(' ; ')}.` : 'Synchronisation effectuée : tout était déjà à jour.';
}

export function createAutoSync({ relay = createLocalSyncClient(), name = SYNC_DATABASE_NAME, appVersion = __APP_VERSION__, now = () => new Date() }:
  { relay?: RelayClient; name?: string; appVersion?: string; now?: () => Date } = {}) {
  let state: AutoSyncState = { relay: 'unknown', relayKnown: readRelayKnown(), running: false, opening: false };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<AutoSyncState>) => { state = { ...state, ...patch }; listeners.forEach(listener => listener()); };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let started = false;

  async function run(reason: SyncReason): Promise<SyncResult | undefined> {
    const device = await readSyncDevice(name).catch(() => undefined);
    if (!device) { set({ relay: 'unknown' }); return undefined; }
    // Écran de lancement maintenu seulement si la synchronisation est activée sur ce poste.
    if (reason === 'opening') set({ opening: true });
    if (!await relay.ping()) { set({ relay: 'absent' }); return undefined; }
    if (!state.relayKnown) rememberRelay();
    set({ relay: 'present', relayKnown: true });
    const files = await relay.list();
    const own = exchangeFileName(device.deviceName);
    const others = files.filter(file => file.name !== own);
    const result: SyncResult = { imported: 0, added: 0, modified: 0, deleted: 0, exported: false, skipped: [] };
    let waiting = state.pendingPreview;

    if (reason !== 'change' && !waiting) for (const file of others) {
      let preview: SyncImportPreview;
      try { preview = await prepareSyncImport(await relay.read(file.name), { name, now }); }
      catch (error) {
        // Fichier de ce poste sous un ancien nom, fichier incomplet en cours de transfert… : on passe au suivant.
        result.skipped.push(`« ${file.name} » : ${error instanceof Error ? error.message : 'fichier illisible'}`);
        continue;
      }
      const current = await readSyncDevice(name);
      if (current?.imports.some(entry => entry.fileDigest === preview.fileDigest)) continue;
      if (preview.firstJoin || preview.conflicts.length) { waiting = preview; break; }
      const report = await commitSyncImport(preview, {}, { name, now });
      result.imported++; result.added += report.added; result.modified += report.modified; result.deleted += report.deleted;
    }
    if (waiting) { set({ pendingPreview: waiting }); return result; }

    const latest = await readSyncDevice(name);
    if (!latest) return result;
    const neverSynchronized = !latest.lastExportAt && latest.imports.length === 0;
    // Un poste jamais raccordé n'exporte pas seul : cela empêcherait son premier raccordement.
    const shouldExport = neverSynchronized ? reason === 'manual' && others.length === 0
      : (await readPending(name)).length > 0 || !files.some(file => file.name === own);
    if (shouldExport) {
      const { file, fileName } = await createSyncExport({ appVersion, now, name });
      await relay.write(fileName, file);
      result.exported = true;
    }
    return result;
  }

  async function synchronize(reason: SyncReason): Promise<SyncResult | undefined> {
    if (state.running) { if (reason === 'change') schedule(CHANGE_DELAY_MS); return undefined; }
    const release = acquireOperation();
    if (!release) { if (reason !== 'manual') schedule(BUSY_RETRY_MS, reason); return undefined; }
    set({ running: true, ...(reason === 'change' ? {} : { error: undefined, message: undefined }) });
    try {
      const result = await run(reason);
      if (result) set({ lastSyncAt: now().toISOString(), error: undefined,
        ...(reason === 'change' && !result.imported ? {} : { message: syncResultText(result) + (result.skipped.length ? ` Fichier ignoré : ${result.skipped.join(' ; ')}` : '') }) });
      return result;
    } catch (error) {
      set({ error: error instanceof Error && error.message ? error.message : 'La synchronisation automatique a échoué. Vos données ne sont pas modifiées.' });
      return undefined;
    } finally {
      set({ running: false, opening: false });
      release();
    }
  }

  let scheduled: SyncReason = 'change';
  function schedule(delay: number, reason: SyncReason = 'change') {
    if (timer !== undefined) clearTimeout(timer);
    // Une ouverture reportée (opération en cours) reste une ouverture : les fichiers reçus seront lus.
    if (reason === 'opening' || scheduled !== 'opening') scheduled = reason;
    timer = setTimeout(() => { timer = undefined; const next = scheduled; scheduled = 'change'; void synchronize(next); }, delay);
  }
  function flush() { if (timer !== undefined) { clearTimeout(timer); timer = undefined; const next = scheduled; scheduled = 'change'; void synchronize(next); } }
  /** Envoi prévu lancé tout de suite, puis attente de la fin de la synchronisation (au plus `limit`). */
  function settle(limit = EXIT_WAIT_MS): Promise<void> {
    flush();
    if (!state.running) return Promise.resolve();
    return new Promise(resolve => {
      const done = () => { clearTimeout(guard); stop(); resolve(); };
      const guard = setTimeout(done, limit);
      const listener = () => { if (!state.running && timer === undefined) done(); };
      listeners.add(listener);
      const stop = () => { listeners.delete(listener); };
    });
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    synchronize,
    settle,
    /** Décision prise (ou abandonnée) sur l'aperçu en attente ; relance la synchronisation pour les autres fichiers. */
    settlePending(applied: boolean) {
      set({ pendingPreview: undefined });
      if (applied) void synchronize('manual');
    },
    /** À l'ouverture de l'appli, une seule fois par page : synchronisation puis suivi des modifications. */
    start() {
      if (started) return () => undefined;
      started = true;
      void synchronize('opening');
      const onChange = () => { if (state.relay === 'present') schedule(CHANGE_DELAY_MS); };
      const stopStorage = storageChanges.subscribe(change => {
        if (change.database !== DATABASE_NAME && change.database.startsWith(PROFILE_PREFIX)) onChange();
      });
      const stopRegistry = subscribeProfileRegistry(onChange);
      // Onglet masqué ou fermé : l'export prévu part tout de suite (au mieux).
      const onHide = () => { if (document.visibilityState === 'hidden') flush(); };
      document.addEventListener('visibilitychange', onHide);
      // Page quittée ou Firefox fermé, sans passage en arrière-plan.
      window.addEventListener('pagehide', flush);
      // Appelé par le menu de la tablette avant de remplacer la page (voir runklmrun_passerelle.py).
      const host = window as Window & { runklmrunAvantSortie?: () => Promise<void> };
      host.runklmrunAvantSortie = () => settle();
      return () => {
        started = false; stopStorage(); stopRegistry();
        document.removeEventListener('visibilitychange', onHide); window.removeEventListener('pagehide', flush);
        delete host.runklmrunAvantSortie;
        if (timer !== undefined) clearTimeout(timer);
      };
    },
  };
}

export const autoSync = createAutoSync();
export function useAutoSync(): AutoSyncState {
  return useSyncExternalStore(autoSync.subscribe, autoSync.getState, autoSync.getState);
}
