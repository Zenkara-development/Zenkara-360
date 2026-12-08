import { useState } from 'react';
import {
  Building2, Check, X, Copy, ShieldCheck, ShieldOff, UserPlus, Ban, PlayCircle, KeyRound, UserX, UserCheck, Inbox,
} from 'lucide-react';
import {
  Card, Modal, Button, Badge, Field, Input, Select, Alert, FormError, EmptyState, Toggle, Checkbox, addToast,
} from '../../shared/components';
import {
  useSignupRequests, useDecideSignup, useCreateOrg, useSuspendOrg, useReactivateOrg,
  useAddOrgAdmin, useUpdateOrgUser, useSendPasswordLink, useUpdateOrgProducts,
  type PlatformOrgDetail, type CreateOrgInput,
} from '../../api/platformAdmin';
import { PRODUCTS, PRODUCT_INFO, FEATURES, type Product } from '../../shared/products';

/**
 * Platform admin: the organization lifecycle — signup requests, creating an
 * organization with its admin, suspending / reactivating it, and managing who
 * administers it.
 */

const errText = (err: any, fallback: string) => err?.response?.data?.error || fallback;

/** A set-password link the platform admin can copy and pass on (shown once). */
export function LinkNotice({ link, who, onDone }: { link: string; who: string; onDone?: () => void }) {
  const copy = () => navigator.clipboard?.writeText(link).then(() => addToast('Link copied', 'success'), () => {});
  return (
    <Alert tone="success" title={`Set-password link for ${who}`}>
      <p className="text-xs mb-2">We emailed it to them. If email isn't set up yet, copy it and send it yourself — it works once, for 7 days.</p>
      <div className="flex items-center gap-2">
        <code className="text-[11px] break-all bg-surface-sunken rounded px-2 py-1 flex-1">{link}</code>
        <Button size="xs" variant="secondary" icon={<Copy size={12} />} onClick={copy}>Copy</Button>
        {onDone && <Button size="xs" variant="ghost" onClick={onDone}>Done</Button>}
      </div>
    </Alert>
  );
}

// ─── Signup requests ─────────────────────────────────────────────────────────

