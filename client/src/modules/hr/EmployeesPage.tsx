import { useState } from 'react';
import { DesignationSelect } from './DesignationSelect';
import {
  useEmployees,
  useEmployee,
  useEmployeeStats,
  useDepartments,
  useLocations,
  useCreateEmployee,
  useRecordExit,
  useOrgChart,
  useConfirmEmployee,
  useWithdrawExit,
  useEmployeeHistory,
  type Employee,
} from '../../api/people';
import { EmployeeEditModal } from './EmployeeEditModal';
import {
  PageHeader, PageBody, Toolbar, Card, PastelStatCard, Tabs, Button, Modal, Badge, StatusBadge,
  EmptyState, SearchInput, Avatar, Field, Input, Select, Textarea, FormGrid, FormError, SearchableSelect,
  SkeletonTable, SkeletonCard, type BadgeProps,
} from '../../shared/components';
import { Users, Plus, Network, LogOut, Building2, Mail, Phone, Shield, Briefcase, CalendarDays, BellRing, Layers, Pencil, BadgeCheck, Undo2, History } from 'lucide-react';
import { useFormat } from '../../hooks/useFormat';
import { useAuth } from '../../contexts/AuthContext';
import { useOrgWide } from '../../api/work';
import { EmployeeAttendanceHistory } from './attendance/EmployeeAttendanceHistory';
import { OrgTree } from './OrgTree';

/**
 * Employee directory + org chart.
 *
 * Note the masked-field handling below: the API returns bank/tax columns
 * already masked ('••••••1234') or removed entirely, depending on the caller's
 * FieldPermission rules. The client never decides what to hide — it renders
 * whatever came back. That's deliberate: a client-side hide is a suggestion,
 * and the moment someone opens devtools it stops being one.
 */

const STATUS_VARIANT: Record<string, NonNullable<BadgeProps['variant']>> = {
  ACTIVE: 'green',
  PROBATION: 'yellow',
  ON_LEAVE: 'blue',
  NOTICE_PERIOD: 'orange',
  SUSPENDED: 'red',
  EXITED: 'gray',
};

/** 11px uppercase section label used to group the profile into readable chunks. */
function ProfileSectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-[11px] font-semibold uppercase tracking-wider text-fg-subtle mb-2">{children}</p>
  );
}

/** Quiet label/value pair for profile metadata. */
function ProfileField({ label, value, mono = false }: { label: string; value?: string | null; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] text-fg-subtle">{label}</p>
      <p
        className={`text-[12.5px] text-fg truncate ${mono ? 'font-mono' : ''}`}
        title={value || undefined}
      >
        {value || '—'}
      </p>
    </div>
  );
}

// ─── Detail ───────────────────────────────────────────────────────────────────

