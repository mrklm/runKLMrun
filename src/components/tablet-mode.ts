import { useSyncExternalStore } from 'react';

/**
 * Mode tablette : réglage propre à cet appareil (comme le thème), conservé dans le stockage
 * du navigateur et jamais sauvegardé ni synchronisé. Il agrandit les zones tactiles et
 * permet d'ouvrir une section d'un simple toucher n'importe où sur son cadre.
 */
export const TABLET_STORAGE_KEY = 'runklmrun.tablette';
type StoragePort = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type RootPort = { dataset: DOMStringMap };

export function createTabletMode(root: () => RootPort, storage: () => StoragePort) {
  let enabled = false;
  const listeners = new Set<() => void>();
  const apply = () => { if (enabled) root().dataset.tablet = 'on'; else delete root().dataset.tablet; };
  return {
    initialize() {
      try { enabled = storage().getItem(TABLET_STORAGE_KEY) === 'on'; } catch { enabled = false; }
      apply(); listeners.forEach(listener => listener());
    },
    set(value: boolean) {
      enabled = value; apply();
      try { if (value) storage().setItem(TABLET_STORAGE_KEY, 'on'); else storage().removeItem(TABLET_STORAGE_KEY); } catch { /* Réglage pour cette visite seulement. */ }
      listeners.forEach(listener => listener());
    },
    getSnapshot: () => enabled,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

export const tabletMode = createTabletMode(() => document.documentElement, () => window.localStorage);
export function useTabletMode() { return useSyncExternalStore(tabletMode.subscribe, tabletMode.getSnapshot, () => false); }

/** En mode tablette, un toucher sur le cadre d'une section fermée l'ouvre (pas seulement sur son titre). */
export function startTabletTouch(target: Pick<Document, 'addEventListener' | 'removeEventListener'> = document) {
  const open = (event: Event) => {
    if (!tabletMode.getSnapshot()) return;
    const element = event.target;
    if (element instanceof HTMLDetailsElement && !element.open) element.open = true;
  };
  target.addEventListener('click', open);
  return () => target.removeEventListener('click', open);
}
