import { useEffect, useMemo, useState } from 'react';
import { Pencil } from 'lucide-react';
import {
  Modal, Button, Tabs, Field, Input, Select, FormGrid, FormError, SearchableSelect, Alert,
} from '../../shared/components';
import { DesignationSelect } from './DesignationSelect';
import {
  useUpdateEmployee, useDepartments, useLocations, useEmployees, type Employee,
} from '../../api/people';

/**
 * HR's edit screen for one employee: job (transfer, promotion, manager
 * change), personal details, and bank / statutory IDs.
 *
 * Only fields that actually changed are sent. Two reasons: the server logs
 * job changes with before/after values for the History tab, and masked
 * values ('••••1234') must never be written back over the real ones.
 */

type Tab = 'job' | 'personal' | 'bank';

const EMPLOYMENT_TYPES = ['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN', 'CONSULTANT', 'TEMPORARY'];
const WORK_MODES = ['ONSITE', 'HYBRID', 'REMOTE'];
const STATUSES_EDITABLE = ['PROBATION', 'ACTIVE', 'ON_LEAVE', 'SUSPENDED'];
const label = (s: string) => s.replace(/_/g, ' ').toLowerCase().replace(/^./, c => c.toUpperCase());
const day = (v?: string | null) => (v ? v.slice(0, 10) : '');

const FIELDS = [
  'firstName', 'lastName', 'workEmail', 'personalEmail', 'phone', 'alternatePhone', 'dateOfBirth', 'gender',
  'maritalStatus', 'bloodGroup', 'addressLine1', 'addressLine2', 'city', 'state', 'country', 'postalCode',
  'designation', 'departmentId', 'locationId', 'managerId', 'dottedLineManagerId', 'costCenter', 'workMode',
  'employmentType', 'employmentStatus', 'joiningDate', 'probationEndDate',
  'bankAccountName', 'bankAccountNumber', 'bankName', 'bankIfsc', 'taxId', 'nationalId', 'socialSecurityId',
] as const;
type FormKey = typeof FIELDS[number];
type Form = Record<FormKey, string>;
const DATE_FIELDS = new Set<FormKey>(['dateOfBirth', 'joiningDate', 'probationEndDate']);
const isMasked = (v: string) => v.includes('•') || v.includes('*');

function toForm(e: Employee): Form {
  const out = {} as Form;
  for (const k of FIELDS) {
    const v = (e as any)[k];
    out[k] = DATE_FIELDS.has(k) ? day(v) : v == null ? '' : String(v);
  }
  return out;
}

