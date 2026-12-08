/**
 * Google Maps building blocks for the attendance screens (office preview,
 * polygon boundary editor, live map).
 *
 * The key comes from VITE_GOOGLE_MAPS_API_KEY (client/.env.local, never
 * committed). With no key set, `hasGoogleMaps` is false and each screen
 * keeps its OpenStreetMap / Leaflet map, so a deployment without a Google
 * account still works.
 *
 * Shapes are small imperative wrappers around google.maps.Circle / Polygon /
 * Polyline / Marker: the React library ships the map itself but not shapes.
 * Each wrapper creates its object once, updates it when props change and
 * removes it on unmount.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { APIProvider, Map, useMap, ControlPosition } from '@vis.gl/react-google-maps';

export const GOOGLE_MAPS_KEY: string = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined)?.trim() ?? '';
export const hasGoogleMaps = GOOGLE_MAPS_KEY.length > 0;

export { useMap as useGoogleMap };

export interface LatLngLike { lat: number; lng: number }

export const BRAND = '#4f46e5';

/** One Google map. `interactive={false}` gives a fixed preview (no drag, zoom or UI). */
export function GMap({
  center, zoom = 16, interactive = true, showControls = true, onMapClick, className = 'h-full w-full', children,
}: {
  center: LatLngLike;
  zoom?: number;
  interactive?: boolean;
  /** Google's own zoom / map-type / street-view / fullscreen buttons. */
  showControls?: boolean;
  onMapClick?: (p: LatLngLike) => void;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <APIProvider apiKey={GOOGLE_MAPS_KEY} language="en" region="IN">
      <Map
        className={className}
        defaultCenter={center}
        defaultZoom={zoom}
        gestureHandling={interactive ? 'greedy' : 'none'}
        disableDefaultUI={!interactive || !showControls}
        zoomControl={interactive && showControls}
        mapTypeControl={interactive && showControls}
        // Top-left is kept free for the screens' own toolbars.
        mapTypeControlOptions={{ position: ControlPosition.LEFT_BOTTOM }}
        streetViewControl={false}
        fullscreenControl={interactive && showControls}
        keyboardShortcuts={interactive}
        clickableIcons={false}
        onClick={onMapClick ? (e) => { const p = e.detail.latLng; if (p) onMapClick({ lat: p.lat, lng: p.lng }); } : undefined}
      >
        {children}
      </Map>
    </APIProvider>
  );
}

type ShapeStyle = {
  color?: string;
  weight?: number;
  opacity?: number;
  fillColor?: string;
  fillOpacity?: number;
};

const shapeOptions = (s: ShapeStyle) => ({
  strokeColor: s.color ?? BRAND,
  strokeWeight: s.weight ?? 2,
  strokeOpacity: s.opacity ?? 1,
  fillColor: s.fillColor ?? s.color ?? BRAND,
  fillOpacity: s.fillOpacity ?? 0.15,
});

/** Creates a google.maps object once per map, keeps it on the map, removes it on unmount. */
function useOverlay<T extends { setMap(m: google.maps.Map | null): void }>(make: () => T) {
  const map = useMap();
  const ref = useRef<T | null>(null);
  useEffect(() => {
    if (!map) return;
    const o = make();
    o.setMap(map);
    ref.current = o;
    return () => { o.setMap(null); ref.current = null; };
  }, [map]); // eslint-disable-line react-hooks/exhaustive-deps
  return ref;
}

/** Click handlers on shapes; map clicks still fire through non-clickable shapes. */
function useClick(obj: { current: google.maps.MVCObject | null }, onClick?: () => void) {
  useEffect(() => {
    const o = obj.current;
    if (!o || !onClick) return;
    const l = o.addListener('click', onClick);
    return () => l.remove();
  });
}

export function GCircle({ center, radius, onClick, ...style }: ShapeStyle & { center: LatLngLike; radius: number; onClick?: () => void }) {
  const ref = useOverlay(() => new google.maps.Circle());
  useEffect(() => {
    ref.current?.setOptions({ ...shapeOptions(style), center, radius, clickable: !!onClick });
  });
  useClick(ref, onClick);
  return null;
}

