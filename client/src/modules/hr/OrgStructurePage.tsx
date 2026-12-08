import { useState } from 'react';
import {
  useDepartmentTree,
  useDepartments,
  useCreateDepartment,
  useUpdateDepartment,
  useDeleteDepartment,
  useTeams,
  useCreateTeam,
  useUpdateTeam,
  useDeleteTeam,
  useAddTeamMember,
  useRemoveTeamMember,
  useLocations,
  useCreateLocation,
  useUpdateLocation,
  useDeleteLocation,
  useEmployees,
  useDesignations,
  useCreateDesignation,
  useUpdateDesignation,
  useDeleteDesignation,
  type Department,
  type Designation,
  type TeamRecord,
  type LocationRecord,
} from '../../api/people';
import { useAuth } from '../../contexts/AuthContext';
import { useOrgWide } from '../../api/work';

/** HR and the Super Admin change the structure; everyone else only looks. */
function useCanEditOrg() {
  const { user } = useAuth();
  return useOrgWide(user?.role, 'hr.department.update');
}
const errorOf = (err: any, fallback: string) => err?.response?.data?.error || fallback;
import {
  PageHeader, PageBody, Card, Tabs, PastelStatCard, Button, IconButton, Modal, Badge, EmptyState,
  Field, Input, Select, FormError, SkeletonCard, SkeletonTable,
} from '../../shared/components';
import { Building2, Plus, Users2, MapPin, Trash2, ChevronRight, X, Layers, Pencil, Lock, Network } from 'lucide-react';

/**
 * Org structure — departments, teams and locations.
 *
 * These three exist because `User.department: String?` could not answer
 * "who runs Sales?", "which department does this cost centre belong to?" or
 * "who is on the escalation team?". Team membership additionally feeds
 * TEAM-scoped permissions, so editing a team here changes what its members
 * can see.
 */

// ─── Departments ──────────────────────────────────────────────────────────────

function DepartmentNode({ dept, depth = 0, onEdit, canEdit }: { dept: Department; depth?: number; onEdit: (d: Department) => void; canEdit: boolean }) {
  const [open, setOpen] = useState(true);
  const del = useDeleteDepartment();
  const [error, setError] = useState('');
  const children = dept.children ?? [];

  return (
    <div className={depth > 0 ? 'ml-4 border-l border-line pl-4' : ''}>
      <div className="flex items-center gap-2 py-2 group">
        {children.length > 0 ? (
          <IconButton
            size="xs"
            label={open ? 'Collapse departments' : 'Expand departments'}
            icon={<span className="text-[10px]">{open ? '▾' : '▸'}</span>}
            onClick={() => setOpen(v => !v)}
          />
        ) : (
          <span className="w-4" />
        )}
        <Building2 size={13} className="text-fg-subtle shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium text-fg truncate" title={dept.name}>
            {dept.name}
            {dept.code && <span className="text-[11px] text-fg-subtle ml-1.5">{dept.code}</span>}
          </p>
          <p className="text-[11px] text-fg-subtle">
            {dept._count?.employees ?? 0} people
            {dept.head ? ` · led by ${dept.head.displayName}` : ' · no head set'}
            {dept.costCenter ? ` · ${dept.costCenter}` : ''}
          </p>
        </div>
        {!dept.isActive && <Badge variant="gray">Inactive</Badge>}
        {canEdit && <IconButton label={`Edit ${dept.name}`} revealOnRowHover icon={<Pencil size={13} />} onClick={() => onEdit(dept)} />}
        {canEdit && <IconButton
          label="Delete department"
          tone="danger"
          revealOnRowHover
          icon={<Trash2 size={13} />}
          onClick={() => {
            setError('');
            del.mutate(dept.id, {
              onError: (err: any) => setError(err?.response?.data?.error || 'Could not delete.'),
            });
          }}
        />}
      </div>
      {error && <FormError className="ml-10 mb-1 !text-[11.5px]">{error}</FormError>}
      {open && children.map(c => <DepartmentNode key={c.id} dept={c} depth={depth + 1} onEdit={onEdit} canEdit={canEdit} />)}
    </div>
  );
}