export function EmployeeEditModal({ employee, open, onClose }: { employee: Employee | null; open: boolean; onClose: () => void }) {
  const update = useUpdateEmployee();
  const { data: departments } = useDepartments();
  const { data: locations } = useLocations();
  const { data: people } = useEmployees({ limit: '500' });
  const [tab, setTab] = useState<Tab>('job');
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open && employee) { setForm(toForm(employee)); setError(''); setTab('job'); }
  }, [open, employee]);

  const original = useMemo(() => (employee ? toForm(employee) : null), [employee]);
  const changed = useMemo(() => {
    if (!form || !original) return {} as Partial<Record<FormKey, string | null>>;
    const out: Partial<Record<FormKey, string | null>> = {};
    for (const k of FIELDS) {
      if (form[k] === original[k]) continue;
      if (isMasked(form[k])) continue; // never write a masked value back
      out[k] = form[k].trim() === '' ? null : form[k].trim();
    }
    return out;
  }, [form, original]);

  if (!employee || !form) return null;
  const set = (k: FormKey) => (v: string) => setForm(f => (f ? { ...f, [k]: v } : f));
  const inp = (k: FormKey, type = 'text', placeholder?: string) => (
    <Input type={type} value={form[k]} placeholder={placeholder} onChange={e => set(k)(e.target.value)} />
  );
  const managerOptions = (people?.data ?? [])
    .filter(p => p.id !== employee.id && p.employmentStatus !== 'EXITED')
    .map(p => ({ value: p.id, label: `${p.displayName}${p.designation ? ` · ${p.designation}` : ''}` }));
  const count = Object.keys(changed).length;
  const exited = employee.employmentStatus === 'EXITED' || employee.employmentStatus === 'NOTICE_PERIOD';

  const save = () => {
    setError('');
    if (!count) { onClose(); return; }
    if (changed.firstName === null) { setError('First name is required'); setTab('personal'); return; }
    if (changed.joiningDate === null) { setError('Joining date is required'); setTab('job'); return; }
    update.mutate({ id: employee.id, ...(changed as any) }, {
      onSuccess: onClose,
      onError: (err: any) => setError(err?.response?.data?.error || 'Could not save those changes.'),
    });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Edit ${employee.displayName}`}
      subtitle={employee.employeeCode}
      icon={<Pencil size={16} />}
      size="xl"
      footer={
        <>
          <span className="mr-auto text-[12px] text-fg-subtle">{count ? `${count} change${count === 1 ? '' : 's'}` : 'No changes yet'}</span>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={save} loading={update.isPending} disabled={!count}>Save changes</Button>
        </>
      }
    >
      <div className="space-y-4">
        <Tabs<Tab>
          value={tab}
          onChange={setTab}
          items={[
            { key: 'job', label: 'Job' },
            { key: 'personal', label: 'Personal' },
            { key: 'bank', label: 'Bank & statutory' },
          ]}
        />
        {error && <FormError>{error}</FormError>}

        {tab === 'job' && (
          <>
            <p className="text-[12px] text-fg-muted">
              Transfers, promotions and manager changes are saved to this person's History with the old and new values.
            </p>
            <FormGrid cols={2}>
              <Field label="Designation">
                <DesignationSelect value={form.designation} onChange={set('designation')} />
              </Field>
              <Field label="Department">
                <Select value={form.departmentId} onChange={e => set('departmentId')(e.target.value)}>
                  <option value="">—</option>
                  {(departments?.data ?? []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                </Select>
              </Field>
              <Field label="Reports to">
                <SearchableSelect value={form.managerId} onChange={set('managerId')} options={managerOptions} placeholder="— no manager —" />
              </Field>
              <Field label="Dotted-line manager" hint="Optional second manager (projects, matrix teams)">
                <SearchableSelect value={form.dottedLineManagerId} onChange={set('dottedLineManagerId')} options={managerOptions} placeholder="— none —" />
              </Field>
              <Field label="Location">
                <Select value={form.locationId} onChange={e => set('locationId')(e.target.value)}>
                  <option value="">—</option>
                  {(locations?.data ?? []).map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                </Select>
              </Field>
              <Field label="Work mode">
                <Select value={form.workMode} onChange={e => set('workMode')(e.target.value)}>
                  {WORK_MODES.map(m => <option key={m} value={m}>{label(m)}</option>)}
                </Select>
              </Field>
              <Field label="Employment type">
                <Select value={form.employmentType} onChange={e => set('employmentType')(e.target.value)}>
                  {EMPLOYMENT_TYPES.map(t => <option key={t} value={t}>{label(t)}</option>)}
                </Select>
              </Field>
              <Field label="Status" hint={exited ? 'Use Withdraw exit on the profile to undo an exit' : 'Leaving is recorded with Record exit'}>
                <Select value={form.employmentStatus} disabled={exited} onChange={e => set('employmentStatus')(e.target.value)}>
                  {exited && <option value={form.employmentStatus}>{label(form.employmentStatus)}</option>}
                  {STATUSES_EDITABLE.map(s => <option key={s} value={s}>{label(s)}</option>)}
                </Select>
              </Field>
              <Field label="Joining date">{inp('joiningDate', 'date')}</Field>
              <Field label="Probation ends" hint="Leave empty if there is no probation">{inp('probationEndDate', 'date')}</Field>
              <Field label="Cost centre">{inp('costCenter')}</Field>
            </FormGrid>
          </>
        )}

        {tab === 'personal' && (
          <FormGrid cols={2}>
            <Field label="First name">{inp('firstName')}</Field>
            <Field label="Last name">{inp('lastName')}</Field>
            <Field label="Work email">{inp('workEmail', 'email')}</Field>
            <Field label="Personal email">{inp('personalEmail', 'email')}</Field>
            <Field label="Phone">{inp('phone', 'tel')}</Field>
            <Field label="Alternate phone">{inp('alternatePhone', 'tel')}</Field>
            <Field label="Date of birth">{inp('dateOfBirth', 'date')}</Field>
            <Field label="Gender">
              <Select value={form.gender} onChange={e => set('gender')(e.target.value)}>
                <option value="">—</option>
                {['Female', 'Male', 'Other', 'Prefer not to say'].map(g => <option key={g} value={g}>{g}</option>)}
              </Select>
            </Field>
            <Field label="Marital status">
              <Select value={form.maritalStatus} onChange={e => set('maritalStatus')(e.target.value)}>
                <option value="">—</option>
                {['Single', 'Married', 'Divorced', 'Widowed'].map(g => <option key={g} value={g}>{g}</option>)}
              </Select>
            </Field>
            <Field label="Blood group">
              <Select value={form.bloodGroup} onChange={e => set('bloodGroup')(e.target.value)}>
                <option value="">—</option>
                {['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].map(g => <option key={g} value={g}>{g}</option>)}
              </Select>
            </Field>
            <Field label="Address line 1" className="sm:col-span-2">{inp('addressLine1')}</Field>
            <Field label="Address line 2" className="sm:col-span-2">{inp('addressLine2')}</Field>
            <Field label="City">{inp('city')}</Field>
            <Field label="State">{inp('state')}</Field>
            <Field label="PIN code">{inp('postalCode')}</Field>
            <Field label="Country">{inp('country', 'text', 'India')}</Field>
          </FormGrid>
        )}

        {tab === 'bank' && (
          <>
            {FIELDS.some(k => ['taxId', 'nationalId', 'bankAccountNumber', 'socialSecurityId'].includes(k) && isMasked(form[k])) && (
              <Alert tone="info">Values shown as •••• are hidden by your role. Leave them as they are to keep the saved value, or type a new one to replace it.</Alert>
            )}
            <FormGrid cols={2}>
              <Field label="PAN" hint="e.g. ABCDE1234F">{inp('taxId', 'text', 'ABCDE1234F')}</Field>
              <Field label="Aadhaar" hint="12 digits">{inp('nationalId', 'text', '1234 5678 9012')}</Field>
              <Field label="UAN (PF)" hint="12 digits">{inp('socialSecurityId', 'text')}</Field>
              <div />
              <Field label="Account holder name">{inp('bankAccountName')}</Field>
              <Field label="Bank name">{inp('bankName')}</Field>
              <Field label="Account number">{inp('bankAccountNumber')}</Field>
              <Field label="IFSC" hint="e.g. HDFC0001234">{inp('bankIfsc', 'text', 'HDFC0001234')}</Field>
            </FormGrid>
          </>
        )}
      </div>
    </Modal>
  );
}
