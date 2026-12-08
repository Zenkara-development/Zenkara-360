import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ChevronLeft, ChevronRight, CalendarPlus, PartyPopper, Plus, Trash2, Pencil, MapPin, Clock, Users2,
} from 'lucide-react';
import {
  PageHeader, PageBody, Card, Button, Modal, Badge, Alert, EmptyState,
  Field, Input, Select, Textarea, Checkbox, Toggle, FormError, SkeletonTable, addToast,
} from '../../shared/components';
import {
  useCalendarFeed, useOrgEvent, useSaveOrgEvent, useDeleteOrgEvent,
  type FeedItem, type FeedKind, type EventCategory, type EventInput,
} from '../../api/orgCalendar';
import { useSaveHoliday, useDeleteHoliday } from '../../api/attendanceAdmin';
import { useDepartments, useLocations } from '../../api/people';

/**
 * Organization calendar: holidays, company events, who's on leave, work
 * anniversaries and (for HR) birthdays on one month grid. HR / Admin add
 * events and holidays from here; everyone else reads.
 */

const pad = (n: number) => String(n).padStart(2, '0');
const key = (y: number, m0: number, d: number) => `${y}-${pad(m0 + 1)}-${pad(d)}`;
const todayKey = () => { const t = new Date(); return key(t.getFullYear(), t.getMonth(), t.getDate()); };
const errText = (err: any, fallback: string) => err?.response?.data?.error || fallback;
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const KIND: Record<FeedKind, { label: string; chip: string; dot: string }> = {
  HOLIDAY:     { label: 'Holidays',      chip: 'bg-rose-500/12 text-rose-600 dark:text-rose-300',       dot: 'bg-rose-500' },
  EVENT:       { label: 'Events',        chip: 'bg-indigo-500/12 text-indigo-600 dark:text-indigo-300', dot: 'bg-indigo-500' },
  LEAVE:       { label: 'On leave',      chip: 'bg-amber-500/12 text-amber-700 dark:text-amber-300',    dot: 'bg-amber-500' },
  BIRTHDAY:    { label: 'Birthdays',     chip: 'bg-pink-500/12 text-pink-600 dark:text-pink-300',       dot: 'bg-pink-500' },
  ANNIVERSARY: { label: 'Anniversaries', chip: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300', dot: 'bg-emerald-500' },
};

const CATEGORIES: { value: EventCategory; label: string }[] = [
  { value: 'COMPANY', label: 'Company' },
  { value: 'MEETING', label: 'Meeting / town hall' },
  { value: 'TRAINING', label: 'Training' },
  { value: 'CELEBRATION', label: 'Celebration' },
  { value: 'DEADLINE', label: 'Deadline' },
  { value: 'OTHER', label: 'Other' },
];
const categoryLabel = (c?: string) => CATEGORIES.find(x => x.value === c)?.label ?? 'Event';

const timeText = (i: { allDay: boolean; startTime?: string | null; endTime?: string | null }) =>
  i.allDay ? 'All day' : `${i.startTime ?? ''}${i.endTime ? `–${i.endTime}` : ''}`;

const prettyDate = (k: string) =>
  new Date(`${k}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

/** Monday-first grid of 5–6 weeks covering the month. */
function monthGrid(y: number, m0: number) {
  const first = new Date(y, m0, 1);
  const lead = (first.getDay() + 6) % 7;
  const start = new Date(y, m0, 1 - lead);
  const days = new Date(y, m0 + 1, 0).getDate();
  const cells = Math.ceil((lead + days) / 7) * 7;
  return Array.from({ length: cells }, (_, i) => {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    return { key: key(d.getFullYear(), d.getMonth(), d.getDate()), day: d.getDate(), inMonth: d.getMonth() === m0, weekend: d.getDay() === 0 || d.getDay() === 6 };
  });
}

// ─── Event form ──────────────────────────────────────────────────────────────

const emptyForm = (date: string): EventInput => ({
  title: '', description: '', category: 'COMPANY', startDate: date, endDate: date,
  allDay: true, startTime: '10:00', endTime: '11:00', venue: '', departmentIds: [], locationIds: [], notify: true,
});

function EventFormModal({ open, onClose, initial, editId }: { open: boolean; onClose: () => void; initial: EventInput; editId?: string }) {
  const [form, setForm] = useState<EventInput>(initial);
  const save = useSaveOrgEvent();
  const { data: depts } = useDepartments();
  const { data: locs } = useLocations();
  const set = <K extends keyof EventInput>(k: K, v: EventInput[K]) => setForm(f => ({ ...f, [k]: v }));
  const toggleIn = (k: 'departmentIds' | 'locationIds', id: string) =>
    setForm(f => ({ ...f, [k]: f[k].includes(id) ? f[k].filter(x => x !== id) : [...f[k], id] }));

  const submit = () =>
    save.mutate({ ...form, id: editId, endDate: form.endDate || form.startDate }, {
      onSuccess: r => {
        addToast(`${editId ? 'Event updated' : 'Event added'}${r.notified ? ` — ${r.notified} people notified` : ''}`, 'success');
        onClose();
      },
    });

  const activeDepts = (depts?.data ?? []).filter((d: any) => d.isActive !== false);
  const activeLocs = (locs?.data ?? []).filter((l: any) => l.isActive !== false);

  return (
    <Modal open={open} onClose={onClose} size="lg" icon={<CalendarPlus size={16} />}
      title={editId ? 'Edit event' : 'Add an event to the calendar'}
      footer={<>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button loading={save.isPending} disabled={!form.title.trim() || !form.startDate} onClick={submit}>{editId ? 'Save changes' : 'Add event'}</Button>
      </>}>
      <div className="space-y-3">
        {save.isError && <FormError>{errText(save.error, 'Could not save the event.')}</FormError>}
        <Field label="Title" required>
          <Input autoFocus value={form.title} maxLength={120} placeholder="Quarterly town hall" onChange={e => set('title', e.target.value)} />
        </Field>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Type">
            <Select value={form.category} onChange={e => set('category', e.target.value as EventCategory)}>
              {CATEGORIES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
            </Select>
          </Field>
          <Field label="Venue / link">
            <Input value={form.venue ?? ''} placeholder="Main hall, or a meeting link" onChange={e => set('venue', e.target.value)} />
          </Field>
          <Field label="Starts" required>
            <Input type="date" value={form.startDate} onChange={e => setForm(f => ({ ...f, startDate: e.target.value, endDate: !f.endDate || f.endDate < e.target.value ? e.target.value : f.endDate }))} />
          </Field>
          <Field label="Ends">
            <Input type="date" value={form.endDate ?? ''} min={form.startDate} onChange={e => set('endDate', e.target.value)} />
          </Field>
        </div>
        <Toggle checked={form.allDay} onChange={v => set('allDay', v)} label="All day" />
        {!form.allDay && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Start time" required><Input type="time" value={form.startTime ?? ''} onChange={e => set('startTime', e.target.value)} /></Field>
            <Field label="End time"><Input type="time" value={form.endTime ?? ''} onChange={e => set('endTime', e.target.value)} /></Field>
          </div>
        )}
        <Field label="Details">
          <Textarea rows={3} value={form.description ?? ''} onChange={e => set('description', e.target.value)} placeholder="Agenda, what to bring, who to contact…" />
        </Field>

        <div>
          <p className="text-xs font-semibold text-fg-muted mb-1.5">Who is it for?</p>
          <p className="text-xs text-fg-subtle mb-2">Leave both lists empty for everyone. Otherwise only people in the ticked departments / locations see it.</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="rounded-lg border border-line-subtle p-2 max-h-36 overflow-auto">
              <p className="text-[11px] uppercase tracking-wide text-fg-subtle mb-1">Departments</p>
              {activeDepts.length === 0 && <p className="text-xs text-fg-subtle">No departments yet.</p>}
              {activeDepts.map((d: any) => (
                <Checkbox key={d.id} label={d.name} checked={form.departmentIds.includes(d.id)} onChange={() => toggleIn('departmentIds', d.id)} />
              ))}
            </div>
            <div className="rounded-lg border border-line-subtle p-2 max-h-36 overflow-auto">
              <p className="text-[11px] uppercase tracking-wide text-fg-subtle mb-1">Locations</p>
              {activeLocs.length === 0 && <p className="text-xs text-fg-subtle">No locations yet.</p>}
              {activeLocs.map((l: any) => (
                <Checkbox key={l.id} label={l.name} checked={form.locationIds.includes(l.id)} onChange={() => toggleIn('locationIds', l.id)} />
              ))}
            </div>
          </div>
        </div>
        <Toggle checked={form.notify} onChange={v => set('notify', v)} label={editId ? 'Notify people about the change' : 'Notify people'} hint="Sends an in-app notification to everyone who can see the event." />
      </div>
    </Modal>
  );
}

// ─── Holiday form ────────────────────────────────────────────────────────────

function HolidayModal({ open, onClose, date, holiday }: { open: boolean; onClose: () => void; date: string; holiday?: FeedItem }) {
  const [name, setName] = useState(holiday?.title ?? '');
  const [day, setDay] = useState(holiday?.start ?? date);
  const [optional, setOptional] = useState(!!holiday?.subtitle?.includes('Optional'));
  const save = useSaveHoliday();
  const del = useDeleteHoliday();
  const qc = useQueryClient();
  // The holiday PUT replaces locationIds, and the feed doesn't carry them, so a
  // location-limited holiday is edited in HR Settings where its locations are shown.
  const locLimited = !!holiday?.subtitle?.includes('location');
  const done = (msg: string) => { qc.invalidateQueries({ queryKey: ['org-calendar'] }); addToast(msg, 'success'); onClose(); };

  return (
    <Modal open={open} onClose={onClose} size="sm" icon={<PartyPopper size={16} />}
      title={holiday ? 'Edit holiday' : 'Add a holiday'}
      subtitle="Holidays also count in attendance and payroll."
      footer={<>
        {holiday && (
          <Button variant="danger" icon={<Trash2 size={13} />} loading={del.isPending} className="mr-auto"
            onClick={() => del.mutate(holiday.id, { onSuccess: () => done('Holiday removed') })}>Delete</Button>
        )}
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button loading={save.isPending} disabled={!name.trim() || locLimited} onClick={() =>
          save.mutate({ id: holiday?.id, date: day, name: name.trim(), isOptional: optional }, { onSuccess: () => done(holiday ? 'Holiday updated' : 'Holiday added') })}>
          Save
        </Button>
      </>}>
      <div className="space-y-3">
        {(save.isError || del.isError) && <FormError>{errText(save.error || del.error, 'Could not save the holiday.')}</FormError>}
        <Field label="Name" required><Input autoFocus value={name} maxLength={80} placeholder="Diwali" onChange={e => setName(e.target.value)} /></Field>
        <Field label="Date" required><Input type="date" value={day} onChange={e => setDay(e.target.value)} /></Field>
        <Checkbox label="Optional holiday (people may choose to work)" checked={optional} onChange={e => setOptional(e.target.checked)} />
        {locLimited && (
          <p className="text-xs text-fg-subtle">This holiday applies to some locations only. Edit it in HR Settings → Attendance → Holidays, where its locations are shown.</p>
        )}
      </div>
    </Modal>
  );
}

// ─── Event details ───────────────────────────────────────────────────────────

function EventDetails({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: (e: EventInput & { id: string }) => void }) {
  const { data: e, isLoading, error } = useOrgEvent(id);
  const del = useDeleteOrgEvent();
  const [confirm, setConfirm] = useState(false);
  const audience = e && (e.departments?.length || e.locations?.length)
    ? [...(e.departments ?? []), ...(e.locations ?? [])].map(x => x.name).join(', ')
    : 'Everyone';

  return (
    <Modal open onClose={onClose} title={e?.title ?? 'Event'} subtitle={e ? categoryLabel(e.category) : undefined} icon={<CalendarPlus size={16} />}
      footer={e?.canManage ? (
        confirm ? <>
          <span className="text-sm text-fg-muted mr-auto">Delete this event for everyone?</span>
          <Button variant="secondary" onClick={() => setConfirm(false)}>Keep</Button>
          <Button variant="danger" loading={del.isPending} onClick={() => del.mutate(id, { onSuccess: () => { addToast('Event deleted', 'success'); onClose(); } })}>Delete</Button>
        </> : <>
          <Button variant="secondary" icon={<Trash2 size={13} />} className="mr-auto" onClick={() => setConfirm(true)}>Delete</Button>
          <Button variant="secondary" onClick={onClose}>Close</Button>
          <Button icon={<Pencil size={13} />} onClick={() => e && onEdit({
            id: e.id, title: e.title, description: e.description, category: e.category, startDate: e.startDate, endDate: e.endDate,
            allDay: e.allDay, startTime: e.startTime ?? '10:00', endTime: e.endTime ?? '', venue: e.venue, departmentIds: e.departmentIds, locationIds: e.locationIds, notify: false,
          })}>Edit</Button>
        </>
      ) : <Button variant="secondary" onClick={onClose}>Close</Button>}>
      {isLoading ? <SkeletonTable rows={3} /> : error ? <Alert tone="warning" title="Can't open this event">{errText(error, 'It may have been deleted.')}</Alert> : e && (
        <div className="space-y-3 text-sm">
          <p className="flex items-center gap-2"><Clock size={14} className="text-fg-subtle" />
            {e.startDate === e.endDate ? prettyDate(e.startDate) : `${prettyDate(e.startDate)} → ${prettyDate(e.endDate)}`} · {timeText(e)}</p>
          {e.venue && <p className="flex items-center gap-2"><MapPin size={14} className="text-fg-subtle" />{e.venue}</p>}
          <p className="flex items-center gap-2"><Users2 size={14} className="text-fg-subtle" />For: {audience}</p>
          {e.description && <p className="whitespace-pre-wrap text-fg-muted border-t border-line-subtle pt-3">{e.description}</p>}
          {e.createdByName && <p className="text-xs text-fg-subtle">Added by {e.createdByName}</p>}
        </div>
      )}
    </Modal>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function OrgCalendarPage() {
  const now = new Date();
  const [ym, setYm] = useState({ y: now.getFullYear(), m: now.getMonth() });
  const [selected, setSelected] = useState(todayKey());
  const [hidden, setHidden] = useState<Set<FeedKind>>(new Set());
  const [openEvent, setOpenEvent] = useState<string | null>(null);
  const [eventForm, setEventForm] = useState<{ initial: EventInput; id?: string } | null>(null);
  const [holidayForm, setHolidayForm] = useState<{ date: string; holiday?: FeedItem } | null>(null);

  const cells = useMemo(() => monthGrid(ym.y, ym.m), [ym]);
  const from = cells[0].key;
  const to = cells[cells.length - 1].key;
  const { data, isLoading, error } = useCalendarFeed(from, to);

  const visible = (data?.items ?? []).filter(i => !hidden.has(i.kind));
  const byDay = useMemo(() => {
    const map = new Map<string, FeedItem[]>();
    for (const i of visible) {
      for (let d = new Date(`${i.start}T00:00:00Z`); d <= new Date(`${i.end}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
        const k = d.toISOString().slice(0, 10);
        if (k < from || k > to) continue;
        (map.get(k) ?? map.set(k, []).get(k)!).push(i);
      }
    }
    return map;
  }, [visible, from, to]);

  const kinds: FeedKind[] = ['HOLIDAY', 'EVENT', 'LEAVE', 'ANNIVERSARY', ...(data?.showsBirthdays ? ['BIRTHDAY' as FeedKind] : [])];
  const monthName = new Date(ym.y, ym.m, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const shift = (n: number) => setYm(({ y, m }) => { const d = new Date(y, m + n, 1); return { y: d.getFullYear(), m: d.getMonth() }; });
  const today = todayKey();
  const dayItems = byDay.get(selected) ?? [];
  const upcoming = visible.filter(i => i.end >= today && (i.kind === 'EVENT' || i.kind === 'HOLIDAY')).slice(0, 8);

  const openItem = (i: FeedItem) => {
    if (i.kind === 'EVENT') setOpenEvent(i.id);
    else if (i.kind === 'HOLIDAY' && data?.canManageHolidays) setHolidayForm({ date: i.start, holiday: i });
  };

  return (
    <div className="flex flex-col h-full">
      <PageHeader
        title="Calendar"
        subtitle="Holidays, company events, who's away and work anniversaries for your organization."
        actions={<div className="flex gap-2">
          {data?.canManageHolidays && <Button variant="secondary" icon={<PartyPopper size={13} />} onClick={() => setHolidayForm({ date: selected })}>Add holiday</Button>}
          {data?.canManageEvents && <Button icon={<Plus size={13} />} onClick={() => setEventForm({ initial: emptyForm(selected) })}>Add event</Button>}
        </div>}
      />
      <div className="flex-1 overflow-auto">
        <PageBody width="full">
          {error ? (
            <Alert tone="warning" title="The calendar isn't available">{errText(error, 'Could not load the calendar.')}</Alert>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-[1fr_320px] gap-4">
              <Card padding="none" className="overflow-hidden">
                <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-line-subtle flex-wrap">
                  <div className="flex items-center gap-1">
                    <Button size="xs" variant="secondary" aria-label="Previous month" onClick={() => shift(-1)}><ChevronLeft size={14} /></Button>
                    <Button size="xs" variant="secondary" aria-label="Next month" onClick={() => shift(1)}><ChevronRight size={14} /></Button>
                    <Button size="xs" variant="secondary" onClick={() => { setYm({ y: now.getFullYear(), m: now.getMonth() }); setSelected(today); }}>Today</Button>
                    <h2 className="ml-2 text-sm font-semibold">{monthName}</h2>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {kinds.map(k => (
                      <button key={k} type="button" aria-pressed={!hidden.has(k)}
                        onClick={() => setHidden(h => { const n = new Set(h); n.has(k) ? n.delete(k) : n.add(k); return n; })}
                        className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] border transition ${hidden.has(k) ? 'border-line-subtle text-fg-subtle opacity-60' : 'border-line text-fg'}`}>
                        <span className={`w-2 h-2 rounded-full ${KIND[k].dot}`} />{KIND[k].label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-7 text-[11px] font-semibold text-fg-subtle uppercase tracking-wide border-b border-line-subtle">
                  {WEEKDAYS.map(w => <div key={w} className="px-2 py-1.5">{w}</div>)}
                </div>
                {isLoading ? <div className="p-4"><SkeletonTable rows={5} /></div> : (
                  <div className="grid grid-cols-7">
                    {cells.map(c => {
                      const items = byDay.get(c.key) ?? [];
                      const isSel = c.key === selected;
                      return (
                        <div key={c.key} role="button" tabIndex={0} aria-label={`${c.key}, ${items.length} item${items.length === 1 ? '' : 's'}`}
                          onClick={() => setSelected(c.key)} onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && setSelected(c.key)}
                          className={`min-h-[96px] border-b border-r border-line-subtle p-1.5 text-left cursor-pointer transition-colors
                            ${c.inMonth ? '' : 'opacity-45'} ${c.weekend ? 'bg-surface-muted/40' : ''} ${isSel ? 'ring-2 ring-inset ring-accent' : 'hover:bg-surface-hover'}`}>
                          <div className={`text-xs mb-1 w-6 h-6 grid place-items-center rounded-full ${c.key === today ? 'bg-accent text-accent-fg font-semibold' : 'text-fg-muted'}`}>{c.day}</div>
                          <div className="space-y-0.5">
                            {items.slice(0, 3).map(i => (
                              <div key={i.id + c.key} title={i.title}
                                onClick={ev => { if (i.kind === 'EVENT' || (i.kind === 'HOLIDAY' && data?.canManageHolidays)) { ev.stopPropagation(); setSelected(c.key); openItem(i); } }}
                                className={`truncate rounded px-1 py-px text-[11px] leading-4 ${KIND[i.kind].chip}`}>
                                {i.kind === 'EVENT' && !i.allDay && i.start === c.key ? `${i.startTime} ` : ''}{i.title}
                              </div>
                            ))}
                            {items.length > 3 && <div className="text-[11px] text-fg-subtle px-1">+{items.length - 3} more</div>}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </Card>

              <div className="space-y-4">
                <Card>
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-sm font-semibold">{prettyDate(selected)}</h3>
                    {data?.canManageEvents && (
                      <Button size="xs" variant="secondary" icon={<Plus size={12} />} onClick={() => setEventForm({ initial: emptyForm(selected) })}>Event</Button>
                    )}
                  </div>
                  {dayItems.length === 0 ? <p className="text-sm text-fg-subtle">Nothing on this day.</p> : (
                    <ul className="space-y-1.5">
                      {dayItems.map(i => {
                        const clickable = i.kind === 'EVENT' || (i.kind === 'HOLIDAY' && data?.canManageHolidays);
                        return (
                          <li key={i.id}>
                            <button type="button" disabled={!clickable} onClick={() => openItem(i)}
                              className={`w-full text-left rounded-lg px-2.5 py-2 border border-line-subtle ${clickable ? 'hover:bg-surface-hover' : 'cursor-default'}`}>
                              <div className="flex items-center gap-2">
                                <span className={`w-2 h-2 rounded-full shrink-0 ${KIND[i.kind].dot}`} />
                                <span className="text-sm font-medium truncate">{i.title}</span>
                              </div>
                              <div className="text-xs text-fg-subtle mt-0.5 pl-4">
                                {i.kind === 'EVENT' ? `${categoryLabel(i.category)} · ${timeText(i)}${i.subtitle ? ` · ${i.subtitle}` : ''}` : (i.subtitle || KIND[i.kind].label)}
                                {i.start !== i.end && ` · ${i.start} → ${i.end}`}
                              </div>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </Card>

                <Card>
                  <h3 className="text-sm font-semibold mb-2">Coming up</h3>
                  {upcoming.length === 0 ? (
                    <EmptyState icon={<CalendarPlus size={18} />} title="Nothing planned" description={data?.canManageEvents ? 'Add holidays and company events so everyone can plan around them.' : 'HR hasn’t added anything for this period yet.'} />
                  ) : (
                    <ul className="space-y-2">
                      {upcoming.map(i => (
                        <li key={i.id} className="flex items-start gap-2">
                          <Badge variant={i.kind === 'HOLIDAY' ? 'red' : 'indigo'} size="sm">{i.start.slice(5).replace('-', '/')}</Badge>
                          <button type="button" className="text-sm text-left hover:underline disabled:no-underline disabled:cursor-default"
                            disabled={i.kind !== 'EVENT' && !data?.canManageHolidays}
                            onClick={() => { setSelected(i.start); openItem(i); }}>{i.title}</button>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
              </div>
            </div>
          )}
        </PageBody>
      </div>

      {openEvent && (
        <EventDetails id={openEvent} onClose={() => setOpenEvent(null)}
          onEdit={({ id, ...initial }) => { setOpenEvent(null); setEventForm({ id, initial }); }} />
      )}
      {eventForm && (
        <EventFormModal key={eventForm.id ?? 'new'} open initial={eventForm.initial} editId={eventForm.id} onClose={() => setEventForm(null)} />
      )}
      {holidayForm && (
        <HolidayModal key={holidayForm.holiday?.id ?? 'new'} open date={holidayForm.date} holiday={holidayForm.holiday} onClose={() => setHolidayForm(null)} />
      )}
    </div>
  );
}
