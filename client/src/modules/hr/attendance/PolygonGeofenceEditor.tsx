import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MapContainer, Polygon, Polyline, Marker, Circle, useMap, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { BaseMapLayer, type BaseMapType } from '../../../shared/BaseMapLayer';
import { hasGoogleMapsKey, googleGeocode } from '../../../shared/googleMaps';
import {
  Search, LocateFixed, Undo2, Redo2, Eraser, Check, Plus, Minus, AlertTriangle, CornerUpLeft,
  Maximize2, Crosshair, Trash2, Pencil, RotateCw,
} from 'lucide-react';
import { Modal, Button, Alert, Input, Badge, InlineSpinner } from '../../../shared/components';
import { api } from '../../../api/client';
import {
  polygonAreaSquareMeters, polygonCentroid, polygonPerimeterMeters, isSelfIntersecting,
  formatArea, formatDistance, type LatLng,
} from '../../../shared/geo';

/**
 * The interactive polygon editor — draw a new office boundary or edit a saved one.
 *
 * Nothing here is trusted: the server validates the polygon again before it
 * stores it (server/src/utils/geoPolygon.ts). The checks below exist so the
 * admin gets clear feedback while drawing, not after pressing Save.
 *
 * Points are kept in drawing order. Every change (add, Back, move, remove,
 * clear, finish) is one step in the undo history, so Undo/Redo, Back and
 * Clear Shape all work on the same timeline.
 */

export interface EditorPolygon {
  type: 'Polygon';
  coordinates: number[][][];
}

interface Props {
  open: boolean;
  onClose: () => void;
  /** The boundary being edited, if any — GeoJSON, longitude first. */
  initialPolygon?: EditorPolygon | null;
  /** Where to open the map when there's no boundary to fit to. */
  initialCenter?: LatLng | null;
  officeName?: string;
  /** Called with the finished boundary. The caller stores it on the form. */
  onApply: (result: {
    polygon: EditorPolygon;
    points: LatLng[];
    areaSquareMeters: number;
    center: LatLng;
  }) => void;
}

interface SearchResult {
  name: string;
  displayName: string;
  lat: number;
  lng: number;
  bounds: { south: number; north: number; west: number; east: number } | null;
}

/** Reads a stored GeoJSON polygon back into the editor's point list. */
export function polygonToPoints(polygon: EditorPolygon | null | undefined): LatLng[] {
  if (!polygon?.coordinates?.length) return [];
  const ring = polygon.coordinates[0];
  if (!Array.isArray(ring) || ring.length < 3) return [];
  const points = ring
    .filter(p => Array.isArray(p) && p.length >= 2)
    .map(p => ({ lng: Number(p[0]), lat: Number(p[1]) }));
  // Drop the closing point GeoJSON repeats — the editor re-closes it.
  if (points.length > 1) {
    const first = points[0];
    const last = points[points.length - 1];
    if (first.lat === last.lat && first.lng === last.lng) points.pop();
  }
  return points;
}

// ─── Model ──────────────────────────────────────────────────────────────────

/** A boundary corner. `isNew` = added in this editing session (Back may remove it). */
interface Vertex extends LatLng { isNew: boolean }
interface Snapshot { points: Vertex[]; finished: boolean }

const MAX_POINTS = 200;            // same limit as the server
const MIN_GAP_METERS = 1;          // closer than this counts as a duplicate corner
const SMALL_AREA_M2 = 100;         // below typical phone GPS accuracy
const LARGE_AREA_M2 = 10_000_000;  // 10 km² — far bigger than an office
const DEFAULT_CENTER: LatLng = { lat: 12.9716, lng: 77.5946 };

const isValidLatLng = (p: LatLng) =>
  Number.isFinite(p.lat) && Number.isFinite(p.lng) && p.lat >= -90 && p.lat <= 90 && p.lng >= -180 && p.lng <= 180;

/** Short-range distance in metres (equirectangular — accurate at office scale). */
function metersBetween(a: LatLng, b: LatLng): number {
  const R = 6371008.8;
  const x = ((b.lng - a.lng) * Math.PI / 180) * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180);
  const y = (b.lat - a.lat) * Math.PI / 180;
  return Math.hypot(x, y) * R;
}

type Status = 'incomplete' | 'valid' | 'invalid';
interface Validation { status: Status; error: string | null; warnings: string[] }

