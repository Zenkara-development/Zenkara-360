/**
 * Office attendance map (Attendance → Office map).
 *
 * Pick an office and a day: everyone assigned to that office is listed as
 * present, checked in elsewhere, on leave or absent, and everyone who checked
 * in is a point on the map at the place they checked in. Click a point or a
 * name to see who it is and their day.
 *
 * Data: GET /hr/attendance/office-map. It uses the position every check-in
 * already records, so it works with live location sharing on or off.
 */
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MapContainer, TileLayer, Circle, Polygon, CircleMarker, Popup, Tooltip, useMap } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import { RefreshCw, MapPin, Clock, Mail, Phone, Building2, X } from 'lucide-react';
import { InfoWindow } from '@vis.gl/react-google-maps';
import { api } from '../../api/client';
import { Card, Button, Badge, Avatar, Alert, EmptyState, SkeletonCard, Input, Select, SearchInput } from '../../shared/components';
import { useFormat } from '../../hooks/useFormat';
import { polygonToPoints } from './attendance/PolygonGeofenceEditor';
import { hasGoogleMaps, GMap, GCircle, GPolygon, GDot, GFitBounds, circleBounds } from '../../shared/maps/GoogleMapKit';

type Status = 'PRESENT' | 'ELSEWHERE' | 'ON_LEAVE' | 'ABSENT';

interface Office {
  id: string; name: string; latitude: number; longitude: number; radiusMeters: number;
  geofenceType?: string | null;
  polygon?: { type: 'Polygon'; coordinates: number[][][] } | null;
  locationName: string | null;
  assigned: number;
}
interface Person {
  userId: string; employeeId: string; name: string; employeeCode: string | null; designation: string | null;
  department: string | null; email: string | null; phone: string | null; avatarUrl: string | null;
  assignedOffice: { id: string; name: string } | null;
  status: Status;
  checkInAt: string | null; checkOutAt: string | null; checkedInNow: boolean; totalMinutes: number; sessions: number;
  lat: number | null; lng: number | null;
  atOffice: { id: string; name: string } | null;
  leaveType: string | null;
}
interface OfficeMapData {
  date: string; officeId: string; offices: Office[]; people: Person[];
  counts: { total: number; present: number; elsewhere: number; onLeave: number; absent: number };
  unassigned: number;
}

const STATUS: Record<Status, { label: string; colour: string; badge: 'green' | 'yellow' | 'purple' | 'red' }> = {
  PRESENT:   { label: 'Present',            colour: '#16a34a', badge: 'green' },
  ELSEWHERE: { label: 'Checked in elsewhere', colour: '#d97706', badge: 'yellow' },
  ON_LEAVE:  { label: 'On leave',           colour: '#7c3aed', badge: 'purple' },
  ABSENT:    { label: 'Absent',             colour: '#dc2626', badge: 'red' },
};
const ORDER: Status[] = ['PRESENT', 'ELSEWHERE', 'ON_LEAVE', 'ABSENT'];

const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const hm = (mins: number) => (mins <= 0 ? '0m' : `${Math.floor(mins / 60) ? `${Math.floor(mins / 60)}h ` : ''}${mins % 60}m`);

/**
 * Several people often check in from the same desk or the same Wi-Fi fix, so
 * their points land on top of each other. Spread identical points in a small
 * ring (a few metres) so each one can be clicked.
 */