export function GPolygon({ path, onClick, ...style }: ShapeStyle & { path: LatLngLike[]; onClick?: () => void }) {
  const ref = useOverlay(() => new google.maps.Polygon());
  useEffect(() => {
    ref.current?.setOptions({ ...shapeOptions(style), paths: path, clickable: !!onClick });
  });
  useClick(ref, onClick);
  return null;
}

/** A line; `dashed` draws it as short dashes (the "still drawing" / trail look). */
export function GPolyline({ path, dashed = false, ...style }: ShapeStyle & { path: LatLngLike[]; dashed?: boolean }) {
  const ref = useOverlay(() => new google.maps.Polyline());
  useEffect(() => {
    const o = shapeOptions(style);
    ref.current?.setOptions(dashed
      ? {
          path, clickable: false, strokeOpacity: 0,
          icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: o.strokeOpacity, strokeColor: o.strokeColor, strokeWeight: o.strokeWeight, scale: 3 }, offset: '0', repeat: '12px' }],
        }
      : { path, clickable: false, strokeColor: o.strokeColor, strokeWeight: o.strokeWeight, strokeOpacity: o.strokeOpacity, icons: [] });
  });
  return null;
}

/** A round dot (person, boundary corner, ping). `title` is the hover text. */
export function GDot({
  position, color = BRAND, size = 8, border = '#ffffff', borderWidth = 2, title, zIndex, onClick,
}: {
  position: LatLngLike; color?: string; size?: number; border?: string; borderWidth?: number;
  title?: string; zIndex?: number; onClick?: () => void;
}) {
  const ref = useOverlay(() => new google.maps.Marker());
  useEffect(() => {
    ref.current?.setOptions({
      position,
      title,
      zIndex,
      clickable: !!onClick || !!title,
      icon: {
        path: google.maps.SymbolPath.CIRCLE,
        scale: size,
        fillColor: color,
        fillOpacity: 1,
        strokeColor: border,
        strokeWeight: borderWidth,
      },
    });
  });
  useClick(ref, onClick);
  return null;
}

/** Approximate bounds of a circle, so the whole radius is in view. */
export function circleBounds(center: LatLngLike, radiusMeters: number): LatLngLike[] {
  const dLat = radiusMeters / 111_320;
  const dLng = dLat / Math.max(0.2, Math.cos((center.lat * Math.PI) / 180));
  return [
    { lat: center.lat - dLat, lng: center.lng - dLng },
    { lat: center.lat + dLat, lng: center.lng + dLng },
  ];
}

/** Fits the map to the points whenever the set of points changes. */
export function GFitBounds({ points, padding = 30, maxZoom = 17, singleZoom = 16 }: {
  points: LatLngLike[]; padding?: number; maxZoom?: number; singleZoom?: number;
}) {
  const map = useMap();
  const key = points.map(p => `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`).join('|');
  useEffect(() => {
    if (!map || points.length === 0) return;
    if (points.length === 1) { map.setCenter(points[0]); map.setZoom(singleZoom); return; }
    const b = new google.maps.LatLngBounds();
    points.forEach(p => b.extend(p));
    map.fitBounds(b, padding);
    // fitBounds can zoom right in on a tiny shape; cap it once it settles.
    const l = google.maps.event.addListenerOnce(map, 'idle', () => {
      if ((map.getZoom() ?? 0) > maxZoom) map.setZoom(maxZoom);
    });
    return () => l.remove();
  }, [map, key]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

/** Moves the map to a place (search result, "use my location"). */
export function GFocus({ focus }: { focus: (LatLngLike & { zoom?: number }) | null }) {
  const map = useMap();
  useEffect(() => {
    if (!map || !focus) return;
    map.setCenter({ lat: focus.lat, lng: focus.lng });
    map.setZoom(focus.zoom ?? 16);
  }, [map, focus]);
  return null;
}
