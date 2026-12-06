import { useEffect, useMemo, useState } from 'react';
import { divIcon } from 'leaflet';
import { MapContainer, Marker, Polyline, TileLayer, Tooltip, ZoomControl, useMap } from 'react-leaflet';
import type { RoutePosition, SessionRoute } from '../core/analysis/session-route';
import { sessionMapTiles } from './session-map-tiles';
import 'leaflet/dist/leaflet.css';

const startIcon = divIcon({ className: 'session-map-marker session-map-start', html: '<span aria-hidden="true">D</span>', iconSize: [30, 30], iconAnchor: [15, 30] });
const endIcon = divIcon({ className: 'session-map-marker session-map-end', html: '<span aria-hidden="true">A</span>', iconSize: [30, 30], iconAnchor: [15, 0] });
// Web Mercator ne représente pas les pôles. Limitation d'affichage uniquement.
const MAX_LATITUDE = 85.05112878;
const projected = ([latitude, longitude]: RoutePosition): RoutePosition => [Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, latitude)), longitude];

function RouteViewport({ bounds }: { bounds: [RoutePosition, RoutePosition] }) {
  const map = useMap();
  useEffect(() => {
    // Tant que la personne n'a ni zoomé ni déplacé la carte, chaque changement de taille
    // recadre sur le parcours (un cadrage fait trop tôt, sur une carte encore minuscule, est
    // ainsi rattrapé). Ensuite, le centre et le zoom choisis sont conservés (plein écran, rotation).
    let adjusted = false, internal = false;
    const programmatic = (action: () => void) => { internal = true; try { action(); } finally { internal = false; } };
    const onUserMove = () => { if (!internal) adjusted = true; };
    map.on('zoomstart movestart dragstart', onUserMove);
    const update = () => {
      const size = map.getContainer().getBoundingClientRect();
      if (size.width < 50 || size.height < 50) return;
      programmatic(() => {
        if (adjusted) { map.invalidateSize({ animate: false }); return; }
        map.invalidateSize({ pan: false });
        map.fitBounds(bounds, { padding: [40, 40], maxZoom: 16, animate: false });
      });
    };
    update();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    });
    observer.observe(map.getContainer());
    // Filet de sécurité : la mise en page peut se stabiliser sans redimensionner la carte elle-même.
    const late = window.setTimeout(update, 500);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); window.clearTimeout(late); map.off('zoomstart movestart dragstart', onUserMove); };
  }, [map, bounds]);
  return null;
}

/** Molette active seulement en plein écran, pour ne pas gêner le défilement de la page. */
function WheelZoom({ enabled }: { enabled: boolean }) {
  const map = useMap();
  useEffect(() => { if (enabled) map.scrollWheelZoom.enable(); else map.scrollWheelZoom.disable(); }, [map, enabled]);
  return null;
}

export default function SessionMap({ route }: { route: SessionRoute }) {
  const [tileError, setTileError] = useState(false);
  const display = useMemo(() => ({
    segments: route.segments.filter(segment => segment.length > 1).map(segment => segment.map(projected)),
    start: route.start && projected(route.start), end: route.end && projected(route.end),
    bounds: route.bounds && route.bounds.map(projected) as [RoutePosition, RoutePosition] | null,
  }), [route]);
  const tileEvents = useMemo(() => ({ tileerror: () => setTileError(true) }), []);
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    if (!fullscreen) return;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setFullscreen(false); };
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', close);
    return () => { document.body.style.overflow = overflow; document.removeEventListener('keydown', close); };
  }, [fullscreen]);
  if (!display.bounds || !display.start || !display.end) return null;
  return <>
    {tileError && <p role="status">Fond cartographique indisponible ou incomplet. Le tracé GPS reste affiché ; vérifiez votre connexion.</p>}
    {route.bounds && (route.bounds[0][0] < -MAX_LATITUDE || route.bounds[1][0] > MAX_LATITUDE)
      && <p>Les positions proches des pôles sont affichées à la limite du fond cartographique.</p>}
    {route.isolatedPointCount > 0 && <p>{route.isolatedPointCount === 1 ? '1 point GPS isolé, situé' : `${route.isolatedPointCount} points GPS isolés, situés`} à plus de 500 km du reste du parcours, {route.isolatedPointCount === 1 ? 'n’est pas affiché' : 'ne sont pas affichés'} ; les mesures enregistrées ne sont pas modifiées.</p>}
    <div data-testid="session-map" className={`session-map-frame${fullscreen ? ' session-map-frame-fullscreen' : ''}`} role="region" aria-label="Carte du parcours GPS">
      <button type="button" className="session-map-fullscreen-toggle" aria-pressed={fullscreen} onClick={() => setFullscreen(value => !value)}
        title={fullscreen ? 'Quitter le plein écran (Échap)' : 'Afficher la carte en plein écran'}>
        {fullscreen ? 'Quitter le plein écran' : 'Plein écran'}
      </button>
      <MapContainer className="session-map" zoomControl={false} scrollWheelZoom={false}>
        <RouteViewport bounds={display.bounds} />
        <WheelZoom enabled={fullscreen} />
        <ZoomControl zoomInTitle="Zoom avant" zoomOutTitle="Zoom arrière" />
        <TileLayer {...sessionMapTiles} eventHandlers={tileEvents} keepBuffer={0} />
        {display.segments.map((positions, index) => <Polyline key={index} positions={positions} smoothFactor={1}
          className="session-map-route" pathOptions={{ color: '#1166cc', weight: 4, opacity: 1 }} />)}
        <Marker position={display.start} icon={startIcon} title="Départ du parcours GPS" alt="Départ du parcours GPS">
          <Tooltip>Départ : premier point GPS disponible</Tooltip>
        </Marker>
        <Marker position={display.end} icon={endIcon} title="Arrivée du parcours GPS" alt="Arrivée du parcours GPS">
          <Tooltip>Arrivée : dernier point GPS disponible</Tooltip>
        </Marker>
      </MapContainer>
    </div>
  </>;
}
