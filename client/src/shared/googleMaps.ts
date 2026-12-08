// ─── Google Maps (map tiles + address search) ───────────────────────────────
//
// The key comes ONLY from the environment: VITE_GOOGLE_MAPS_API_KEY in
// client/.env (git-ignored). It is never written in source code.
//
// While no real key is configured (missing, or still the placeholder), the
// maps fall back to the previous OpenStreetMap tiles and server-side address
// search, so no screen breaks before the key is pasted.

const RAW_KEY = ((import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) || '').trim();

export const GOOGLE_MAPS_API_KEY = RAW_KEY && !/PASTE_YOUR/i.test(RAW_KEY) ? RAW_KEY : '';

export const hasGoogleMapsKey = () => GOOGLE_MAPS_API_KEY.length > 0;

/* eslint-disable @typescript-eslint/no-explicit-any */
type GoogleNS = any;

let loading: Promise<GoogleNS> | null = null;

/** Set when Google rejects the key (invalid, wrong referrer, billing off). */
let authFailed = false;
const authFailureListeners = new Set<() => void>();

export const googleAuthFailed = () => authFailed;

/** Subscribe to "Google rejected the key"; returns an unsubscribe function. */
export function onGoogleAuthFailure(fn: () => void): () => void {
  authFailureListeners.add(fn);
  return () => { authFailureListeners.delete(fn); };
}

const KEY_REJECTED_MESSAGE =
  'Google Maps rejected the API key. Check VITE_GOOGLE_MAPS_API_KEY, its allowed websites, and that billing is enabled.';

/** Loads the Google Maps JavaScript API once, with the maps and geocoding libraries. */
export function loadGoogleMaps(): Promise<GoogleNS> {
  if (!hasGoogleMapsKey()) return Promise.reject(new Error('Google Maps API key is not configured.'));
  const w = window as any;
  if (w.google?.maps?.Map && w.google?.maps?.Geocoder) return Promise.resolve(w.google);
  if (loading) return loading;

  loading = new Promise<GoogleNS>((resolve, reject) => {
    const callbackName = '__zkGoogleMapsReady';
    w[callbackName] = async () => {
      try {
        await w.google.maps.importLibrary('maps');
        await w.google.maps.importLibrary('geocoding');
        resolve(w.google);
      } catch (err) {
        reject(err);
      }
    };
    // Google calls this when the key is invalid / not authorised for this site.
    w.gm_authFailure = () => {
      authFailed = true;
      console.error(KEY_REJECTED_MESSAGE);
      authFailureListeners.forEach(fn => fn());
    };
    const script = document.createElement('script');
    script.src =
      'https://maps.googleapis.com/maps/api/js' +
      `?key=${encodeURIComponent(GOOGLE_MAPS_API_KEY)}&v=weekly&loading=async&callback=${callbackName}`;
    script.async = true;
    script.defer = true;
    script.onerror = () => {
      loading = null;
      script.remove();
      reject(new Error('Google Maps could not be loaded.'));
    };
    document.head.appendChild(script);
  });
  return loading;
}

export interface GeocodeResult {
  name: string;
  displayName: string;
  lat: number;
  lng: number;
  bounds: { south: number; north: number; west: number; east: number } | null;
}

/**
 * Address search with Google's Geocoder — same result shape the map editor
 * used with the old Nominatim search. "No results" returns an empty list;
 * any other failure (key denied, quota, network) throws with a readable message.
 */
export async function googleGeocode(query: string, limit = 5): Promise<GeocodeResult[]> {
  const q = query.trim();
  if (q.length < 3) return [];
  const google = await loadGoogleMaps();
  if (authFailed) throw new Error(KEY_REJECTED_MESSAGE);
  const geocoder = new google.maps.Geocoder();
  let response: any;
  try {
    response = await geocoder.geocode({ address: q });
  } catch (err: any) {
    if (err?.code === 'ZERO_RESULTS' || /ZERO_RESULTS/.test(String(err?.message))) return [];
    if (/REQUEST_DENIED/.test(String(err?.code ?? err?.message))) {
      throw new Error('Google rejected the address search. Enable the Geocoding API for this API key.');
    }
    throw new Error('Address search is unavailable right now. You can still click the map to draw the boundary.');
  }
  // After a key rejection Google resolves with nothing instead of throwing.
  if (!response) {
    throw new Error(authFailed ? KEY_REJECTED_MESSAGE : 'Address search is unavailable right now. You can still click the map to draw the boundary.');
  }
  return (response?.results ?? []).slice(0, limit).map((r: any): GeocodeResult => {
    const vp = r.geometry?.viewport;
    return {
      name: r.address_components?.[0]?.long_name || String(r.formatted_address || q).split(',')[0],
      displayName: r.formatted_address || q,
      lat: r.geometry.location.lat(),
      lng: r.geometry.location.lng(),
      bounds: vp
        ? {
            south: vp.getSouthWest().lat(),
            north: vp.getNorthEast().lat(),
            west: vp.getSouthWest().lng(),
            east: vp.getNorthEast().lng(),
          }
        : null,
    };
  }).filter((r: GeocodeResult) => Number.isFinite(r.lat) && Number.isFinite(r.lng));
}
