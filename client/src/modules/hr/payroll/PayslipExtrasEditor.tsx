/**
 * The Fields tab's "your own fields and sections" editor.
 *
 * HR adds whatever their office prints on a payslip that the built-in
 * fields don't cover: a grade, the shift, the reporting manager, a leave
 * balance box, a note about the leave policy. Each value is either the same
 * text for everyone, a detail already held for the employee, or typed in
 * per employee here.
 */
import { useState } from 'react';
import { Plus, Trash2, ArrowUp, ArrowDown, Users } from 'lucide-react';
import { Button, IconButton, Input, Textarea, Select, Label } from '../../../shared/components';
import { useEmployees } from '../../../api/people';
import { useDebounce } from '../../../hooks/useDebounce';
import type { ExtraItem, ExtraSection, TemplateExtras, ExtrasMeta, ExtraSource } from '../../../api/payslipTemplates';

const newId = () => Math.random().toString(36).slice(2, 10);
const move = <T,>(list: T[], i: number, by: number): T[] => {
  const j = i + by;
  if (j < 0 || j >= list.length) return list;
  const out = list.slice();
  [out[i], out[j]] = [out[j], out[i]];
  return out;
};

const SOURCES: { value: ExtraSource; label: string }[] = [
  { value: 'TEXT', label: 'Same text for everyone' },
  { value: 'EMPLOYEE', label: 'From the employee record' },
  { value: 'PER_EMPLOYEE', label: 'Different for each employee' },
];

/** One-click starting points. */
const FIELD_PRESETS: { label: string; make: () => ExtraItem }[] = [
  { label: 'Reporting manager', make: () => ({ id: newId(), label: 'Reporting manager', source: 'EMPLOYEE', attr: 'manager' }) },
  { label: 'Grade', make: () => ({ id: newId(), label: 'Grade', source: 'PER_EMPLOYEE', values: {} }) },
  { label: 'Shift', make: () => ({ id: newId(), label: 'Shift', source: 'PER_EMPLOYEE', values: {} }) },
  { label: 'Employment type', make: () => ({ id: newId(), label: 'Employment type', source: 'EMPLOYEE', attr: 'employmentType' }) },
];
const SECTION_PRESETS: { label: string; make: () => ExtraSection }[] = [
  {
    label: 'Leave balance', make: () => ({
      id: newId(), title: 'Leave balance', position: 'AFTER_TABLES', text: '',
      items: ['Casual leave', 'Sick leave', 'Earned leave'].map(l => ({ id: newId(), label: l, source: 'PER_EMPLOYEE' as const, values: {} })),
    }),
  },
  { label: 'Notes', make: () => ({ id: newId(), title: 'Notes', position: 'BEFORE_SIGNATURE', text: '', items: [] }) },
  {
    label: 'Payment details', make: () => ({
      id: newId(), title: 'Payment details', position: 'AFTER_TABLES', text: '',
      items: [{ id: newId(), label: 'Payment mode', source: 'TEXT', value: 'Bank transfer' }, { id: newId(), label: 'Paid on', source: 'EMPLOYEE', attr: 'paidOn' }],
    }),
  },
];