function DepartmentsPanel() {
  const { data, isLoading } = useDepartmentTree();
  const { data: flat } = useDepartments();
  const { data: employees } = useEmployees({ limit: '200' });
  const create = useCreateDepartment();
  const update = useUpdateDepartment();
  const canEdit = useCanEditOrg();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Department | null>(null);
  const [error, setError] = useState('');
  const blank = { name: '', code: '', parentId: '', headId: '', costCenter: '', isActive: true };
  const [form, setForm] = useState(blank);
  const openNew = () => { setEditing(null); setForm(blank); setError(''); setOpen(true); };
  const openEdit = (d: Department) => {
    setEditing(d);
    setForm({ name: d.name, code: d.code ?? '', parentId: d.parentId ?? '', headId: d.headId ?? '', costCenter: d.costCenter ?? '', isActive: d.isActive });
    setError(''); setOpen(true);
  };

  return (
    <>
      <div className="flex items-center justify-between mb-3">
        <p className="text-[12.5px] text-fg-muted">
          Departments nest, so you can model Sales → Inside Sales → SDR.
        </p>
        {canEdit && <Button size="xs" icon={<Plus size={12} />} onClick={openNew}>
          Department
        </Button>}
      </div>

      {isLoading ? (
        <SkeletonCard lines={5} />
      ) : !data?.data.length ? (
        <EmptyState
          icon={<Building2 />}
          title="No departments yet"
          description="Create your first department, or run the backfill to generate them from existing user records."
          action={canEdit ? { label: 'Add department', onClick: openNew } : undefined}
        />
      ) : (
        <Card padding="sm">
          {data.data.map(d => (
            <DepartmentNode key={d.id} dept={d} onEdit={openEdit} canEdit={canEdit} />
          ))}
        </Card>
      )}

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={editing ? `Edit ${editing.name}` : 'New department'}
        icon={<Building2 size={16} />}
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              loading={create.isPending || update.isPending}
              disabled={!form.name.trim()}
              onClick={() => {
                setError('');
                const body = {
                  name: form.name.trim(),
                  code: form.code || null,
                  parentId: form.parentId || null,
                  headId: form.headId || null,
                  costCenter: form.costCenter || null,
                };
                const done = { onSuccess: () => { setForm(blank); setOpen(false); }, onError: (err: any) => setError(errorOf(err, 'Could not save that department.')) };
                if (editing) update.mutate({ id: editing.id, ...body, isActive: form.isActive }, done);
                else create.mutate(body, done);
              }}
            >
              {editing ? 'Save' : 'Create'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Name">
            <Input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Code">
              <Input value={form.code} onChange={e => setForm({ ...form, code: e.target.value })} />
            </Field>
            <Field label="Cost centre">
              <Input value={form.costCenter} onChange={e => setForm({ ...form, costCenter: e.target.value })} />
            </Field>
          </div>
          <Field label="Parent department">
            <Select value={form.parentId} onChange={e => setForm({ ...form, parentId: e.target.value })}>
              <option value="">— top level —</option>
              {(flat?.data ?? []).filter(d => d.id !== editing?.id).map(d => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Head of department" hint='Used by approval policies with a "Department head" step.'>
            <Select value={form.headId} onChange={e => setForm({ ...form, headId: e.target.value })}>
              <option value="">—</option>
              {(employees?.data ?? []).filter(e => e.employmentStatus !== 'EXITED').map(e => (
                <option key={e.id} value={e.id}>
                  {e.displayName}
                </option>
              ))}
            </Select>
          </Field>
          {editing && (
            <Field label="Status">
              <Select value={form.isActive ? 'yes' : 'no'} onChange={e => setForm({ ...form, isActive: e.target.value === 'yes' })}>
                <option value="yes">Active</option>
                <option value="no">Inactive (kept for history, hidden from pickers)</option>
              </Select>
            </Field>
          )}
          <FormError>{error}</FormError>
        </div>
      </Modal>
    </>
  );
}

// ─── Teams ────────────────────────────────────────────────────────────────────

function TeamsPanel() {
  const { data, isLoading } = useTeams();
  const { data: departments } = useDepartments();
  const { data: employees } = useEmployees({ limit: '200' });
  const create = useCreateTeam();
  const update = useUpdateTeam();
  const canEdit = useCanEditOrg();
  const del = useDeleteTeam();
  const addMember = useAddTeamMember();
  const removeMember = useRemoveTeamMember();
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [error, setError] = useState('');
  const blankTeam = { name: '', description: '', departmentId: '', leadId: '' };
  const [form, setForm] = useState(blankTeam);
  const [editing, setEditing] = useState<TeamRecord | null>(null);
  const openNew = () => { setEditing(null); setForm(blankTeam); setError(''); setOpen(true); };
  const openEdit = (t: TeamRecord) => {
    setEditing(t);
    setForm({ name: t.name, description: t.description ?? '', departmentId: t.departmentId ?? '', leadId: t.leadId ?? '' });
    setError(''); setOpen(true);
  };

  return (
    <>
      <div className="flex items-center justify-between mb-3">
        <p className="text-[12.5px] text-fg-muted">
          Team membership drives TEAM-scoped permissions — members can see each other's records where a role allows it.
        </p>
        {canEdit && <Button size="xs" icon={<Plus size={12} />} onClick={openNew}>
          Team
        </Button>}
      </div>

      {isLoading ? (
        <SkeletonTable rows={3} />
      ) : !data?.data.length ? (
        <EmptyState
          icon={<Users2 />}
          title="No teams yet"
          description="Teams group people across departments — useful for escalation rotas and shared queues."
          action={canEdit ? { label: 'Create team', onClick: openNew } : undefined}
        />
      ) : (
        <div className="space-y-2">
          {data.data.map(t => (
            <Card key={t.id} padding="none" className="overflow-hidden">
              <div className="flex items-center gap-2 px-4 py-3">
                <IconButton
                  size="xs"
                  label={expanded === t.id ? 'Collapse team' : 'Expand team'}
                  icon={
                    <ChevronRight
                      size={14}
                      className={expanded === t.id ? 'rotate-90 transition-transform' : 'transition-transform'}
                    />
                  }
                  onClick={() => setExpanded(expanded === t.id ? null : t.id)}
                />
                <div className="min-w-0 flex-1">
                  <p className="text-[13.5px] font-medium text-fg truncate" title={t.name}>{t.name}</p>
                  <p className="text-[11px] text-fg-subtle">
                    {t.members.length} member{t.members.length === 1 ? '' : 's'}
                    {t.department ? ` · ${t.department.name}` : ''}
                    {t.lead ? ` · led by ${t.lead.displayName}` : ''}
                  </p>
                </div>
                {canEdit && <IconButton label={`Edit ${t.name}`} icon={<Pencil size={13} />} onClick={() => openEdit(t)} />}
                {canEdit && <IconButton
                  label="Delete team"
                  tone="danger"
                  icon={<Trash2 size={13} />}
                  onClick={() => del.mutate(t.id)}
                />}
              </div>

              {expanded === t.id && (
                <div className="px-4 pb-3 border-t border-line-subtle pt-3">
                  <div className="flex flex-wrap gap-1.5 mb-3">
                    {t.members.map(m => (
                      <span
                        key={m.id}
                        className="inline-flex items-center gap-1 px-2 py-0.5 text-[11.5px] rounded-badge bg-surface-sunken text-fg"
                      >
                        {m.employee.displayName}
                        {m.role === 'LEAD' && <span className="text-[10px] text-accent">lead</span>}
                        {canEdit && <IconButton
                          size="xs"
                          label="Remove member"
                          tone="danger"
                          className="!w-4 !h-4"
                          icon={<X size={11} />}
                          onClick={() => removeMember.mutate({ teamId: t.id, employeeId: m.employee.id })}
                        />}
                      </span>
                    ))}
                    {!t.members.length && <span className="text-[12px] text-fg-subtle">No members yet</span>}
                  </div>
                  {canEdit && <Select
                    aria-label="Add a member"
                    value=""
                    onChange={e => {
                      if (e.target.value) addMember.mutate({ teamId: t.id, employeeId: e.target.value });
                    }}
                  >
                    <option value="">Add a member…</option>
                    {(employees?.data ?? [])
                      .filter(emp => !t.members.some(m => m.employee.id === emp.id))
                      .map(emp => (
                        <option key={emp.id} value={emp.id}>
                          {emp.displayName}
                        </option>
                      ))}
                  </Select>}
                </div>
              )}
            </Card>
          ))}
        </div>
      )}

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={editing ? `Edit ${editing.name}` : 'New team'}
        icon={<Users2 size={16} />}
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              loading={create.isPending || update.isPending}
              disabled={!form.name.trim()}
              onClick={() => {
                setError('');
                const body = {
                  name: form.name.trim(),
                  description: form.description || null,
                  departmentId: form.departmentId || null,
                  leadId: form.leadId || null,
                };
                const done = { onSuccess: () => { setForm(blankTeam); setOpen(false); }, onError: (err: any) => setError(errorOf(err, 'Could not save that team.')) };
                if (editing) update.mutate({ id: editing.id, ...body }, done);
                else create.mutate({ ...body, description: body.description ?? undefined }, done);
              }}
            >
              {editing ? 'Save' : 'Create'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Name">
            <Input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="Description">
            <Input value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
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
            <Field label="Team lead" hint="Added to the team as its lead">
              <Select value={form.leadId} onChange={e => setForm({ ...form, leadId: e.target.value })}>
                <option value="">—</option>
                {(employees?.data ?? []).filter(e => e.employmentStatus !== 'EXITED').map(e => (
                  <option key={e.id} value={e.id}>
                    {e.displayName}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <FormError>{error}</FormError>
        </div>
      </Modal>
    </>
  );
}

// ─── Locations ────────────────────────────────────────────────────────────────

function LocationsPanel() {
  const { data, isLoading } = useLocations();
  const create = useCreateLocation();
  const update = useUpdateLocation();
  const canEdit = useCanEditOrg();
  const del = useDeleteLocation();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const blankLoc = { name: '', code: '', type: 'BRANCH', city: '', country: '', timezone: '', isActive: true };
  const [form, setForm] = useState(blankLoc);
  const [editing, setEditing] = useState<LocationRecord | null>(null);
  const openNew = () => { setEditing(null); setForm(blankLoc); setError(''); setOpen(true); };
  const openEdit = (l: LocationRecord) => {
    setEditing(l);
    setForm({ name: l.name, code: l.code ?? '', type: l.type, city: l.city ?? '', country: l.country ?? '', timezone: l.timezone ?? '', isActive: l.isActive });
    setError(''); setOpen(true);
  };

  return (
    <>
      <div className="flex items-center justify-between mb-3">
        <p className="text-[12.5px] text-fg-muted">
          A location is the HR/asset concept. Attendance geo-fences stay where they are and can roll up to one.
        </p>
        {canEdit && <Button size="xs" icon={<Plus size={12} />} onClick={openNew}>
          Location
        </Button>}
      </div>

      {isLoading ? (
        <SkeletonTable rows={3} />
      ) : !data?.data.length ? (
        <EmptyState
          icon={<MapPin />}
          title="No locations yet"
          description="Add offices, plants and warehouses so employees and assets can be placed."
          action={canEdit ? { label: 'Add location', onClick: openNew } : undefined}
        />
      ) : (
        <Card padding="none" className="overflow-hidden">
          {data.data.map(l => (
            <div
              key={l.id}
              className="flex items-center gap-3 px-4 py-3 border-b border-line-subtle last:border-0 group"
            >
              <MapPin size={14} className="text-fg-subtle shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="text-[13.5px] font-medium text-fg truncate" title={l.name}>{l.name}</p>
                <p className="text-[11px] text-fg-subtle">
                  {[l.city, l.country].filter(Boolean).join(', ') || 'No address'}
                  {` · ${l._count?.employees ?? 0} people`}
                  {l._count?.officeLocations ? ` · ${l._count.officeLocations} geo-fence(s)` : ''}
                </p>
              </div>
              {!l.isActive && <Badge variant="gray">Inactive</Badge>}
              <Badge variant="indigo">{l.type.replace(/_/g, ' ')}</Badge>
              {canEdit && <IconButton label={`Edit ${l.name}`} revealOnRowHover icon={<Pencil size={13} />} onClick={() => openEdit(l)} />}
              {canEdit && <IconButton
                label="Delete location"
                tone="danger"
                revealOnRowHover
                icon={<Trash2 size={13} />}
                onClick={() => del.mutate(l.id)}
              />}
            </div>
          ))}
        </Card>
      )}

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={editing ? `Edit ${editing.name}` : 'New location'}
        icon={<MapPin size={16} />}
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              loading={create.isPending || update.isPending}
              disabled={!form.name.trim()}
              onClick={() => {
                setError('');
                const { isActive, ...rest } = form;
                const body = { ...rest, name: form.name.trim(), code: form.code || null, city: form.city || null, country: form.country || null, timezone: form.timezone || null };
                const done = { onSuccess: () => { setForm(blankLoc); setOpen(false); }, onError: (err: any) => setError(errorOf(err, 'Could not save that location.')) };
                if (editing) update.mutate({ id: editing.id, ...body, isActive }, done);
                else create.mutate(body, done);
              }}
            >
              {editing ? 'Save' : 'Create'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Name">
              <Input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
            </Field>
            <Field label="Type">
              <Select value={form.type} onChange={e => setForm({ ...form, type: e.target.value })}>
                {['HEAD_OFFICE', 'BRANCH', 'PLANT', 'WAREHOUSE', 'CLIENT_SITE', 'REMOTE'].map(t => (
                  <option key={t} value={t}>
                    {t.replace(/_/g, ' ')}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="City">
              <Input value={form.city} onChange={e => setForm({ ...form, city: e.target.value })} />
            </Field>
            <Field label="Country">
              <Input value={form.country} onChange={e => setForm({ ...form, country: e.target.value })} />
            </Field>
            {editing && (
              <Field label="Status">
                <Select value={form.isActive ? 'yes' : 'no'} onChange={e => setForm({ ...form, isActive: e.target.value === 'yes' })}>
                  <option value="yes">Active</option>
                  <option value="no">Inactive</option>
                </Select>
              </Field>
            )}
          </div>
          <FormError>{error}</FormError>
        </div>
      </Modal>
    </>
  );
}

// ─── Designations (seniority ladder) ─────────────────────────────────────────

function DesignationsPanel() {
  const { data, isLoading } = useDesignations();
  const create = useCreateDesignation();
  const update = useUpdateDesignation();
  const del = useDeleteDesignation();
  const [editing, setEditing] = useState<Designation | 'new' | null>(null);
  const [form, setForm] = useState({ name: '', level: '', description: '' });
  const [error, setError] = useState('');
  const [rowError, setRowError] = useState('');

  const rungs = data?.data ?? [];
  const levels = [...new Set(rungs.map(r => r.level))].sort((a, b) => a - b);

  const openNew = () => {
    const below = Math.max(data?.myLevel ?? 0, ...rungs.map(r => r.level)) + 1;
    setForm({ name: '', level: String(below), description: '' });
    setError('');
    setEditing('new');
  };
  const openEdit = (d: Designation) => {
    setForm({ name: d.name, level: String(d.level), description: d.description ?? '' });
    setError('');
    setEditing(d);
  };
  const save = () => {
    setError('');
    const body = { name: form.name.trim(), level: Number(form.level), description: form.description.trim() || null };
    const done = {
      onSuccess: () => setEditing(null),
      onError: (err: any) => setError(err?.response?.data?.error || 'Could not save.'),
    };
    if (editing === 'new') create.mutate(body, done);
    else if (editing) update.mutate({ id: editing.id, ...body }, done);
  };

  if (isLoading) return <SkeletonTable rows={5} />;
  if (data && !data.available) {
    return <EmptyState icon={<Layers />} title="Designation ladder not set up yet" description={data.message || ''} />;
  }

  return (
    <>
      <div className="flex items-center justify-between mb-3 gap-3">
        <p className="text-[12.5px] text-fg-muted">
          Level 1 is the most senior. Everyone reports to someone on a higher level, and you can only assign or edit
          designations below your own — so the Admin sets the top, and HR sets everyone under it.
        </p>
        <Button size="xs" icon={<Plus size={12} />} onClick={openNew}>
          Designation
        </Button>
      </div>
      {rowError && <FormError>{rowError}</FormError>}

      <Card padding="none" className="overflow-hidden">
        {levels.map(level => (
          <div key={level} className="flex border-b border-line-subtle last:border-0">
            <div className="w-16 shrink-0 flex items-start justify-center pt-3.5">
              <Badge variant="indigo">L{level}</Badge>
            </div>
            <div className="flex-1 min-w-0">
              {rungs.filter(r => r.level === level).map(d => (
                <div key={d.id} className="flex items-center gap-3 px-3 py-3 group">
                  <div className="min-w-0 flex-1">
                    <p className="text-[13.5px] font-medium text-fg truncate">{d.name}</p>
                    <p className="text-[11px] text-fg-subtle truncate">
                      {d.employees} {d.employees === 1 ? 'person' : 'people'}
                      {d.description ? ` · ${d.description}` : ''}
                    </p>
                  </div>
                  {d.canEdit ? (
                    <>
                      <IconButton label={`Edit ${d.name}`} revealOnRowHover icon={<Pencil size={13} />} onClick={() => openEdit(d)} />
                      <IconButton
                        label={`Delete ${d.name}`}
                        tone="danger"
                        revealOnRowHover
                        icon={<Trash2 size={13} />}
                        onClick={() => {
                          setRowError('');
                          del.mutate(d.id, { onError: (err: any) => setRowError(err?.response?.data?.error || 'Could not delete.') });
                        }}
                      />
                    </>
                  ) : (
                    <span title="At or above your own level — only someone more senior can change it" className="text-fg-subtle">
                      <Lock size={13} />
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}
      </Card>

      <Modal
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing === 'new' ? 'New designation' : 'Edit designation'}
        icon={<Layers size={16} />}
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditing(null)}>Cancel</Button>
            <Button
              loading={create.isPending || update.isPending}
              disabled={!form.name.trim() || !(Number(form.level) >= 1)}
              onClick={save}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Title" required>
            <Input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="e.g. Senior Developer" />
          </Field>
          <Field label="Level (1 = most senior; titles can share a level)" required>
            <Input type="number" min={1} max={50} value={form.level} onChange={e => setForm({ ...form, level: e.target.value })} />
          </Field>
          <Field label="Description">
            <Input value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} />
          </Field>
          {editing && editing !== 'new' && form.name.trim() !== editing.name && editing.employees > 0 && (
            <p className="text-[12px] text-fg-muted">
              Renaming also updates the {editing.employees} {editing.employees === 1 ? 'person' : 'people'} who have this designation.
            </p>
          )}
          {error && <FormError>{error}</FormError>}
        </div>
      </Modal>
    </>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

const TABS = [
  { key: 'departments', label: 'Departments', icon: Building2 },
  { key: 'designations', label: 'Designations', icon: Layers },
  { key: 'teams', label: 'Teams', icon: Users2 },
  { key: 'locations', label: 'Locations', icon: MapPin },
] as const;

export default function OrgStructurePage() {
  const [tab, setTab] = useState<(typeof TABS)[number]['key']>('departments');
  // Same queries the panels run, so these counts come from cache.
  const { data: departments } = useDepartments();
  const { data: designations } = useDesignations();
  const { data: teams } = useTeams();
  const { data: locations } = useLocations();
  const count = (d?: { data?: unknown[] }) => d?.data?.length ?? '…';

  return (
    <div className="flex flex-col h-full">
      <PageHeader
        title="Org Structure"
        icon={Network}
        subtitle="Departments, designations, teams and locations — the backbone the org chart, approvals and permission scopes are built on."
      />

      <div className="flex-1 overflow-auto">
        <PageBody width="full">
          <div className="grid grid-cols-1 min-[480px]:grid-cols-2 lg:grid-cols-4 gap-4">
            <PastelStatCard variant="soft" tone="blue"   icon={Building2} label="Departments"  value={count(departments)}  onClick={() => setTab('departments')} />
            <PastelStatCard variant="soft" tone="purple" icon={Layers}    label="Designations" value={count(designations)} onClick={() => setTab('designations')} />
            <PastelStatCard variant="soft" tone="green"  icon={Users2}    label="Teams"        value={count(teams)}        onClick={() => setTab('teams')} />
            <PastelStatCard variant="soft" tone="orange" icon={MapPin}    label="Locations"    value={count(locations)}    onClick={() => setTab('locations')} />
          </div>
          <Tabs<(typeof TABS)[number]['key']>
            aria-label="Org structure views"
            variant="pill"
            value={tab}
            onChange={setTab}
            items={TABS.map(t => ({ key: t.key, label: t.label, icon: <t.icon size={12} /> }))}
          />
          {tab === 'departments' && <DepartmentsPanel />}
          {tab === 'designations' && <DesignationsPanel />}
          {tab === 'teams' && <TeamsPanel />}
          {tab === 'locations' && <LocationsPanel />}
        </PageBody>
      </div>
    </div>
  );
}