export function SignupRequestsCard() {
  const [status, setStatus] = useState<'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL'>('PENDING');
  const { data, isLoading } = useSignupRequests(status);
  const decide = useDecideSignup();
  const [rejecting, setRejecting] = useState<string | null>(null);

  const act = (id: string, action: 'approve' | 'reject', org: string) =>
    decide.mutate({ id, action }, {
      onSuccess: () => { addToast(action === 'approve' ? `${org} approved — the requester can sign in now` : `${org} rejected`, 'success'); setRejecting(null); },
    });

  const rows = data?.data ?? [];
  if (!isLoading && status === 'PENDING' && rows.length === 0 && !data?.pending) {
    return (
      <div className="flex items-center justify-between text-sm text-fg-muted px-1">
        <span className="inline-flex items-center gap-2"><Inbox size={14} /> No signup requests waiting.</span>
        <Button size="xs" variant="ghost" onClick={() => setStatus('ALL')}>Show past requests</Button>
      </div>
    );
  }

  return (
    <Card padding="none" className="overflow-hidden animate-fade-in">
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-line-subtle">
        <h2 className="text-sm font-semibold flex items-center gap-2">
          Signup requests {!!data?.pending && <Badge variant="yellow">{data.pending} waiting</Badge>}
        </h2>
        <Select className="!w-auto" value={status} onChange={e => setStatus(e.target.value as any)} aria-label="Which requests">
          <option value="PENDING">Waiting</option>
          <option value="APPROVED">Approved</option>
          <option value="REJECTED">Rejected</option>
          <option value="ALL">All</option>
        </Select>
      </div>
      {decide.isError && <div className="px-4 pt-3"><FormError>{errText(decide.error, 'Could not record the decision.')}</FormError></div>}
      {rows.length === 0 ? (
        <p className="px-4 py-4 text-sm text-fg-subtle">{isLoading ? 'Loading…' : 'Nothing here.'}</p>
      ) : (
        <ul className="divide-y divide-line-subtle">
          {rows.map(r => (
            <li key={r.id} className="flex items-center justify-between gap-3 px-4 py-3 flex-wrap">
              <div className="min-w-0">
                <div className="font-medium text-fg truncate">{r.organizationName}</div>
                <div className="text-xs text-fg-muted truncate">{r.name} · {r.email} · asked {new Date(r.createdAt).toLocaleDateString()}</div>
              </div>
              {r.status === 'PENDING' ? (
                rejecting === r.id ? (
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-fg-muted">Reject this request?</span>
                    <Button size="xs" variant="secondary" onClick={() => setRejecting(null)}>Keep</Button>
                    <Button size="xs" variant="danger" loading={decide.isPending} onClick={() => act(r.id, 'reject', r.organizationName)}>Reject</Button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <Button size="xs" variant="secondary" icon={<X size={12} />} onClick={() => setRejecting(r.id)}>Reject</Button>
                    <Button size="xs" icon={<Check size={12} />} loading={decide.isPending && decide.variables?.id === r.id} onClick={() => act(r.id, 'approve', r.organizationName)}>Approve</Button>
                  </div>
                )
              ) : (
                <Badge variant={r.status === 'APPROVED' ? 'green' : 'gray'}>{r.status === 'APPROVED' ? 'Approved' : 'Rejected'}</Badge>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ─── Create an organization ──────────────────────────────────────────────────

export function CreateOrgModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const [form, setForm] = useState<CreateOrgInput>({ name: '', adminName: '', adminEmail: '', plan: 'FREE', seats: 5, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, currency: 'INR', products: [...PRODUCTS] });
  const [done, setDone] = useState<{ id: string; name: string; link: string; email: string } | null>(null);
  const create = useCreateOrg();
  const set = <K extends keyof CreateOrgInput>(k: K, v: CreateOrgInput[K]) => setForm(f => ({ ...f, [k]: v }));
  const valid = form.name.trim().length >= 2 && form.adminName.trim().length >= 2 && /\S+@\S+\.\S+/.test(form.adminEmail) && form.seats > 0 && (form.products?.length ?? 0) > 0;

  return (
    <Modal open onClose={onClose} size="md" icon={<Building2 size={16} />} title="New organization"
      subtitle="Creates the organization and its first admin. The admin sets their own password."
      footer={done ? (
        <Button onClick={() => onCreated(done.id)}>Open {done.name}</Button>
      ) : <>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button loading={create.isPending} disabled={!valid} onClick={() => create.mutate(
          { ...form, currency: form.currency?.trim() || undefined, timezone: form.timezone?.trim() || undefined },
          { onSuccess: r => setDone({ id: r.org.id, name: r.org.name, link: r.setPasswordLink, email: r.admin.email }) },
        )}>Create organization</Button>
      </>}>
      {done ? (
        <div className="space-y-3">
          <p className="text-sm"><strong>{done.name}</strong> is ready.</p>
          <LinkNotice link={done.link} who={done.email} />
        </div>
      ) : (
        <div className="space-y-3">
          {create.isError && <FormError>{errText(create.error, 'Could not create the organization.')}</FormError>}
          <Field label="Organization name" required><Input autoFocus value={form.name} onChange={e => set('name', e.target.value)} placeholder="Acme Software Pvt Ltd" /></Field>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Admin's name" required><Input value={form.adminName} onChange={e => set('adminName', e.target.value)} /></Field>
            <Field label="Admin's email" required><Input type="email" value={form.adminEmail} onChange={e => set('adminEmail', e.target.value.trim())} /></Field>
            <Field label="Plan">
              <Select value={form.plan} onChange={e => set('plan', e.target.value as CreateOrgInput['plan'])}>
                {['FREE', 'PRO', 'ENTERPRISE', 'CUSTOM'].map(p => <option key={p} value={p}>{p}</option>)}
              </Select>
            </Field>
            <Field label="Seats"><Input type="number" min={1} value={form.seats} onChange={e => set('seats', Math.max(1, Number(e.target.value) || 1))} /></Field>
            <Field label="Time zone" hint="e.g. Asia/Kolkata"><Input value={form.timezone ?? ''} onChange={e => set('timezone', e.target.value)} /></Field>
            <Field label="Currency" hint="3-letter code"><Input maxLength={3} value={form.currency ?? ''} onChange={e => set('currency', e.target.value.toUpperCase())} /></Field>
          </div>
          <Field label="Products" hint="What this organization can use. You can change it later in the organization's Products section.">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
              {PRODUCTS.map(p => (
                <Checkbox key={p} label={PRODUCT_INFO[p].label} hint={PRODUCT_INFO[p].hint}
                  checked={form.products?.includes(p) ?? false}
                  disabled={p === 'PAYROLL' && !form.products?.includes('HR')}
                  onChange={e => set('products', toggleProduct(form.products ?? [], p, e.target.checked))} />
              ))}
            </div>
          </Field>
          <p className="text-xs text-fg-subtle">Modules for a CUSTOM plan are picked afterwards in the organization's License section.</p>
        </div>
      )}
    </Modal>
  );
}

// ─── Products (which parts of the app the org can use) ──────────────────────

/** Adds or removes a product; switching HR off also switches Payroll off. */
function toggleProduct(list: Product[], p: Product, on: boolean): Product[] {
  let next = on ? [...new Set([...list, p])] : list.filter(x => x !== p);
  if (!next.includes('HR')) next = next.filter(x => x !== 'PAYROLL');
  return PRODUCTS.filter(x => next.includes(x));
}

export function OrgProductsSection({ org }: { org: PlatformOrgDetail }) {
  const saved: Product[] = org.enabledProducts ?? [...PRODUCTS];
  const savedOff: string[] = org.disabledFeatures ?? [];
  const [draft, setDraft] = useState<Product[]>(saved);
  const [off, setOff] = useState<string[]>(savedOff);
  const [open, setOpen] = useState<string[]>([]);
  const update = useUpdateOrgProducts();
  const dirty = draft.join(',') !== saved.join(',') || [...off].sort().join(',') !== [...savedOff].sort().join(',');
  const turningOff = [
    ...saved.filter(p => !draft.includes(p)).map(p => PRODUCT_INFO[p].label),
    ...FEATURES.filter(f => off.includes(f.key) && !savedOff.includes(f.key)).map(f => f.label),
  ];
  const toggleFeature = (key: string, on: boolean) => setOff(o => on ? o.filter(k => k !== key) : [...o, key]);
  const groups: { key: string; label: string; hint: string; product: Product | null }[] = [
    ...PRODUCTS.map(p => ({ key: p, label: PRODUCT_INFO[p].label, hint: PRODUCT_INFO[p].hint, product: p as Product | null })),
    { key: 'WORKSPACE', label: 'Workspace tools', hint: 'Available with any product', product: null },
  ];

  return (
    <section>
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-xs font-semibold text-fg-muted uppercase">Products & features</h3>
        {dirty && (
          <div className="flex gap-2">
            <Button size="xs" variant="ghost" onClick={() => { setDraft(saved); setOff(savedOff); }}>Cancel</Button>
            <Button size="xs" loading={update.isPending} disabled={draft.length === 0}
              onClick={() => update.mutate({ id: org.id, products: draft, disabledFeatures: off }, {
                onSuccess: r => { setDraft(r.enabledProducts); setOff(r.disabledFeatures); addToast(`Products and features updated for ${org.name}`, 'success'); },
              })}>Save</Button>
          </div>
        )}
      </div>
      <Card tone="sunken" padding="sm" flat className="divide-y divide-line-subtle">
        {groups.map(g => {
          const features = FEATURES.filter(f => f.product === g.product);
          const productOn = g.product ? draft.includes(g.product) : true;
          const onCount = features.filter(f => !off.includes(f.key)).length;
          const expanded = open.includes(g.key);
          return (
            <div key={g.key} className="py-2.5 first:pt-0 last:pb-0">
              {g.product ? (
                <Toggle label={g.label}
                  hint={g.product === 'PAYROLL' && !draft.includes('HR') ? 'Switch HR on first — payroll uses its attendance and leave.' : g.hint}
                  checked={productOn}
                  disabled={g.product === 'PAYROLL' && !draft.includes('HR')}
                  onChange={on => setDraft(d => toggleProduct(d, g.product!, on))} />
              ) : (
                <div><span className="block text-[13px] font-medium text-fg">{g.label}</span><span className="block text-[11.5px] text-fg-muted mt-0.5">{g.hint}</span></div>
              )}
              {features.length > 0 && productOn && (
                <div className="mt-1.5">
                  <button type="button" className="text-[11.5px] text-accent hover:underline"
                    onClick={() => setOpen(o => expanded ? o.filter(k => k !== g.key) : [...o, g.key])}>
                    {expanded ? 'Hide features' : `Features (${onCount} of ${features.length} on)`}
                  </button>
                  {expanded && (
                    <div className="mt-2 ml-3 pl-3 border-l border-line-subtle space-y-2">
                      {features.map(f => (
                        <Toggle key={f.key} label={<span className="font-normal">{f.label}</span>} checked={!off.includes(f.key)} onChange={on => toggleFeature(f.key, on)} />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </Card>
      {draft.length === 0 && <p className="text-xs text-danger mt-2">Keep at least one product switched on.</p>}
      {dirty && turningOff.length > 0 && (
        <p className="text-xs text-fg-muted mt-2">
          {turningOff.join(', ')} will disappear for everyone in {org.name}. Their data is kept and comes back if you switch it on again.
        </p>
      )}
      {update.isError && <FormError>{errText(update.error, 'Could not update products.')}</FormError>}
    </section>
  );
}

// ─── Status (suspend / reactivate) ───────────────────────────────────────────

export function OrgStatusSection({ org }: { org: PlatformOrgDetail }) {
  const [reason, setReason] = useState('');
  const [open, setOpen] = useState(false);
  const suspend = useSuspendOrg();
  const reactivate = useReactivateOrg();
  const suspended = org.status === 'SUSPENDED';

  return (
    <section>
      {suspended ? (
        <Alert tone="danger" title={`Suspended${org.suspendedAt ? ` on ${new Date(org.suspendedAt).toLocaleDateString()}` : ''}`}>
          <p className="text-sm mb-2">Nobody in this organization can sign in or use the app. Their data is kept.{org.suspendedReason ? ` Reason: ${org.suspendedReason}` : ''}</p>
          {reactivate.isError && <FormError>{errText(reactivate.error, 'Could not reactivate.')}</FormError>}
          <Button size="sm" icon={<PlayCircle size={13} />} loading={reactivate.isPending}
            onClick={() => reactivate.mutate(org.id, { onSuccess: () => addToast(`${org.name} is active again`, 'success') })}>Reactivate</Button>
        </Alert>
      ) : open ? (
        <Card tone="sunken" padding="sm" flat className="space-y-2">
          <p className="text-sm font-medium">Suspend {org.name}?</p>
          <p className="text-xs text-fg-muted">Everyone in it is signed out at once and can't sign in until you reactivate it. Nothing is deleted.</p>
          {suspend.isError && <FormError>{errText(suspend.error, 'Could not suspend.')}</FormError>}
          <Field label="Reason (shown to them)" required>
            <Input autoFocus value={reason} maxLength={300} placeholder="Invoice overdue since 1 Dec" onChange={e => setReason(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button size="sm" variant="danger" icon={<Ban size={13} />} loading={suspend.isPending} disabled={reason.trim().length < 3}
              onClick={() => suspend.mutate({ id: org.id, reason: reason.trim() }, {
                onSuccess: r => { addToast(`${org.name} suspended — ${r.sessionsRevoked} session(s) signed out`, 'success'); setOpen(false); setReason(''); },
              })}>Suspend</Button>
          </div>
        </Card>
      ) : (
        <div className="flex items-center justify-between rounded-lg border border-line-subtle px-3 py-2">
          <span className="text-sm flex items-center gap-2"><Badge variant="green" dot>Active</Badge><span className="text-fg-muted">People in this organization can sign in.</span></span>
          <Button size="sm" variant="secondary" icon={<Ban size={13} />} onClick={() => setOpen(true)}>Suspend</Button>
        </div>
      )}
    </section>
  );
}

// ─── People: admins and logins ───────────────────────────────────────────────

const ROLE_LABEL: Record<string, string> = {
  SUPER_ADMIN: 'Admin', IT_MANAGER: 'IT Manager', CRM_MANAGER: 'CRM Manager', IT_AGENT: 'IT Technician', SALES_REP: 'Sales Rep', EMPLOYEE: 'Employee',
};

export function OrgPeopleSection({ org }: { org: PlatformOrgDetail }) {
  const [adding, setAdding] = useState(false);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [link, setLink] = useState<{ link: string; who: string } | null>(null);
  const add = useAddOrgAdmin();
  const update = useUpdateOrgUser();
  const pwLink = useSendPasswordLink();
  const admins = org.users.filter(u => u.role === 'SUPER_ADMIN');
  const activeAdmins = admins.filter(u => u.isActive).length;
  const sorted = [...org.users].sort((a, b) => Number(b.role === 'SUPER_ADMIN') - Number(a.role === 'SUPER_ADMIN'));
  const existing = org.users.find(u => u.email.toLowerCase() === email.trim().toLowerCase());

  const submitAdd = () => add.mutate({ id: org.id, email: email.trim(), name: existing ? undefined : name.trim() || undefined }, {
    onSuccess: r => {
      addToast(r.promoted ? `${r.user.name} is now an admin` : `${r.user.name} added as an admin`, 'success');
      if (r.setPasswordLink) setLink({ link: r.setPasswordLink, who: r.user.email });
      setAdding(false); setEmail(''); setName('');
    },
  });

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">Admins and logins</h3>
        {!adding && <Button size="xs" variant="secondary" icon={<UserPlus size={12} />} onClick={() => setAdding(true)}>Add admin</Button>}
      </div>
      <p className="text-xs text-fg-muted">The organization's admins add their own CEO, CTO and HR; HR adds everyone else. Use this when an organization is locked out or its admin changes.</p>

      {link && <LinkNotice link={link.link} who={link.who} onDone={() => setLink(null)} />}

      {adding && (
        <Card tone="sunken" padding="sm" flat className="space-y-2">
          {add.isError && <FormError>{errText(add.error, 'Could not add the admin.')}</FormError>}
          <Field label="Email" required hint={existing ? `${existing.name} already has a login here — they'll be made an admin.` : 'A new login is created and gets a set-password link.'}>
            <Input autoFocus type="email" value={email} onChange={e => setEmail(e.target.value)} />
          </Field>
          {!existing && <Field label="Name" required><Input value={name} onChange={e => setName(e.target.value)} /></Field>}
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="secondary" onClick={() => { setAdding(false); add.reset(); }}>Cancel</Button>
            <Button size="sm" icon={<ShieldCheck size={13} />} loading={add.isPending}
              disabled={!/\S+@\S+\.\S+/.test(email) || (!existing && name.trim().length < 2)} onClick={submitAdd}>
              {existing ? 'Make admin' : 'Add admin'}
            </Button>
          </div>
        </Card>
      )}

      {(update.isError || pwLink.isError) && <FormError>{errText(update.error || pwLink.error, 'That change was refused.')}</FormError>}

      {sorted.length === 0 ? (
        <EmptyState icon={<UserPlus size={18} />} title="No logins" description="Add an admin so someone can sign in." />
      ) : (
        <Card padding="none" flat className="divide-y divide-line-subtle overflow-hidden">
          {sorted.map(u => {
            const isAdmin = u.role === 'SUPER_ADMIN';
            const lastAdmin = isAdmin && u.isActive && activeAdmins <= 1;
            const busy = (update.isPending && update.variables?.userId === u.id) || (pwLink.isPending && pwLink.variables?.userId === u.id);
            return (
              <div key={u.id} className={`flex items-center justify-between gap-2 px-3 py-2 text-sm flex-wrap ${u.isActive ? '' : 'opacity-60'}`}>
                <div className="min-w-0">
                  <div className="font-medium text-fg flex items-center gap-2">
                    {u.name}
                    {isAdmin && <Badge variant="indigo" size="sm">Admin</Badge>}
                    {!u.isActive && <Badge variant="gray" size="sm">Deactivated</Badge>}
                  </div>
                  <div className="text-xs text-fg-muted truncate">{u.email}</div>
                </div>
                <div className="flex items-center gap-1">
                  <Select aria-label={`Role of ${u.name}`} className="!h-7 !text-xs !py-0 w-40" disabled={busy || (lastAdmin)}
                    title={lastAdmin ? 'Last active admin — add another admin first' : 'Change role'}
                    value={u.roleRef?.id ?? org.roles.find(r => r.isSystem && r.legacyRole === u.role)?.id ?? ''}
                    onChange={e => {
                      const role = org.roles.find(r => r.id === e.target.value);
                      if (role) update.mutate({ orgId: org.id, userId: u.id, roleId: role.id }, { onSuccess: () => addToast(`${u.name} is now ${role.name}`, 'success') });
                    }}>
                    {!u.roleRef && !org.roles.some(r => r.isSystem && r.legacyRole === u.role) && <option value="">{ROLE_LABEL[u.role] ?? u.role}</option>}
                    {org.roles.map(r => <option key={r.id} value={r.id}>{r.name}{r.isSystem ? '' : ' (custom)'}</option>)}
                  </Select>
                  {u.isActive && (
                    <Button size="xs" variant="ghost" icon={<KeyRound size={12} />} disabled={busy} title="Send a set-password link"
                      onClick={() => pwLink.mutate({ orgId: org.id, userId: u.id }, { onSuccess: r => setLink({ link: r.setPasswordLink, who: u.email }) })}>Password link</Button>
                  )}
                  {isAdmin ? (
                    <Button size="xs" variant="ghost" icon={<ShieldOff size={12} />} disabled={busy || lastAdmin}
                      title={lastAdmin ? 'Last active admin — add another admin first' : 'Make a plain employee'}
                      onClick={() => update.mutate({ orgId: org.id, userId: u.id, admin: false }, { onSuccess: () => addToast(`${u.name} is no longer an admin`, 'success') })}>Remove admin</Button>
                  ) : u.isActive && (
                    <Button size="xs" variant="ghost" icon={<ShieldCheck size={12} />} disabled={busy}
                      onClick={() => update.mutate({ orgId: org.id, userId: u.id, admin: true }, { onSuccess: () => addToast(`${u.name} is now an admin`, 'success') })}>Make admin</Button>
                  )}
                  {u.isActive ? (
                    <Button size="xs" variant="ghost" icon={<UserX size={12} />} disabled={busy || lastAdmin}
                      title={lastAdmin ? 'Last active admin — add another admin first' : 'Stop this login from signing in'}
                      onClick={() => update.mutate({ orgId: org.id, userId: u.id, isActive: false }, { onSuccess: () => addToast(`${u.name} deactivated`, 'success') })}>Deactivate</Button>
                  ) : (
                    <Button size="xs" variant="ghost" icon={<UserCheck size={12} />} disabled={busy}
                      onClick={() => update.mutate({ orgId: org.id, userId: u.id, isActive: true }, { onSuccess: () => addToast(`${u.name} reactivated`, 'success') })}>Reactivate</Button>
                  )}
                </div>
              </div>
            );
          })}
        </Card>
      )}
    </section>
  );
}