export function PayslipExtrasEditor({ value, onChange, meta }: { value: TemplateExtras; onChange: (v: TemplateExtras) => void; meta: ExtrasMeta }) {
  const { fields, sections } = value;
  const setFields = (f: ExtraItem[]) => onChange({ ...value, fields: f });
  const setSections = (s: ExtraSection[]) => onChange({ ...value, sections: s });
  const setSection = (i: number, patch: Partial<ExtraSection>) => setSections(sections.map((s, k) => (k === i ? { ...s, ...patch } : s)));

  return (
    <div className="space-y-5">
      <div>
        <div className="flex items-center justify-between gap-2 mb-1">
          <Label>Your own fields</Label>
          <span className="text-[11px] text-fg-subtle">{fields.length}/{meta.limits.fields}</span>
        </div>
        <p className="text-xs text-fg-subtle mb-2">Printed with the employee details. A field with nothing to show for someone is left off their payslip.</p>
        <ItemList items={fields} onChange={setFields} meta={meta} />
        <div className="flex flex-wrap items-center gap-1.5 mt-2">
          <Button size="xs" variant="secondary" icon={<Plus size={12} />} disabled={fields.length >= meta.limits.fields}
            onClick={() => setFields([...fields, { id: newId(), label: '', source: 'TEXT', value: '' }])}>Add field</Button>
          {FIELD_PRESETS.filter(p => !fields.some(f => f.label === p.label)).map(p => (
            <Button key={p.label} size="xs" variant="ghost" disabled={fields.length >= meta.limits.fields} onClick={() => setFields([...fields, p.make()])}>+ {p.label}</Button>
          ))}
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between gap-2 mb-1">
          <Label>Your own sections</Label>
          <span className="text-[11px] text-fg-subtle">{sections.length}/{meta.limits.sections}</span>
        </div>
        <p className="text-xs text-fg-subtle mb-2">A titled box with a note and/or rows of details, e.g. a leave balance or your office's payment notes.</p>
        <div className="space-y-3">
          {sections.map((s, i) => (
            <div key={s.id} className="rounded-lg border border-line-subtle p-3 space-y-2">
              <div className="flex items-start gap-2">
                <Input className="flex-1" value={s.title} maxLength={meta.limits.title} placeholder="Section title, e.g. Leave balance" onChange={e => setSection(i, { title: e.target.value })} aria-label="Section title" />
                <IconButton label="Move up" icon={<ArrowUp size={13} />} disabled={i === 0} onClick={() => setSections(move(sections, i, -1))} />
                <IconButton label="Move down" icon={<ArrowDown size={13} />} disabled={i === sections.length - 1} onClick={() => setSections(move(sections, i, 1))} />
                <IconButton label="Remove section" tone="danger" icon={<Trash2 size={13} />} onClick={() => setSections(sections.filter((_, k) => k !== i))} />
              </div>
              <Select selectSize="sm" value={s.position} onChange={e => setSection(i, { position: e.target.value as ExtraSection['position'] })} options={meta.positions.map(p => ({ value: p.key, label: p.label }))} aria-label="Where it prints" />
              <Textarea rows={2} value={s.text ?? ''} maxLength={meta.limits.text} placeholder="Optional note, e.g. Leave encashment is paid in March." onChange={e => setSection(i, { text: e.target.value })} aria-label="Section note" />
              <ItemList items={s.items} onChange={items => setSection(i, { items })} meta={meta} compact />
              <Button size="xs" variant="ghost" icon={<Plus size={12} />} disabled={s.items.length >= meta.limits.itemsPerSection}
                onClick={() => setSection(i, { items: [...s.items, { id: newId(), label: '', source: 'TEXT', value: '' }] })}>Add row</Button>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 mt-2">
          <Button size="xs" variant="secondary" icon={<Plus size={12} />} disabled={sections.length >= meta.limits.sections}
            onClick={() => setSections([...sections, { id: newId(), title: '', position: 'BEFORE_SIGNATURE', text: '', items: [] }])}>Add section</Button>
          {SECTION_PRESETS.filter(p => !sections.some(s => s.title === p.label)).map(p => (
            <Button key={p.label} size="xs" variant="ghost" disabled={sections.length >= meta.limits.sections} onClick={() => setSections([...sections, p.make()])}>+ {p.label}</Button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Rows of label + where the value comes from. */
function ItemList({ items, onChange, meta, compact }: { items: ExtraItem[]; onChange: (v: ExtraItem[]) => void; meta: ExtrasMeta; compact?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  const set = (i: number, patch: Partial<ExtraItem>) => onChange(items.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  if (!items.length) return compact ? null : <p className="text-xs text-fg-subtle italic">No fields yet.</p>;
  const attrOptions = [
    { value: '', label: 'Choose a detail…' },
    ...meta.attributes.map(a => ({ value: a.key, label: `${a.group === 'Payslip' ? 'Payslip · ' : ''}${a.label}` })),
  ];
  return (
    <div className="space-y-2">
      {items.map((it, i) => {
        const filled = Object.values(it.values ?? {}).filter(v => v.trim()).length;
        return (
          <div key={it.id} className="rounded-md bg-surface-sunken/60 p-2 space-y-1.5">
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-1.5 items-center">
              <Input inputSize="sm" value={it.label} maxLength={meta.limits.label} placeholder="Label, e.g. Grade" onChange={e => set(i, { label: e.target.value })} aria-label="Label" />
              <Select selectSize="sm" value={it.source} options={SOURCES} aria-label="Value comes from"
                onChange={e => set(i, { source: e.target.value as ExtraSource })} />
              <div className="flex items-center">
                <IconButton label="Move up" icon={<ArrowUp size={12} />} disabled={i === 0} onClick={() => onChange(move(items, i, -1))} />
                <IconButton label="Move down" icon={<ArrowDown size={12} />} disabled={i === items.length - 1} onClick={() => onChange(move(items, i, 1))} />
                <IconButton label="Remove" tone="danger" icon={<Trash2 size={12} />} onClick={() => onChange(items.filter((_, k) => k !== i))} />
              </div>
            </div>
            {it.source === 'TEXT' && (
              <Input inputSize="sm" value={it.value ?? ''} maxLength={meta.limits.value} placeholder="Text printed on every payslip" onChange={e => set(i, { value: e.target.value })} aria-label="Text" />
            )}
            {it.source === 'EMPLOYEE' && (
              <Select selectSize="sm" value={it.attr ?? ''} options={attrOptions} onChange={e => set(i, { attr: e.target.value || null })} aria-label="Employee detail" />
            )}
            {it.source === 'PER_EMPLOYEE' && (
              <>
                <Button size="xs" variant="secondary" icon={<Users size={12} />} onClick={() => setOpen(open === it.id ? null : it.id)}>
                  {open === it.id ? 'Hide employees' : `Enter values · ${filled} set`}
                </Button>
                {open === it.id && <PerEmployeeValues values={it.values ?? {}} max={meta.limits.value} onChange={values => set(i, { values })} />}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** One input per employee, searchable. Keyed by the employee's login id, which is what a payslip carries. */
function PerEmployeeValues({ values, onChange, max }: { values: Record<string, string>; onChange: (v: Record<string, string>) => void; max: number }) {
  const [search, setSearch] = useState('');
  const q = useDebounce(search, 300);
  const { data, isLoading } = useEmployees({ search: q || undefined, limit: '100' });
  const people = (data?.data ?? []).filter(e => e.userId);
  return (
    <div className="rounded-md border border-line-subtle bg-surface p-2 space-y-1.5">
      <Input inputSize="sm" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search employees…" aria-label="Search employees" />
      <div className="max-h-56 overflow-auto space-y-1 pr-1">
        {isLoading ? <p className="text-xs text-fg-subtle p-1">Loading…</p> : people.length === 0 ? <p className="text-xs text-fg-subtle p-1">No employees with a login match.</p> : people.map(e => (
          <div key={e.id} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2 items-center">
            <span className="text-xs text-fg truncate" title={e.displayName}>{e.displayName} <span className="text-fg-subtle">· {e.employeeCode}</span></span>
            <Input inputSize="sm" value={values[e.userId!] ?? ''} maxLength={max} placeholder="—"
              onChange={ev => onChange({ ...values, [e.userId!]: ev.target.value })} aria-label={`Value for ${e.displayName}`} />
          </div>
        ))}
      </div>
      {(data?.pagination?.total ?? 0) > 100 && <p className="text-[11px] text-fg-subtle">Showing the first 100 — search to find others.</p>}
    </div>
  );
}
