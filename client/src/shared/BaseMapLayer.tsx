import { useEffect, useRef, useState } from 'react';
import { TileLayer, useMap } from 'react-leaflet';
import GoogleMutant from 'leaflet.gridlayer.googlemutant';
import { hasGoogleMapsKey, loadGoogleMaps, googleAuthFailed, onGoogleAuthFailure } from './googleMaps';

export type BaseMapType = 'roadmap' | 'satellite' | 'hybrid';

interface Props {
  /** Google map style. Ignored on the OpenStreetMap fallback (roadmap only). Default 'roadmap'. */
  mapType?: BaseMapType;
  /** Called once, when the first base tiles have loaded (or after a safety timeout). */
  onReady?: () => void;
  /** Tells the caller whether Google is the active base map (view modes are Google-only). */
  onProviderChange?: (provider: 'google' | 'osm') => void;
}

/** If tiles never report "load" (offline, blocked), stop waiting after this long. */
const READY_FALLBACK_MS = 5000;

/**
 * The base map under every Leaflet map in the app.
 *
 * With VITE_GOOGLE_MAPS_API_KEY set, this draws Google Maps (official Maps
 * JavaScript API, via GoogleMutant) inside the existing Leaflet map, so all
 * polygons, circles, markers, popups and click handling stay exactly as they
 * were. Without a key — or if Google fails to load — it shows the previous
 * OpenStreetMap tiles so the screen still works.
 */
export function BaseMapLayer({ mapType = 'roadmap', onReady, onProviderChange }: Props = {}) {
  const map = useMap();
  const [googleFailed, setGoogleFailed] = useState(googleAuthFailed());
  const useGoogle = hasGoogleMapsKey() && !googleFailed;

  // onReady fires once per mounted layer, from whichever provider loads first.
  const readyFired = useRef(false);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const fireReady = () => {
    if (readyFired.current) return;
    readyFired.current = true;
    onReadyRef.current?.();
  };
  useEffect(() => {
    const t = setTimeout(fireReady, READY_FALLBACK_MS);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => { onProviderChange?.(useGoogle ? 'google' : 'osm'); }, [useGoogle, onProviderChange]);

  // A rejected key leaves Google's map blank — fall back to the old tiles instead.
  useEffect(() => onGoogleAuthFailure(() => setGoogleFailed(true)), []);

  useEffect(() => {
    if (!useGoogle) return;
    let cancelled = false;
    let layer: InstanceType<typeof GoogleMutant> | null = null;
    loadGoogleMaps()
      .then(() => {
        if (cancelled) return;
        layer = new GoogleMutant({ type: mapType, maxZoom: 21 });
        layer.on('load', fireReady);
        layer.addTo(map);
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled) setGoogleFailed(true);
      });
    return () => {
      cancelled = true;
      if (layer) { layer.off('load', fireReady); map.removeLayer(layer); }
    };
  }, [map, useGoogle, mapType]);

  if (useGoogle) return null;
  return (
    <TileLayer
      attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
      url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
      eventHandlers={{ load: fireReady }}
    />
  );
}