export function EmployeeDetail({ id, onClose, canManage = false }: { id: string | null; onClose: () => void; canManage?: boolean }) {
  const { data: employee, isLoading } = useEmployee(id ?? undefined);
  const [exitOpen, setExitOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [actionError, setActionError] = useState('');
  const withdraw = useWithdrawExit();
  const fmt = useFormat();

  if (!id) return null;
  const status = employee?.employmentStatus;

  return (
    <>
      <Modal
        open={!!id && !exitOpen && !editOpen && !confirmOpen}
        onClose={onClose}
        title="Employee profile"
        subtitle={employee?.employeeCode}
        icon={<Users size={16} />}
        size="xl"
        footer={
          canManage && employee ? (
            <>
              {actionError && <span className="mr-auto text-[12px] text-danger">{actionError}</span>}
              {status === 'NOTICE_PERIOD' && (
                <Button
                  variant="secondary"
                  icon={<Undo2 size={13} />}
                  loading={withdraw.isPending}
                  onClick={() => { setActionError(''); withdraw.mutate(employee.id, { onError: (e: any) => setActionError(e?.response?.data?.error || 'Could not withdraw the exit.') }); }}
                >
                  Withdraw exit
                </Button>
              )}
              {status !== 'EXITED' && status !== 'NOTICE_PERIOD' && (
                <Button variant="secondary" icon={<LogOut size={13} />} onClick={() => setExitOpen(true)}>
                  Record exit
                </Button>
              )}
              {status === 'PROBATION' && (
                <Button variant="secondary" icon={<BadgeCheck size={13} />} onClick={() => setConfirmOpen(true)}>
                  Confirm employee
                </Button>
              )}
              <Button icon={<Pencil size={13} />} onClick={() => setEditOpen(true)}>Edit</Button>
            </>
          ) : undefined
        }
      >
        {isLoading && (
          <div className="space-y-4" aria-hidden="true">
            <div className="flex items-center gap-4">
              <div className="skeleton w-14 h-14 rounded-full" />
              <div className="space-y-2 flex-1">
                <div className="skeleton h-4 w-1/3" />
                <div className="skeleton h-3 w-1/2" />
              </div>
            </div>
            <div className="skeleton h-24 w-full" />
            <div className="skeleton h-16 w-full" />
          </div>
        )}
        {employee && (
          <div className="space-y-6 animate-fade-in">
            {/* ── Identity ── */}
            <div className="flex items-start gap-4">
              <Avatar name={employee.displayName} size="lg" />
              <div className="min-w-0 flex-1">
                <p className="text-[16px] font-semibold text-fg tracking-tight truncate" title={employee.displayName}>
                  {employee.displayName}
                </p>
                <p className="text-[12.5px] text-fg-muted mt-0.5 truncate">
                  {[employee.designation, employee.department?.name].filter(Boolean).join(' · ') || 'No designation set'}
                </p>
                <div className="flex items-center gap-1.5 flex-wrap mt-2">
                  <StatusBadge value={employee.employmentStatus} map={STATUS_VARIANT} dot />
                  <StatusBadge value={employee.employmentType} fallback="gray" size="sm" />
                  <StatusBadge value={employee.workMode} fallback="indigo" size="sm" />
                  {!employee.user && <Badge variant="orange" size="sm">No login</Badge>}
                </div>
              </div>
            </div>

            {/* ── Contact ── */}
            <div>
              <ProfileSectionTitle>Contact</ProfileSectionTitle>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3">
                <ProfileField label="Work email" value={employee.workEmail} />
                <ProfileField label="Phone" value={employee.phone} />
                <ProfileField label="Location" value={employee.location?.name} />
              </div>
            </div>

            {/* ── Employment ── */}
            <div>
              <ProfileSectionTitle>Employment</ProfileSectionTitle>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3">
                <ProfileField label="Designation" value={employee.designation} />
                <ProfileField label="Department" value={employee.department?.name} />
                <ProfileField label="Reports to" value={employee.manager?.displayName} />
                <ProfileField label="Joined" value={employee.joiningDate ? fmt.date(employee.joiningDate) : null} />
                <ProfileField
                  label={employee.confirmationDate ? 'Confirmed' : 'Probation ends'}
                  value={employee.confirmationDate ? fmt.date(employee.confirmationDate) : employee.probationEndDate ? fmt.date(employee.probationEndDate) : null}
                />
                <ProfileField label="Cost centre" value={employee.costCenter} />
                {(employee.lastWorkingDate || employee.resignationDate) && (
                  <>
                    <ProfileField label="Resigned on" value={employee.resignationDate ? fmt.date(employee.resignationDate) : null} />
                    <ProfileField label="Last working day" value={employee.lastWorkingDate ? fmt.date(employee.lastWorkingDate) : null} />
                    <ProfileField label="Exit type" value={employee.exitType ? employee.exitType.replace(/_/g, ' ').toLowerCase() : null} />
                  </>
                )}
              </div>
              {status === 'PROBATION' && employee.probationEndDate && employee.probationEndDate.slice(0, 10) < new Date().toISOString().slice(0, 10) && (
                <p className="text-[12px] text-warning mt-2">Probation ended on {fmt.date(employee.probationEndDate)} — confirm them or extend the date.</p>
              )}
            </div>

            {/* ── Personal ── */}
            {(employee.dateOfBirth || employee.gender || employee.bloodGroup || employee.personalEmail || employee.city || employee.addressLine1) && (
              <div>
                <ProfileSectionTitle>Personal</ProfileSectionTitle>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3">
                  <ProfileField label="Date of birth" value={employee.dateOfBirth ? (employee.dateOfBirth.includes('•') ? employee.dateOfBirth : fmt.date(employee.dateOfBirth)) : null} />
                  <ProfileField label="Gender" value={employee.gender} />
                  <ProfileField label="Blood group" value={employee.bloodGroup} />
                  <ProfileField label="Personal email" value={employee.personalEmail} />
                  <ProfileField label="Alternate phone" value={employee.alternatePhone} />
                  <ProfileField label="Address" value={[employee.addressLine1, employee.addressLine2, employee.city, employee.state, employee.postalCode].filter(Boolean).join(', ') || null} />
                </div>
              </div>
            )}

            {/* ── Attendance, day by day ── */}
            {employee.user?.id && (
              <div>
                <ProfileSectionTitle>Attendance history</ProfileSectionTitle>
                <EmployeeAttendanceHistory userId={employee.user.id} />
              </div>
            )}

            {/* Sensitive block. Absent fields mean the permission layer removed
                them; masked values mean it masked them. Both are correct to
                render as-is. */}
            {(employee.bankAccountNumber || employee.taxId || employee.nationalId || employee.socialSecurityId) && (
              <Card tone="sunken" padding="sm" flat>
                <div className="flex items-center gap-1.5 mb-2.5">
                  <Shield size={12} className="text-fg-subtle" />
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-fg-subtle">Sensitive details</p>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3">
                  <ProfileField label="Bank" value={employee.bankName} />
                  <ProfileField label="Account" value={employee.bankAccountNumber} mono />
                  <ProfileField label="IFSC" value={employee.bankIfsc} mono />
                  <ProfileField label="PAN" value={employee.taxId} mono />
                  <ProfileField label="Aadhaar" value={employee.nationalId} mono />
                  <ProfileField label="UAN (PF)" value={employee.socialSecurityId} mono />
                </div>
                <p className="text-[11px] text-fg-subtle mt-2.5">
                  Values shown as •••• are masked by your role's field permissions.
                </p>
              </Card>
            )}

            {!!employee.reports?.length && (
              <div>
                <ProfileSectionTitle>Direct reports ({employee.reports.length})</ProfileSectionTitle>
                <div className="flex flex-wrap gap-1.5">
                  {employee.reports.map(r => (
                    <Badge key={r.id} variant="blue">
                      {r.displayName}
                    </Badge>
                  ))}
                </div>
              </div>
            )}

            {!!employee.skills?.length && (
              <div>
                <ProfileSectionTitle>Skills</ProfileSectionTitle>
                <div className="flex flex-wrap gap-1.5">
                  {employee.skills.map(s => (
                    <Badge key={s.id} variant="teal">
                      {s.skill.name} · L{s.level}
                    </Badge>
                  ))}
                </div>
              </div>
            )}

            {!!employee.certifications?.length && (
              <div>
                <ProfileSectionTitle>Certifications</ProfileSectionTitle>
                <div className="space-y-1">
                  {employee.certifications.map(c => (
                    <div key={c.id} className="flex items-center gap-2 text-[12.5px]">
                      <Briefcase size={12} className="text-fg-subtle shrink-0" />
                      <span className="text-fg truncate" title={c.name}>{c.name}</span>
                      {c.expiresOn && (
                        <span className="text-[11px] text-fg-subtle shrink-0">expires {fmt.date(c.expiresOn)}</span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
            {canManage && <EmployeeHistory id={employee.id} />}
          </div>
        )}
      </Modal>

      <ExitModal employee={employee ?? null} open={exitOpen} onClose={() => setExitOpen(false)} />
      <EmployeeEditModal employee={employee ?? null} open={editOpen} onClose={() => setEditOpen(false)} />
      <ConfirmEmployeeModal employee={employee ?? null} open={confirmOpen} onClose={() => setConfirmOpen(false)} />
    </>
  );
}

const HISTORY_TITLE: Record<string, string> = {
  CREATED: 'Record created', JOB_CHANGE: 'Job change', CONFIRMED: 'Confirmed after probation', EXIT: 'Exit recorded',
  EXIT_WITHDRAWN: 'Exit withdrawn', EXIT_COMPLETED: 'Left (last working day passed)', ASSIGN_ROLE: 'Login role changed', REVOKE_LOGIN: 'Login revoked',
};
const showValue = (v: unknown) => (v == null || v === '' ? '—' : String(v).replace(/_/g, ' '));

/** Transfers, promotions, manager changes, confirmation and exit — from the audit log. */
function EmployeeHistory({ id }: { id: string }) {
  const { data, isLoading } = useEmployeeHistory(id);
  const fmt = useFormat();
  const events = data?.data ?? [];
  return (
    <div>
      <ProfileSectionTitle><span className="inline-flex items-center gap-1"><History size={11} /> History</span></ProfileSectionTitle>
      {isLoading ? <div className="skeleton h-10 w-full" /> : !events.length ? (
        <p className="text-[12px] text-fg-subtle">No job changes recorded yet.</p>
      ) : (
        <ol className="space-y-2.5 border-l border-line-subtle pl-3">
          {events.map((e, i) => (
            <li key={i} className="text-[12.5px]">
              <p className="text-fg font-medium">{HISTORY_TITLE[e.kind] ?? e.kind}
                <span className="text-fg-subtle font-normal"> · {fmt.dateTime(e.at)}{e.by ? ` · by ${e.by}` : ''}</span>
              </p>
              {e.changes.map(c => (
                <p key={c.field} className="text-fg-muted">{c.label}: <span className="line-through opacity-70">{showValue(c.from)}</span> → <span className="text-fg">{showValue(c.to)}</span></p>
              ))}
              {e.kind === 'EXIT' && e.detail && (
                <p className="text-fg-muted">{showValue(e.detail.exitType).toLowerCase()}, last working day {e.detail.lastWorkingDate}{e.detail.reportsMovedTo ? ` · ${e.detail.reportCount} report(s) moved to ${e.detail.reportsMovedTo}` : ''}</p>
              )}
              {e.kind === 'CONFIRMED' && e.detail?.confirmationDate && <p className="text-fg-muted">Confirmation date {e.detail.confirmationDate}</p>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function ConfirmEmployeeModal({ employee, open, onClose }: { employee: Employee | null; open: boolean; onClose: () => void }) {
  const confirm = useConfirmEmployee();
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [error, setError] = useState('');
  if (!employee) return null;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Confirm ${employee.displayName}`}
      icon={<BadgeCheck size={16} />}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={confirm.isPending} disabled={!date} onClick={() => {
            setError('');
            confirm.mutate({ id: employee.id, confirmationDate: date }, { onSuccess: onClose, onError: (e: any) => setError(e?.response?.data?.error || 'Could not confirm.') });
          }}>Confirm employee</Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-[12.5px] text-fg-muted">Ends their probation: status becomes Active and the confirmation date is recorded. To extend probation instead, edit the "Probation ends" date.</p>
        <Field label="Confirmation date"><Input type="date" value={date} onChange={e => setDate(e.target.value)} /></Field>
        <FormError>{error}</FormError>
      </div>
    </Modal>
  );
}

function ExitModal({ employee, open, onClose }: { employee: Employee | null; open: boolean; onClose: () => void }) {
  const recordExit = useRecordExit();
  const { data: people } = useEmployees({ limit: '500' });
  const [form, setForm] = useState({ resignationDate: '', lastWorkingDate: '', exitType: 'RESIGNATION', exitReason: '', isRehireEligible: true, reassignReportsTo: '' });
  const [error, setError] = useState('');
  if (!employee) return null;
  const reports = (employee.reports ?? []).length;
  const managerOptions = (people?.data ?? [])
    .filter(p => p.id !== employee.id && p.employmentStatus !== 'EXITED')
    .map(p => ({ value: p.id, label: `${p.displayName}${p.designation ? ` · ${p.designation}` : ''}` }));

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Record exit — ${employee.displayName}`}
      icon={<LogOut size={16} />}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={recordExit.isPending}
            disabled={!form.lastWorkingDate || (reports > 0 && !form.reassignReportsTo)}
            onClick={() => {
              setError('');
              recordExit.mutate(
                {
                  id: employee.id,
                  lastWorkingDate: form.lastWorkingDate,
                  exitType: form.exitType,
                  exitReason: form.exitReason || undefined,
                  resignationDate: form.resignationDate || null,
                  isRehireEligible: form.isRehireEligible,
                  reassignReportsTo: form.reassignReportsTo || null,
                },
                {
                  onSuccess: onClose,
                  onError: (err: any) => setError(err?.response?.data?.error || 'Could not record that exit.'),
                }
              );
            }}
          >
            Record exit
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-[12.5px] text-fg-muted">
          Until the last working day they stay on notice. The day after, they are marked as left, their login is switched off
          and any department-head or team-lead post they hold is cleared. You can withdraw the exit while they are on notice.
        </p>
        <FormGrid cols={2}>
          <Field label="Exit type">
            <Select value={form.exitType} onChange={e => setForm({ ...form, exitType: e.target.value })}>
              {['RESIGNATION', 'TERMINATION', 'RETIREMENT', 'END_OF_CONTRACT', 'ABSCONDED'].map(t => (
                <option key={t} value={t}>
                  {t.replace(/_/g, ' ')}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Resignation date" hint="Optional">
            <Input type="date" value={form.resignationDate} onChange={e => setForm({ ...form, resignationDate: e.target.value })} />
          </Field>
          <Field label="Last working day">
            <Input type="date" value={form.lastWorkingDate} onChange={e => setForm({ ...form, lastWorkingDate: e.target.value })} />
          </Field>
          <Field label="Eligible for rehire">
            <Select value={form.isRehireEligible ? 'yes' : 'no'} onChange={e => setForm({ ...form, isRehireEligible: e.target.value === 'yes' })}>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </Select>
          </Field>
        </FormGrid>
        {reports > 0 && (
          <Field label={`Move their ${reports} direct report${reports === 1 ? '' : 's'} to`} hint="Leave approvals and team views move to this person">
            <SearchableSelect value={form.reassignReportsTo} onChange={v => setForm({ ...form, reassignReportsTo: v })} options={managerOptions} placeholder="— choose a new manager —" />
          </Field>
        )}
        <Field label="Reason (optional)">
          <Textarea rows={2} value={form.exitReason} onChange={e => setForm({ ...form, exitReason: e.target.value })} />
        </Field>
        <FormError>{error}</FormError>
      </div>
    </Modal>
  );
}

// ─── Create ───────────────────────────────────────────────────────────────────

function NewEmployeeModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const create = useCreateEmployee();
  const { data: departments } = useDepartments();
  const { data: locations } = useLocations();
  const { data: employees } = useEmployees({ limit: '200' });
  const [error, setError] = useState('');
  const [form, setForm] = useState({
    firstName: '',
    lastName: '',
    workEmail: '',
    phone: '',
    designation: '',
    departmentId: '',
    locationId: '',
    managerId: '',
    employmentType: 'FULL_TIME',
    joiningDate: '',
    probationEndDate: '',
  });

  const submit = () => {
    setError('');
    create.mutate(
      {
        ...form,
        departmentId: form.departmentId || null,
        locationId: form.locationId || null,
        managerId: form.managerId || null,
        workEmail: form.workEmail || null,
        probationEndDate: form.probationEndDate || null,
      } as any,
      {
        onSuccess: () => {
          setForm({
            firstName: '',
            lastName: '',
            workEmail: '',
            phone: '',
            designation: '',
            departmentId: '',
            locationId: '',
            managerId: '',
            employmentType: 'FULL_TIME',
            joiningDate: '',
            probationEndDate: '',
          });
          onClose();
        },
        onError: (err: any) => setError(err?.response?.data?.error || 'Could not create that employee.'),
      }
    );
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add employee"
      subtitle="An employee record is separate from a login — you can add staff who never sign in."
      icon={<Users size={16} />}
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={create.isPending} disabled={!form.firstName || !form.joiningDate}>
            Add employee
          </Button>
        </>
      }
    >
      <FormGrid cols={2}>
        <Field label="First name">
          <Input value={form.firstName} onChange={e => setForm({ ...form, firstName: e.target.value })} />
        </Field>
        <Field label="Last name">
          <Input value={form.lastName} onChange={e => setForm({ ...form, lastName: e.target.value })} />
        </Field>
        <Field label="Work email">
          <Input value={form.workEmail} onChange={e => setForm({ ...form, workEmail: e.target.value })} />
        </Field>
        <Field label="Phone">
          <Input value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} />
        </Field>
        <Field label="Designation">
          <DesignationSelect value={form.designation} onChange={v => setForm({ ...form, designation: v })} />
        </Field>
        <Field label="Joining date">
          <Input
            type="date"
            value={form.joiningDate}
            onChange={e => setForm({ ...form, joiningDate: e.target.value })}
          />
        </Field>
        <Field label="Probation ends" hint="Leave empty if they start confirmed">
          <Input type="date" value={form.probationEndDate} min={form.joiningDate} onChange={e => setForm({ ...form, probationEndDate: e.target.value })} />
        </Field>
        <Field label="Department">
          <Select value={form.departmentId} onChange={e => setForm({ ...form, departmentId: e.target.value })}>
            <option value="">—</option>
            {(departments?.data ?? []).map(d => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Location">
          <Select value={form.locationId} onChange={e => setForm({ ...form, locationId: e.target.value })}>
            <option value="">—</option>
            {(locations?.data ?? []).map(l => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Reports to">
          <Select value={form.managerId} onChange={e => setForm({ ...form, managerId: e.target.value })}>
            <option value="">—</option>
            {(employees?.data ?? []).map(e2 => (
              <option key={e2.id} value={e2.id}>
                {e2.displayName}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Employment type">
          <Select value={form.employmentType} onChange={e => setForm({ ...form, employmentType: e.target.value })}>
            {['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN', 'CONSULTANT', 'TEMPORARY'].map(t => (
              <option key={t} value={t}>
                {t.replace(/_/g, ' ')}
              </option>
            ))}
          </Select>
        </Field>
        {error && <FormError className="sm:col-span-2">{error}</FormError>}
      </FormGrid>
    </Modal>
  );
}

// ─── Org chart ────────────────────────────────────────────────────────────────

function OrgChartPanel({ onOpen }: { onOpen?: (id: string) => void }) {
  const { data, isLoading } = useOrgChart();
  if (isLoading) return <SkeletonCard lines={6} />;
  if (!data?.data.length) {
    return (
      <EmptyState
        icon={<Network />}
        title="No org chart yet"
        description="Set a reporting manager on employee records and the hierarchy will build itself here."
      />
    );
  }
  return (
    <Card padding="sm">
      <OrgTree roots={data.data} total={data.total} onOpen={onOpen} />
    </Card>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function EmployeesPage() {
  const [tab, setTab] = useState<'list' | 'chart'>('list');
  const [search, setSearch] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [status, setStatus] = useState('');
  const [newOpen, setNewOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  // Only people who can add staff (admins, HR) see "Add employee" and the HR counts.
  const { user: currentUser } = useAuth();
  const canManagePeople = useOrgWide(currentUser?.role, 'hr.employee.create');

  const { data, isLoading } = useEmployees({
    search: search || undefined,
    departmentId: departmentId || undefined,
    employmentStatus: status || undefined,
  });
  const { data: stats } = useEmployeeStats();
  const { data: departments } = useDepartments();
  const fmt = useFormat();

  return (
    <div className="flex flex-col h-full">
      <PageHeader
        icon={Users}
        title="Employees"
        subtitle="The people who work here — separate from logins, so staff without system access are still tracked."
        actions={canManagePeople ? (
          <Button size="sm" icon={<Plus size={14} />} onClick={() => setNewOpen(true)}>
            Add employee
          </Button>
        ) : undefined}
      />

      <div className="flex-1 overflow-auto">
        <PageBody width="full">
          {stats && canManagePeople && (
            <div className="grid grid-cols-1 min-[480px]:grid-cols-2 lg:grid-cols-4 gap-4">
              {([
                { label: 'Total',        value: stats.total,                icon: Users,        tone: 'blue' },
                { label: 'Joined (30d)', value: stats.recentJoiners,        icon: CalendarDays, tone: 'green' },
                { label: 'On notice',    value: stats.exiting,              icon: BellRing,     tone: 'orange' },
                { label: 'Departments',  value: stats.byDepartment.length,  icon: Layers,       tone: 'purple' },
              ] as const).map(s => (
                <PastelStatCard key={s.label} variant="soft" label={s.label} value={s.value} icon={s.icon} tone={s.tone} />
              ))}
            </div>
          )}

          <Toolbar>
            <Tabs<'list' | 'chart'>
              aria-label="Employee views"
              variant="pill"
              value={tab}
              onChange={setTab}
              items={[
                { key: 'list', label: 'Directory' },
                { key: 'chart', label: 'Org chart' },
              ]}
            />

            {tab === 'list' && (
              <>
                <SearchInput value={search} onChange={setSearch} placeholder="Search name, code, email…" className="sm:w-80" />
                <Select
                  selectSize="sm"
                  aria-label="Filter by department"
                  className="w-auto"
                  value={departmentId}
                  onChange={e => setDepartmentId(e.target.value)}
                >
                  <option value="">All departments</option>
                  {(departments?.data ?? []).map(d => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </Select>
                <Select
                  selectSize="sm"
                  aria-label="Filter by status"
                  className="w-auto"
                  value={status}
                  onChange={e => setStatus(e.target.value)}
                >
                  <option value="">All statuses</option>
                  {['ACTIVE', 'PROBATION', 'ON_LEAVE', 'NOTICE_PERIOD', 'EXITED'].map(s => (
                    <option key={s} value={s}>
                      {s.replace(/_/g, ' ')}
                    </option>
                  ))}
                </Select>
              </>
            )}
          </Toolbar>

          {tab === 'chart' ? (
            <OrgChartPanel onOpen={setDetailId} />
          ) : isLoading ? (
            <SkeletonTable rows={6} />
          ) : !data?.data.length ? (
            <EmptyState
              icon={<Users />}
              title="No employees yet"
              description="Add your first employee, or run the backfill script to create records from your existing users."
              action={canManagePeople ? { label: 'Add employee', onClick: () => setNewOpen(true) } : undefined}
            />
          ) : (
            <Card padding="none" className="overflow-hidden">
              {data.data.map(e => (
                <button
                  key={e.id}
                  onClick={() => setDetailId(e.id)}
                  className="w-full flex items-center gap-3.5 px-5 py-3.5 border-b border-line-subtle last:border-0 hover:bg-surface-hover text-left transition-colors"
                >
                  <Avatar name={e.displayName} size="lg" />
                  <div className="min-w-0 flex-1">
                    <p className="text-[15px] font-bold text-fg truncate" title={e.displayName}>{e.displayName}</p>
                    <div className="flex items-center gap-2 text-[12px] text-fg-muted flex-wrap mt-0.5">
                      <span>{e.employeeCode}</span>
                      {e.designation && <span>· {e.designation}</span>}
                      {e.department && (
                        <span className="inline-flex items-center gap-1">
                          · <Building2 size={10} /> {e.department.name}
                        </span>
                      )}
                      {e.workEmail && (
                        <span className="inline-flex items-center gap-1">
                          · <Mail size={10} /> {e.workEmail}
                        </span>
                      )}
                      {e.phone && (
                        <span className="inline-flex items-center gap-1">
                          · <Phone size={10} /> {e.phone}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {!e.user && <Badge variant="orange">No login</Badge>}
                    <StatusBadge value={e.employmentStatus} map={STATUS_VARIANT} dot />
                    <span className="text-[11px] text-fg-subtle tabular-nums hidden sm:block">
                      {fmt.date(e.joiningDate)}
                    </span>
                  </div>
                </button>
              ))}
            </Card>
          )}
        </PageBody>
      </div>

      <NewEmployeeModal open={newOpen} onClose={() => setNewOpen(false)} />
      <EmployeeDetail id={detailId} onClose={() => setDetailId(null)} canManage={canManagePeople} />
    </div>
  );
}