function validate(points: LatLng[]): Validation {
  const warnings: string[] = [];
  if (points.length === 0) return { status: 'incomplete', error: null, warnings };
  if (points.some(p => !isValidLatLng(p))) {
    return { status: 'invalid', error: 'A point has an invalid latitude or longitude. Remove it and place it again.', warnings };
  }
  if (points.length < 3) {
    const missing = 3 - points.length;
    return { status: 'incomplete', error: `Add ${missing} more point${missing === 1 ? '' : 's'} — a boundary needs at least three points.`, warnings };
  }
  if (points.length > MAX_POINTS) {
    return { status: 'invalid', error: `A boundary can have at most ${MAX_POINTS} points — remove ${points.length - MAX_POINTS}.`, warnings };
  }
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      if (metersBetween(points[i], points[j]) < MIN_GAP_METERS) {
        return { status: 'invalid', error: `Points ${i + 1} and ${j + 1} are in practically the same place — remove one of them.`, warnings };
      }
    }
  }
  if (isSelfIntersecting(points)) {
    return { status: 'invalid', error: 'The boundary crosses itself. Drag the points (or use Back) so the outline does not cross.', warnings };
  }
  const area = polygonAreaSquareMeters(points);
  if (area < 1) {
    return { status: 'invalid', error: 'The shape has no area — the points are in a straight line.', warnings };
  }
  if (area < SMALL_AREA_M2) {
    warnings.push(`This boundary is very small (${formatArea(area)}). Phone GPS is often only accurate to 10–20 m, so employees inside may fail the check-in.`);
  }
  if (area > LARGE_AREA_M2) {
    warnings.push(`This boundary is very large (${formatArea(area)}). Check that it covers only the office site.`);
  }
  return { status: 'valid', error: null, warnings };
}

// ─── Map helpers ────────────────────────────────────────────────────────────

/**
 * Hands the Leaflet map to the editor and keeps its size right.
 *
 * The map lives in a modal that animates open, so Leaflet first measures a
 * container that isn't at full size yet — the cause of grey or half-drawn
 * maps. Re-measuring after the animation and whenever the box resizes fixes it.
 */
function MapBridge({ onMap, onSized }: { onMap: (m: L.Map) => void; onSized: () => void }) {
  const map = useMap();
  useEffect(() => {
    onMap(map);
    const fix = () => map.invalidateSize({ animate: false });
    const timers = [0, 120, 300].map(ms => setTimeout(fix, ms));
    const sized = setTimeout(() => { fix(); onSized(); }, 350);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => fix()) : null;
    ro?.observe(map.getContainer());
    return () => { timers.forEach(clearTimeout); clearTimeout(sized); ro?.disconnect(); };
  }, [map, onMap, onSized]);
  return null;
}

/** Map clicks add boundary points (only once the map is ready). */
function ClickCapture({ enabled, onPick }: { enabled: boolean; onPick: (p: LatLng) => void }) {
  useMapEvents({
    click(e) { if (enabled) onPick({ lat: e.latlng.lat, lng: e.latlng.lng }); },
  });
  return null;
}

/** Dashed "rubber band" from the last point to the cursor while drawing. */
function RubberBand({ last, first, active }: { last: LatLng | null; first: LatLng | null; active: boolean }) {
  const [cursor, setCursor] = useState<LatLng | null>(null);
  const frame = useRef<number | null>(null);
  useMapEvents({
    mousemove(e) {
      if (!active) return;
      if (frame.current) cancelAnimationFrame(frame.current);
      const p = { lat: e.latlng.lat, lng: e.latlng.lng };
      frame.current = requestAnimationFrame(() => setCursor(p));
    },
    mouseout() { setCursor(null); },
  });
  useEffect(() => () => { if (frame.current) cancelAnimationFrame(frame.current); }, []);
  if (!active || !last || !cursor) return null;
  const line: [number, number][] = [[last.lat, last.lng], [cursor.lat, cursor.lng]];
  if (first && first !== last) line.push([first.lat, first.lng]);
  return <Polyline positions={line} interactive={false} pathOptions={{ color: '#4f46e5', weight: 1.5, dashArray: '4 6', opacity: 0.7 }} />;
}

