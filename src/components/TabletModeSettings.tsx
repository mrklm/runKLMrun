import { tabletMode, useTabletMode } from './tablet-mode';

export function TabletModeSettings() {
  const enabled = useTabletMode();
  return <section className="panel settings-panel tablet-mode-panel" aria-labelledby="tablet-mode-title">
    <h2 id="tablet-mode-title">Mode tablette</h2>
    <label className="tablet-mode-toggle">
      <input type="checkbox" checked={enabled} onChange={event => tabletMode.set(event.target.checked)} />
      Activer le mode tablette sur cet appareil
    </label>
    <p>Boutons, listes et titres de section plus grands ; une section s’ouvre d’un simple toucher sur son cadre. Ce réglage ne concerne que cet appareil.</p>
  </section>;
}
