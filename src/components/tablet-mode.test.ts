import { describe, expect, it } from 'vitest';
import { createTabletMode, TABLET_STORAGE_KEY } from './tablet-mode';

function memory() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); }, values };
}

describe('mode tablette', () => {
  it('est désactivé par défaut, puis conservé sur cet appareil', () => {
    const storage = memory(), root = { dataset: {} as DOMStringMap };
    const mode = createTabletMode(() => root, () => storage);
    mode.initialize();
    expect(mode.getSnapshot()).toBe(false);
    expect(root.dataset.tablet).toBeUndefined();
    mode.set(true);
    expect(root.dataset.tablet).toBe('on');
    expect(storage.values.get(TABLET_STORAGE_KEY)).toBe('on');
    const reopened = createTabletMode(() => ({ dataset: {} as DOMStringMap }), () => storage);
    reopened.initialize();
    expect(reopened.getSnapshot()).toBe(true);
    mode.set(false);
    expect(root.dataset.tablet).toBeUndefined();
    expect(storage.values.has(TABLET_STORAGE_KEY)).toBe(false);
  });

  it('fonctionne sans stockage disponible, pour la visite seulement', () => {
    const root = { dataset: {} as DOMStringMap };
    const mode = createTabletMode(() => root, () => { throw new Error('indisponible'); });
    mode.initialize();
    mode.set(true);
    expect(mode.getSnapshot()).toBe(true);
    expect(root.dataset.tablet).toBe('on');
  });
});