const iconCache = new Map<string, L.DivIcon>();
function vertexIcon(n: number, opts: { selected: boolean; closable: boolean; isNew: boolean }): L.DivIcon {
  const key = `${n}|${opts.selected}|${opts.closable}|${opts.isNew}`;
  let icon = iconCache.get(key);
  if (!icon) {
    const bg = opts.selected ? '#dc2626' : '#4f46e5';
    const ring = opts.closable ? 'box-shadow:0 0 0 4px rgba(79,70,229,.35);' : 'box-shadow:0 1px 3px rgba(0,0,0,.35);';
    icon = L.divIcon({
      className: '',
      html: `<div style="width:22px;height:22px;border-radius:50%;background:${bg};color:#fff;border:2px solid #fff;${ring}font:600 10px/18px system-ui,sans-serif;text-align:center;cursor:grab;${opts.isNew ? '' : 'outline:1px dashed rgba(255,255,255,.9);outline-offset:-5px;'}">${n}</div>`,
      iconSize: [22, 22],
      iconAnchor: [11, 11],
    });
    iconCache.set(key, icon);
  }
  return icon;
}

const hereIcon = L.divIcon({
  className: '',
  html: '<div style="width:16px;height:16px;border-radius:50%;background:#2563eb;border:3px solid #fff;box-shadow:0 0 0 3px rgba(37,99,235,.35)"></div>',
  iconSize: [16, 16],
  iconAnchor: [8, 8],
});

const searchIcon = L.divIcon({
  className: '',
  html: '<div style="width:14px;height:14px;transform:rotate(45deg);background:#f59e0b;border:2px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,.4)"></div>',
  iconSize: [14, 14],
  iconAnchor: [7, 7],
});

/** Round icon button laid over the map. */
function MapButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="w-8 h-8 flex items-center justify-center rounded-btn bg-surface border border-line shadow-ui-sm text-fg hover:bg-surface-hover disabled:opacity-40 disabled:cursor-not-allowed"
    >
      {children}
    </button>
  );
}

// ─── Editor ─────────────────────────────────────────────────────────────────