function spread(people: Person[]) {
  const groups = new Map<string, Person[]>();
  for (const p of people) {
    if (p.lat == null || p.lng == null) continue;
    const k = `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  const out: { person: Person; lat: number; lng: number }[] = [];
  for (const group of groups.values()) {
    group.forEach((p, i) => {
      if (group.length === 1) { out.push({ person: p, lat: p.lat!, lng: p.lng! }); return; }
      const angle = (2 * Math.PI * i) / group.length;
      const metres = 6 + group.length;
      const dLat = (metres * Math.cos(angle)) / 111_320;
      const dLng = (metres * Math.sin(angle)) / (111_320 * Math.max(0.2, Math.cos((p.lat! * Math.PI) / 180)));
      out.push({ person: p, lat: p.lat! + dLat, lng: p.lng! + dLng });
    });
  }
  return out;
}

function LeafletFit({ points }: { points: [number, number][] }) {
  const map = useMap();
  const key = points.map(p => p.join(',')).join('|');
  useEffect(() => {
    if (!points.length) return;
    if (points.length === 1) { map.setView(points[0], 16); return; }
    map.fitBounds(points, { padding: [40, 40], maxZoom: 17 });
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

function PersonDetails({ p, onClose }: { p: Person; onClose?: () => void }) {
  const { time } = useFormat();
  const s = STATUS[p.status];
  return (
    <div className="space-y-2 text-[12.5px] text-fg min-w-[220px]">
      <div className="flex items-start gap-2.5">
        <Avatar name={p.name} src={p.avatarUrl ?? undefined} size="md" />
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-[14px] leading-tight truncate">{p.name}</p>
          <p className="text-fg-muted truncate">{[p.designation, p.employeeCode].filter(Boolean).join(' · ') || '—'}</p>
        </div>
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Close details" className="text-fg-subtle hover:text-fg"><X size={14} /></button>
        )}
      </div>
      <Badge variant={s.badge} dot>{s.label}{p.status === 'ON_LEAVE' && p.leaveType ? `: ${p.leaveType}` : ''}</Badge>
      <div className="space-y-1 text-fg-muted">
        {p.department && <p className="flex items-center gap-1.5"><Building2 size={12} /> {p.department}</p>}
        {p.assignedOffice && <p className="flex items-center gap-1.5"><MapPin size={12} /> Works at {p.assignedOffice.name}</p>}
        {p.checkInAt && (
          <p className="flex items-center gap-1.5">
            <Clock size={12} /> In {time(p.checkInAt)}
            {p.checkedInNow ? ' · still in' : p.checkOutAt ? ` · out ${time(p.checkOutAt)}` : ''}
            {` · ${hm(p.totalMinutes)}`}{p.sessions > 1 ? ` (${p.sessions} sessions)` : ''}
          </p>
        )}
        {p.checkInAt && (
          <p className="flex items-center gap-1.5">
            <MapPin size={12} /> {p.atOffice ? `Checked in at ${p.atOffice.name}` : p.lat != null ? 'Checked in outside every office' : 'No location recorded at check-in'}
          </p>
        )}
        {p.email && <p className="flex items-center gap-1.5 break-all"><Mail size={12} /> {p.email}</p>}
        {p.phone && <p className="flex items-center gap-1.5"><Phone size={12} /> {p.phone}</p>}
      </div>
    </div>
  );
}

export function OfficeMap() {
  const { time, date: fmtDate } = useFormat();
  const [officeId, setOfficeId] = useState<string>('');
  const [day, setDay] = useState(localToday());
  const [status, setStatus] = useState<Status | ''>('');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);

  const { data, isLoading, error, refetch, isFetching } = useQuery<OfficeMapData>({
    queryKey: ['attendance-office-map', officeId, day],
    queryFn: () => api.get('/hr/attendance/office-map', { params: { officeId: officeId || undefined, date: day } }).then(r => r.data),
    refetchInterval: day === localToday() ? 60_000 : false,
  });

  // Default to the first office once the list arrives.
  const offices = data?.offices ?? [];
  useEffect(() => {
    if (!officeId && data && data.officeId === 'all' && offices.length) setOfficeId(offices[0].id);
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const shownOffices = officeId && officeId !== 'all' ? offices.filter(o => o.id === officeId) : offices;
  const people = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.people ?? [])
      .filter(p => !status || p.status === status)
      .filter(p => !q || [p.name, p.employeeCode, p.designation, p.department, p.email].some(v => v?.toLowerCase().includes(q)));
  }, [data, status, search]);
  const points = useMemo(() => spread(people.filter(p => p.status === 'PRESENT' || p.status === 'ELSEWHERE')), [people]);
  const chosen = people.find(p => p.userId === selected) ?? null;

  // What the map should frame: the shown offices and the points.
  const frame = useMemo(() => {
    const pts: { lat: number; lng: number }[] = [];
    for (const o of shownOffices) {
      const ring = polygonToPoints(o.polygon as any);
      if (o.geofenceType === 'POLYGON' && ring.length >= 3) pts.push(...ring);
      else pts.push(...circleBounds({ lat: o.latitude, lng: o.longitude }, o.radiusMeters));
    }
    for (const p of points) pts.push({ lat: p.lat, lng: p.lng });
    return pts;
  }, [shownOffices, points]);

  if (isLoading) return <SkeletonCard />;
  if (error) {
    const msg = (error as any)?.response?.data?.error || 'Could not load the office map.';
    return <Alert tone="danger">{msg}</Alert>;
  }
  if (!offices.length) {
    return <EmptyState icon={<MapPin size={20} />} title="No offices yet" description="Add an office location under HR Settings → Office locations, then assign people to its location." />;
  }

  const counts = data!.counts;
  const center = frame[0] ?? { lat: offices[0].latitude, lng: offices[0].longitude };

  const officeShapes = (google: boolean) => shownOffices.map(o => {
    const ring = polygonToPoints(o.polygon as any);
    const isPoly = o.geofenceType === 'POLYGON' && ring.length >= 3;
    if (google) {
      return isPoly
        ? <GPolygon key={o.id} path={ring} color="#4f46e5" fillOpacity={0.1} />
        : <GCircle key={o.id} center={{ lat: o.latitude, lng: o.longitude }} radius={o.radiusMeters} color="#4f46e5" fillOpacity={0.1} />;
    }
    return isPoly
      ? <Polygon key={o.id} positions={ring.map(p => [p.lat, p.lng] as [number, number])} pathOptions={{ color: '#4f46e5', fillOpacity: 0.1, weight: 2 }}><Tooltip>{o.name}</Tooltip></Polygon>
      : <Circle key={o.id} center={[o.latitude, o.longitude]} radius={o.radiusMeters} pathOptions={{ color: '#4f46e5', fillOpacity: 0.1, weight: 2 }}><Tooltip>{o.name}</Tooltip></Circle>;
  });

  return (
    <div className="space-y-4">
      {/* Filters */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <Select className="w-auto min-w-[200px]" aria-label="Office" value={officeId || data!.officeId} onChange={e => { setOfficeId(e.target.value); setSelected(null); }}>
            {offices.map(o => <option key={o.id} value={o.id}>{o.name} ({o.assigned} assigned)</option>)}
            <option value="all">All offices</option>
          </Select>
          <Input type="date" className="w-auto" aria-label="Day" value={day} max={localToday()} onChange={e => { setDay(e.target.value || localToday()); setSelected(null); }} />
          <SearchInput value={search} onChange={setSearch} placeholder="Search name, code, department…" className="sm:w-64" />
          <div className="flex-1" />
          <Button size="sm" variant="secondary" icon={<RefreshCw size={13} className={isFetching ? 'animate-spin' : ''} />} onClick={() => refetch()}>Refresh</Button>
        </div>
        <div className="flex flex-wrap gap-2 mt-3">
          <button type="button" onClick={() => setStatus('')}
            className={`h-8 px-3 rounded-full text-[12.5px] font-medium border ${status === '' ? 'bg-accent text-white border-accent' : 'border-line text-fg-muted hover:text-fg'}`}>
            Everyone · {counts.total}
          </button>
          {ORDER.map(s => {
            const n = s === 'PRESENT' ? counts.present : s === 'ELSEWHERE' ? counts.elsewhere : s === 'ON_LEAVE' ? counts.onLeave : counts.absent;
            return (
              <button key={s} type="button" onClick={() => setStatus(status === s ? '' : s)}
                className={`h-8 px-3 rounded-full text-[12.5px] font-medium border inline-flex items-center gap-1.5 ${status === s ? 'bg-surface-raised border-accent text-fg' : 'border-line text-fg-muted hover:text-fg'}`}>
                <span className="w-2 h-2 rounded-full" style={{ background: STATUS[s].colour }} /> {STATUS[s].label} · {n}
              </button>
            );
          })}
        </div>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Map */}
        <Card className="lg:col-span-2 p-0 overflow-hidden">
          <div className="h-[520px] relative" data-map={hasGoogleMaps ? 'google' : 'osm'}>
            {hasGoogleMaps ? (
              <GMap center={center} zoom={16} onMapClick={() => setSelected(null)}>
                <GFitBounds key={`${officeId}|${day}`} points={frame} maxZoom={18} />
                {officeShapes(true)}
                {points.map(({ person, lat, lng }) => (
                  <GDot key={person.userId} position={{ lat, lng }} color={STATUS[person.status].colour} size={selected === person.userId ? 10 : 8}
                    zIndex={selected === person.userId ? 10 : 1} title={person.name} onClick={() => setSelected(person.userId)} />
                ))}
                {chosen && chosen.lat != null && (() => {
                  const pt = points.find(x => x.person.userId === chosen.userId);
                  return pt ? (
                    <InfoWindow position={{ lat: pt.lat, lng: pt.lng }} onCloseClick={() => setSelected(null)} headerDisabled pixelOffset={[0, -10]}>
                      <div className="text-gray-900"><PersonDetailsLight p={chosen} time={time} /></div>
                    </InfoWindow>
                  ) : null;
                })()}
              </GMap>
            ) : (
              <MapContainer center={[center.lat, center.lng]} zoom={16} className="h-full w-full" scrollWheelZoom>
                <TileLayer attribution='&copy; OpenStreetMap contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
                <LeafletFit points={frame.map(p => [p.lat, p.lng] as [number, number])} />
                {officeShapes(false)}
                {points.map(({ person, lat, lng }) => (
                  <CircleMarker key={person.userId} center={[lat, lng]} radius={selected === person.userId ? 10 : 8}
                    pathOptions={{ color: '#fff', weight: 2, fillColor: STATUS[person.status].colour, fillOpacity: 1 }}
                    eventHandlers={{ click: () => setSelected(person.userId) }}>
                    <Tooltip>{person.name}</Tooltip>
                    <Popup><PersonDetailsLight p={person} time={time} /></Popup>
                  </CircleMarker>
                ))}
              </MapContainer>
            )}
            <div className="absolute right-3 top-3 z-[500] rounded-card bg-surface/95 border border-line shadow-ui-sm px-3 py-2 text-[11.5px] text-fg-muted space-y-1 pointer-events-none">
              <p className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full" style={{ background: STATUS.PRESENT.colour }} /> Checked in here</p>
              <p className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full" style={{ background: STATUS.ELSEWHERE.colour }} /> Checked in elsewhere</p>
              <p className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full border-2 border-[#4f46e5]" /> Office boundary</p>
            </div>
          </div>
          <p className="px-4 py-2.5 text-[11.5px] text-fg-subtle border-t border-line-subtle">
            Each point is where that person checked in on {fmtDate(day)}. People on leave or absent have no point; they're in the list.
            {data!.officeId === 'all' && data!.unassigned > 0 ? ` ${data!.unassigned} people have no office assigned.` : ''}
          </p>
        </Card>

        {/* List */}
        <Card className="p-0 overflow-hidden flex flex-col max-h-[570px]">
          {chosen && (
            <div className="p-4 border-b border-line-subtle bg-surface-raised/40">
              <PersonDetails p={chosen} onClose={() => setSelected(null)} />
            </div>
          )}
          <div className="overflow-y-auto flex-1">
            {people.length === 0 ? (
              <p className="p-6 text-[13px] text-fg-subtle text-center">No one matches these filters.</p>
            ) : ORDER.filter(s => people.some(p => p.status === s)).map(s => (
              <div key={s}>
                <p className="sticky top-0 bg-surface px-4 py-2 text-[11px] font-semibold uppercase tracking-wide text-fg-subtle border-b border-line-subtle flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full" style={{ background: STATUS[s].colour }} /> {STATUS[s].label} · {people.filter(p => p.status === s).length}
                </p>
                {people.filter(p => p.status === s).map(p => (
                  <button key={p.userId} type="button" onClick={() => setSelected(p.userId === selected ? null : p.userId)}
                    className={`w-full text-left flex items-center gap-2.5 px-4 py-2.5 border-b border-line-subtle hover:bg-surface-raised/60 ${p.userId === selected ? 'bg-accent/10' : ''}`}>
                    <Avatar name={p.name} src={p.avatarUrl ?? undefined} size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] font-medium text-fg truncate">{p.name}</p>
                      <p className="text-[11.5px] text-fg-muted truncate">
                        {p.checkInAt
                          ? `In ${time(p.checkInAt)}${p.checkedInNow ? ' · still in' : p.checkOutAt ? ` · out ${time(p.checkOutAt)}` : ''}${p.status === 'ELSEWHERE' && p.atOffice ? ` · at ${p.atOffice.name}` : ''}`
                          : p.status === 'ON_LEAVE' ? (p.leaveType ?? 'On leave') : (p.designation ?? 'Not checked in')}
                      </p>
                    </div>
                    {p.checkInAt && p.lat == null && <span title="No location recorded at check-in"><MapPin size={12} className="text-fg-subtle" /></span>}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}

/** The same details, for inside the map pop-up (always on a white background). */
function PersonDetailsLight({ p, time }: { p: Person; time: (iso: string) => string }) {
  const s = STATUS[p.status];
  return (
    <div className="text-[12.5px] leading-snug min-w-[200px] text-gray-900">
      <p className="font-semibold text-[13.5px]">{p.name}</p>
      <p className="text-gray-600">{[p.designation, p.department].filter(Boolean).join(' · ')}</p>
      <p className="mt-1 font-medium" style={{ color: s.colour }}>{s.label}</p>
      {p.checkInAt && (
        <p className="text-gray-700">In {time(p.checkInAt)}{p.checkedInNow ? ' · still in' : p.checkOutAt ? ` · out ${time(p.checkOutAt)}` : ''} · {hm(p.totalMinutes)}</p>
      )}
      {p.atOffice && <p className="text-gray-600">At {p.atOffice.name}</p>}
      {p.employeeCode && <p className="text-gray-500">{p.employeeCode}</p>}
    </div>
  );
}