export function PolygonGeofenceEditor({ open, onClose, initialPolygon, initialCenter, officeName, onApply }: Props) {
  // What we were opened with — read once per opening.
  const initial = useMemo(() => {
    const raw = polygonToPoints(initialPolygon);
    const hadPolygon = !!initialPolygon;
    const usable = raw.length >= 3 && raw.every(isValidLatLng);
    const center = initialCenter && isValidLatLng(initialCenter) ? initialCenter : null;
    return {
      isEdit: hadPolygon && usable,
      points: usable ? raw.map(p => ({ ...p, isNew: false })) : [] as Vertex[],
      loadError: hadPolygon && !usable
        ? `The saved boundary for this office could not be read (${raw.filter(isValidLatLng).length} usable point${raw.filter(isValidLatLng).length === 1 ? '' : 's'}). Draw it again, or press Cancel to keep the office as it is.`
        : '',
      center,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Drawing state + one shared history for Undo / Redo / Back / Clear.
  const [current, setCurrent] = useState<Snapshot>({ points: initial.points, finished: initial.points.length >= 3 });
  const [past, setPast] = useState<Snapshot[]>([]);
  const [future, setFuture] = useState<Snapshot[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ index: number; lat: number; lng: number } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  // Map lifecycle.
  const mapRef = useRef<L.Map | null>(null);
  const [sized, setSized] = useState(false);
  const [tilesReady, setTilesReady] = useState(false);
  const [provider, setProvider] = useState<'google' | 'osm'>(hasGoogleMapsKey() ? 'google' : 'osm');
  const [mapType, setMapType] = useState<BaseMapType>('roadmap');
  const initialViewDone = useRef(false);

  // GPS.
  const [here, setHere] = useState<(LatLng & { accuracy: number }) | null>(null);
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState('');

  // Search.
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searchError, setSearchError] = useState('');
  const [searchPin, setSearchPin] = useState<LatLng | null>(null);
  const searchSeq = useRef(0);
  const pickedQuery = useRef('');

  // Reset everything each time the editor opens.
  useEffect(() => {
    if (!open) return;
    setCurrent({ points: initial.points, finished: initial.points.length >= 3 });
    setPast([]); setFuture([]); setSelected(null); setDrag(null);
    setConfirmClear(false); setConfirmDiscard(false);
    setHere(null); setLocationError('');
    setQuery(''); setResults([]); setSearchError(''); setSearchPin(null);
    initialViewDone.current = false;
  }, [open, initial]);

  const points = current.points;
  const finished = current.finished;
  const shown: LatLng[] = useMemo(
    () => points.map((p, i) => (drag && drag.index === i ? { lat: drag.lat, lng: drag.lng } : p)),
    [points, drag],
  );
  const check = useMemo(() => validate(shown), [shown]);
  const area = useMemo(() => (shown.length >= 3 ? polygonAreaSquareMeters(shown) : 0), [shown]);
  const perimeter = useMemo(() => (shown.length >= 3 ? polygonPerimeterMeters(shown) : 0), [shown]);
  const dirty = past.length > 0;
  const ready = sized;                       // controls work once the map is measured
  const loading = !(sized && tilesReady);    // overlay until tiles are on screen too

  /** Apply a change as one undoable step. */
  const commit = useCallback((next: Snapshot) => {
    setPast(p => [...p, current]);
    setFuture([]);
    setCurrent(next);
    setConfirmClear(false);
  }, [current]);

  // ── Drawing actions ──
  const addPoint = useCallback((p: LatLng) => {
    if (points.length >= MAX_POINTS) return;
    setSelected(null);
    commit({ points: [...points, { ...p, isNew: true }], finished: false });
  }, [points, commit]);

  // Back removes the most recently added point of this session — never a saved corner, never the whole shape.
  const canBack = points.length > 0 && points[points.length - 1].isNew;
  const back = () => {
    if (!canBack) return;
    setSelected(null);
    commit({ points: points.slice(0, -1), finished: false });
  };

  const canUndo = past.length > 0;
  const canRedo = future.length > 0;
  const undo = () => {
    if (!canUndo) return;
    const prev = past[past.length - 1];
    setPast(p => p.slice(0, -1));
    setFuture(f => [current, ...f]);
    setCurrent(prev);
    setSelected(null); setConfirmClear(false);
  };
  const redo = () => {
    if (!canRedo) return;
    const next = future[0];
    setFuture(f => f.slice(1));
    setPast(p => [...p, current]);
    setCurrent(next);
    setSelected(null); setConfirmClear(false);
  };

  const clearShape = () => {
    if (!points.length) return;
    if (!confirmClear) { setConfirmClear(true); return; }
    setSelected(null);
    commit({ points: [], finished: false });
  };
  useEffect(() => {
    if (!confirmClear) return;
    const t = setTimeout(() => setConfirmClear(false), 4000);
    return () => clearTimeout(t);
  }, [confirmClear]);

  const removeSelected = () => {
    if (selected === null || selected >= points.length) return;
    const next = points.filter((_, i) => i !== selected);
    setSelected(null);
    commit({ points: next, finished: finished && next.length >= 3 });
  };

  const finish = () => {
    if (check.status !== 'valid' || finished) return;
    commit({ points, finished: true });
  };
  const reopen = () => { if (finished) commit({ points, finished: false }); };

  const moveVertex = (index: number, p: LatLng) => {
    const next = points.map((v, i) => (i === index ? { ...v, lat: p.lat, lng: p.lng } : v));
    commit({ points: next, finished });
  };

  // ── Map view actions ──
  const fitBoundary = useCallback((pts: LatLng[] = points) => {
    const map = mapRef.current;
    if (!map || !pts.length) return;
    if (pts.length === 1) { map.setView([pts[0].lat, pts[0].lng], Math.max(map.getZoom(), 17)); return; }
    map.fitBounds(L.latLngBounds(pts.map(p => [p.lat, p.lng] as [number, number])), { padding: [36, 36], maxZoom: 19 });
  }, [points]);

  // First view, once the map has its real size: the saved boundary (edit),
  // else the office's point, else a default. GPS is never used automatically.
  useEffect(() => {
    if (!sized || initialViewDone.current || !mapRef.current) return;
    initialViewDone.current = true;
    if (initial.points.length) fitBoundary(initial.points);
    else if (initial.center) mapRef.current.setView([initial.center.lat, initial.center.lng], 17);
  }, [sized, initial, fitBoundary]);

  const recenter = () => {
    if (here && mapRef.current) mapRef.current.setView([here.lat, here.lng], Math.max(mapRef.current.getZoom(), 17));
  };

  function useMyLocation() {
    setLocationError('');
    if (!window.isSecureContext) { setLocationError('Location needs a secure (https) connection. You can still search or click the map.'); return; }
    if (!navigator.geolocation) { setLocationError('This device or browser has no location service. Search for the address or click the map instead.'); return; }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      pos => {
        const p = { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy };
        setHere(p);
        setLocating(false);
        mapRef.current?.setView([p.lat, p.lng], Math.max(mapRef.current.getZoom(), 17));
      },
      err => {
        setLocating(false);
        if (err?.code === err.PERMISSION_DENIED) {
          setLocationError('Location permission is blocked. Allow location for this site in your browser settings, then press Retry.');
        } else if (err?.code === err.TIMEOUT) {
          setLocationError('Getting your location took too long. Move closer to a window or turn on GPS, then press Retry.');
        } else {
          setLocationError('Your location is not available right now. Press Retry, or search for the address instead.');
        }
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
    );
  }

  // ── Search (with suggestions while typing) ──
  const runSearch = useCallback(async (q: string, explicit: boolean) => {
    const text = q.trim();
    if (text.length < 3) { if (explicit) setSearchError('Type at least three characters.'); return; }
    const seq = ++searchSeq.current;
    setSearching(true);
    if (explicit) setSearchError('');
    try {
      const found: SearchResult[] = hasGoogleMapsKey()
        ? await googleGeocode(text)
        : ((await api.get('/hr/attendance/geocode', { params: { q: text } })).data?.results ?? []);
      if (seq !== searchSeq.current) return;
      setResults(found);
      setSearchError(found.length ? '' : 'No matches found — try a different spelling, or click the map directly.');
    } catch (err: any) {
      if (seq !== searchSeq.current) return;
      setResults([]);
      setSearchError(err?.response?.data?.error || err?.message || 'Address search is unavailable right now. You can still click the map to draw the boundary.');
    } finally {
      if (seq === searchSeq.current) setSearching(false);
    }
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 3 || q === pickedQuery.current) { if (q.length < 3) setResults([]); return; }
    const t = setTimeout(() => runSearch(q, false), 650);
    return () => clearTimeout(t);
  }, [query, runSearch]);

  function pickResult(r: SearchResult) {
    const map = mapRef.current;
    pickedQuery.current = r.displayName;
    setQuery(r.displayName);
    setResults([]);
    setSearchError('');
    setSearchPin({ lat: r.lat, lng: r.lng });
    if (!map) return;
    if (r.bounds && r.bounds.north !== r.bounds.south) {
      map.fitBounds([[r.bounds.south, r.bounds.west], [r.bounds.north, r.bounds.east]], { maxZoom: 18 });
    } else {
      map.setView([r.lat, r.lng], 17);
    }
  }

  // ── Keyboard: Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z, Delete removes the selected point ──
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
      else if ((e.key === 'Delete') && selected !== null) { e.preventDefault(); removeSelected(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ── Apply / close ──
  function apply() {
    if (check.status !== 'valid') return;
    const plain = points.map(p => ({ lat: p.lat, lng: p.lng }));
    const ring = plain.map(p => [p.lng, p.lat]);
    ring.push([ring[0][0], ring[0][1]]);
    onApply({
      polygon: { type: 'Polygon', coordinates: [ring] },
      points: plain,
      areaSquareMeters: Math.round(area),
      center: polygonCentroid(plain),
    });
  }

  function requestClose() {
    if (dirty && !confirmDiscard) { setConfirmDiscard(true); return; }
    onClose();
  }

  const handleMap = useCallback((m: L.Map) => { mapRef.current = m; }, []);
  const handleSized = useCallback(() => setSized(true), []);
  const handleTilesReady = useCallback(() => setTilesReady(true), []);

  const [startCenter] = useState<[number, number]>(() => {
    const c = initial.points[0] ?? initial.center ?? DEFAULT_CENTER;
    return [c.lat, c.lng];
  });

  // ── Instructions ──
  let instruction: string;
  if (points.length === 0) instruction = 'Click on the map to place the first corner of the boundary.';
  else if (points.length < 3) instruction = `Keep clicking around the edge — ${3 - points.length} more point${3 - points.length === 1 ? '' : 's'} needed.`;
  else if (!finished) instruction = 'Click point 1 or "Finish polygon" to close the shape. Drag any point to move it.';
  else instruction = `Boundary closed. Drag points to adjust, click a point then "Remove point" to delete it, or click the map to add a point after point ${points.length}.`;

  const statusBadge = check.status === 'valid'
    ? <Badge variant="green">Valid</Badge>
    : check.status === 'invalid'
      ? <Badge variant="red">Invalid</Badge>
      : <Badge variant="gray">Incomplete</Badge>;

  const lastIsSaved = points.length > 0 && !points[points.length - 1].isNew;
  const backTitle = canBack
    ? `Back — remove point ${points.length} (the last one added)`
    : lastIsSaved
      ? 'Back removes points added in this session. To remove a saved corner, click it and press "Remove point".'
      : 'No points to remove';

  return (
    <Modal
      open={open}
      onClose={requestClose}
      title={officeName ? `${initial.isEdit ? 'Edit' : 'Draw'} boundary — ${officeName}` : `${initial.isEdit ? 'Edit' : 'Draw'} office boundary`}
      subtitle={initial.isEdit
        ? 'The saved boundary is loaded. Drag corners to move them, add points by clicking the map, or remove points.'
        : 'Click the map to add the corners of the office boundary, in order around the edge. At least three points.'}
      icon={<AlertTriangle size={16} />}
      size="xl"
      footer={
        confirmDiscard ? (
          <>
            <span className="mr-auto text-[12.5px] text-fg-muted">Discard your boundary changes?</span>
            <Button variant="ghost" onClick={() => setConfirmDiscard(false)}>Keep editing</Button>
            <Button variant="danger" onClick={onClose}>Discard changes</Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={requestClose}>Cancel</Button>
            <Button icon={<Check size={14} />} disabled={check.status !== 'valid'} onClick={apply} data-testid="use-boundary">
              Use this boundary
            </Button>
          </>
        )
      }
    >
      <div className="space-y-3">
        {initial.loadError && <Alert tone="danger" title="Saved boundary unavailable">{initial.loadError}</Alert>}
        {locationError && (
          <Alert tone="warning">
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex-1 min-w-[200px]">{locationError}</span>
              <Button size="xs" variant="secondary" icon={<RotateCw size={12} />} loading={locating} onClick={useMyLocation}>Retry</Button>
            </div>
          </Alert>
        )}

        {/* Search + locate */}
        <div className="flex flex-wrap items-end gap-2">
          <form
            onSubmit={e => { e.preventDefault(); pickedQuery.current = ''; runSearch(query, true); }}
            className="flex-1 min-w-[220px] flex items-end gap-2"
          >
            <div className="flex-1 relative">
              <label className="block text-[11px] uppercase tracking-wide text-fg-subtle mb-1">Search for a place</label>
              <Input
                value={query}
                onChange={e => { pickedQuery.current = ''; setQuery(e.target.value); }}
                placeholder="Address, area, building or place"
                aria-label="Search for an address"
                autoComplete="off"
              />
              {results.length > 0 && (
                <div className="absolute left-0 right-0 top-full mt-1 z-[600] rounded-card border border-line bg-surface shadow-ui-md divide-y divide-line-subtle max-h-56 overflow-y-auto" role="listbox">
                  {results.map((r, i) => (
                    <button
                      key={i}
                      type="button"
                      role="option"
                      aria-selected={false}
                      className="w-full text-left px-3 py-2 text-[12.5px] hover:bg-surface-hover"
                      onClick={() => pickResult(r)}
                    >
                      <span className="font-medium text-fg">{r.name}</span>
                      <span className="block text-[11.5px] text-fg-subtle truncate">{r.displayName}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <Button type="submit" size="md" variant="secondary" icon={<Search size={14} />} loading={searching} disabled={!ready}>Search</Button>
          </form>
          <Button variant="secondary" icon={<LocateFixed size={14} />} loading={locating} onClick={useMyLocation} disabled={!ready}>
            Use my location
          </Button>
        </div>
        {searchError && <p className="text-[12px] text-warning-fg" role="status">{searchError}</p>}

        {/* The map */}
        <div className="relative rounded-card overflow-hidden border border-line h-[320px] sm:h-[400px]">
          <MapContainer center={startCenter} zoom={initial.points.length || initial.center ? 17 : 12} maxZoom={21} scrollWheelZoom zoomControl={false} doubleClickZoom={false} className="h-full w-full">
            <BaseMapLayer mapType={mapType} onReady={handleTilesReady} onProviderChange={setProvider} />
            <MapBridge onMap={handleMap} onSized={handleSized} />
            <ClickCapture enabled={ready && !drag} onPick={addPoint} />
            <RubberBand active={ready && !finished && points.length > 0} last={shown[shown.length - 1] ?? null} first={shown.length >= 2 ? shown[0] : null} />

            {here && (
              <>
                {here.accuracy > 0 && here.accuracy < 2000 && (
                  <Circle center={[here.lat, here.lng]} radius={here.accuracy} interactive={false} pathOptions={{ color: '#2563eb', weight: 1, fillOpacity: 0.08 }} />
                )}
                <Marker position={[here.lat, here.lng]} icon={hereIcon} interactive={false} />
              </>
            )}
            {searchPin && <Marker position={[searchPin.lat, searchPin.lng]} icon={searchIcon} interactive={false} />}

            {shown.length === 2 && (
              <Polyline positions={shown.map(p => [p.lat, p.lng] as [number, number])} interactive={false} pathOptions={{ color: '#4f46e5', weight: 2, dashArray: '5 5' }} />
            )}
            {shown.length >= 3 && (
              <Polygon
                positions={shown.map(p => [p.lat, p.lng] as [number, number])}
                interactive={false}
                pathOptions={{
                  color: check.status === 'invalid' ? '#dc2626' : '#4f46e5',
                  fillColor: check.status === 'invalid' ? '#dc2626' : '#4f46e5',
                  fillOpacity: finished ? 0.2 : 0.1,
                  weight: 2,
                  dashArray: finished ? undefined : '6 5',
                }}
              />
            )}
            {points.map((p, i) => (
              <Marker
                key={i}
                position={[shown[i].lat, shown[i].lng]}
                draggable={ready}
                icon={vertexIcon(i + 1, { selected: selected === i, closable: i === 0 && !finished && points.length >= 3, isNew: p.isNew })}
                title={i === 0 && !finished && points.length >= 3 ? 'Point 1 — click to close the shape' : `Point ${i + 1} — drag to move, click to select`}
                eventHandlers={{
                  click: () => {
                    if (i === 0 && !finished && points.length >= 3 && check.status === 'valid') { finish(); return; }
                    setSelected(s => (s === i ? null : i));
                  },
                  // The marker's icon must not change mid-drag (Leaflet rebuilds the
                  // marker and cancels the drag), so selection only changes on dragend.
                  drag: (e) => { const ll = (e.target as L.Marker).getLatLng(); setDrag({ index: i, lat: ll.lat, lng: ll.lng }); },
                  dragend: (e) => { const ll = (e.target as L.Marker).getLatLng(); setDrag(null); moveVertex(i, { lat: ll.lat, lng: ll.lng }); setSelected(i); },
                }}
              />
            ))}
          </MapContainer>

          {/* Drawing toolbar */}
          <div className="absolute left-2 top-2 right-14 z-[400] flex flex-wrap gap-1.5">
            <Button size="xs" variant="secondary" icon={<CornerUpLeft size={12} />} disabled={!ready || !canBack} onClick={back} title={backTitle} data-testid="polygon-back">
              Back
            </Button>
            <Button size="xs" variant="secondary" icon={<Undo2 size={12} />} disabled={!ready || !canUndo} onClick={undo} title="Undo the last change (Ctrl+Z)" data-testid="polygon-undo">
              Undo
            </Button>
            <Button size="xs" variant="secondary" icon={<Redo2 size={12} />} disabled={!ready || !canRedo} onClick={redo} title="Redo (Ctrl+Y)" data-testid="polygon-redo">
              Redo
            </Button>
            {selected !== null && selected < points.length && (
              <Button size="xs" variant="secondary" icon={<Trash2 size={12} />} disabled={!ready} onClick={removeSelected} title="Remove the selected point (Delete)" data-testid="polygon-remove-point">
                Remove point {selected + 1}
              </Button>
            )}
            <Button
              size="xs"
              variant={confirmClear ? 'danger' : 'secondary'}
              icon={<Eraser size={12} />}
              disabled={!ready || !points.length}
              onClick={clearShape}
              title="Remove the whole shape (can be undone)"
              data-testid="polygon-clear"
            >
              {confirmClear ? 'Click again to clear' : 'Clear shape'}
            </Button>
            {finished ? (
              <Button size="xs" variant="subtle" icon={<Pencil size={12} />} disabled={!ready} onClick={reopen} title="Re-open the shape to keep drawing">
                Boundary finished — edit
              </Button>
            ) : (
              <Button size="xs" variant="secondary" icon={<Check size={12} />} disabled={!ready || check.status !== 'valid'} onClick={finish} title="Close the shape">
                Finish polygon
              </Button>
            )}
          </div>

          {/* View controls */}
          <div className="absolute right-2 top-2 z-[400] flex flex-col gap-1">
            <MapButton label="Zoom in" disabled={!ready} onClick={() => mapRef.current?.zoomIn()}><Plus size={15} /></MapButton>
            <MapButton label="Zoom out" disabled={!ready} onClick={() => mapRef.current?.zoomOut()}><Minus size={15} /></MapButton>
            <MapButton label="Fit boundary" disabled={!ready || !points.length} onClick={() => fitBoundary()}><Maximize2 size={14} /></MapButton>
            <MapButton label={here ? 'Recenter on my location' : 'Recenter (use "Use my location" first)'} disabled={!ready || !here} onClick={recenter}><Crosshair size={14} /></MapButton>
          </div>

          {/* Map type (Google only) */}
          {provider === 'google' && (
            <div className="absolute left-2 bottom-7 z-[400] flex rounded-btn border border-line bg-surface shadow-ui-sm overflow-hidden text-[11.5px]">
              {/* "Satellite" uses Google's hybrid imagery (photos + road names): the
                  plain satellite type does not render through GoogleMutant. */}
              {(['roadmap', 'hybrid'] as BaseMapType[]).map(t => (
                <button
                  key={t}
                  type="button"
                  disabled={!ready}
                  onClick={() => setMapType(t)}
                  className={`px-2.5 py-1 ${mapType === t ? 'bg-accent text-white' : 'text-fg-muted hover:bg-surface-hover'}`}
                  aria-pressed={mapType === t}
                >
                  {t === 'roadmap' ? 'Standard' : 'Satellite'}
                </button>
              ))}
            </div>
          )}

          {loading && (
            <div className="absolute inset-0 z-[450] flex items-center justify-center bg-surface/80 text-[12.5px] text-fg-muted gap-2" data-testid="map-loading">
              <InlineSpinner /> Loading map…
            </div>
          )}
          {searching && !loading && (
            <div className="absolute left-1/2 -translate-x-1/2 bottom-2 z-[401] flex items-center gap-2 rounded-btn bg-surface/90 border border-line px-2.5 py-1 text-[12px] text-fg-muted">
              <InlineSpinner /> Searching…
            </div>
          )}
        </div>

        <p className="text-[12px] text-fg-muted" role="status">{instruction}</p>
        {check.error && <Alert tone={check.status === 'invalid' ? 'danger' : 'info'}>{check.error}</Alert>}
        {check.warnings.map(w => <Alert key={w} tone="warning">{w}</Alert>)}

        {/* Live polygon information */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="rounded-card border border-line-subtle p-2.5">
            <p className="text-[10.5px] uppercase tracking-wide text-fg-subtle">Points</p>
            <p className="text-[13px] font-medium text-fg mt-0.5" data-testid="polygon-points">{points.length}</p>
          </div>
          <div className="rounded-card border border-line-subtle p-2.5">
            <p className="text-[10.5px] uppercase tracking-wide text-fg-subtle">Covered area</p>
            <p className="text-[13px] font-medium text-fg mt-0.5" data-testid="polygon-area">{formatArea(area)}</p>
          </div>
          <div className="rounded-card border border-line-subtle p-2.5">
            <p className="text-[10.5px] uppercase tracking-wide text-fg-subtle">Perimeter</p>
            <p className="text-[13px] font-medium text-fg mt-0.5" data-testid="polygon-perimeter">{formatDistance(perimeter || null)}</p>
          </div>
          <div className="rounded-card border border-line-subtle p-2.5">
            <p className="text-[10.5px] uppercase tracking-wide text-fg-subtle">Status</p>
            <div className="mt-0.5" data-testid="polygon-status">{statusBadge}</div>
          </div>
        </div>

        {here && (
          <p className="text-[11.5px] text-fg-subtle">
            Your location: {here.lat.toFixed(6)}, {here.lng.toFixed(6)} (±{Math.round(here.accuracy)} m).
          </p>
        )}

        {points.length > 0 && (
          <details className="rounded-card border border-line-subtle">
            <summary className="px-3 py-2 text-[12.5px] text-fg-muted cursor-pointer select-none">
              Boundary coordinates ({points.length})
            </summary>
            <ol className="px-3 pb-3 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 text-[11.5px] text-fg-subtle tabular-nums">
              {shown.map((p, i) => (
                <li key={i} className="flex justify-between gap-2">
                  <span>Point {i + 1}{points[i]?.isNew && initial.isEdit ? ' (new)' : ''}</span>
                  <span>{p.lat.toFixed(6)}, {p.lng.toFixed(6)}</span>
                </li>
              ))}
            </ol>
          </details>
        )}

        <p className="text-[11.5px] text-fg-subtle">
          Coordinates are stored as GeoJSON (longitude first, ring closed) — the same format the attendance check-in
          uses to decide whether somebody is inside the office. The server checks the shape again before saving.
        </p>
      </div>
    </Modal>
  );
}
