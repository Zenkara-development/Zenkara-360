import { useState } from 'react';
import { Building2, Tags, Settings as SettingsIcon, LogOut, Plus, ChevronRight, CheckCircle2, Lock } from 'lucide-react';
import { Card, Badge, Toggle, PageHeader, PageBody, EmptyState, addToast } from '../../shared/components';
import { useUpdateOrgProducts, type PlatformOrgSummary } from '../../api/platformAdmin';
import { PRODUCT_INFO, FEATURES, type Product } from '../../shared/products';
import { NAV_SECTIONS } from '../../shared/layouts/AppLayout';
import { CATALOG, CATALOG_ITEMS, SWITCHABLE_COUNT } from './featureCatalog';

/** Built-in roles, with the menu role each one signs in with (roles that have
 *  no menu role of their own use Employee's menu plus their permissions). */
const ROLE_VIEWS: { key: string; label: string; menuRole: string; hrPerms?: boolean }[] = [
  { key: 'SUPER_ADMIN', label: 'Super Admin', menuRole: 'SUPER_ADMIN' },
  { key: 'EXECUTIVE', label: 'Executive', menuRole: 'EMPLOYEE' },
  { key: 'HR_MANAGER', label: 'HR Manager', menuRole: 'EMPLOYEE', hrPerms: true },
  { key: 'CRM_MANAGER', label: 'Sales Manager', menuRole: 'CRM_MANAGER' },
  { key: 'SALES_REP', label: 'Sales Rep', menuRole: 'SALES_REP' },
  { key: 'IT_MANAGER', label: 'IT Manager', menuRole: 'IT_MANAGER' },
  { key: 'IT_AGENT', label: 'IT Technician', menuRole: 'IT_AGENT' },
  { key: 'FINANCE', label: 'Finance', menuRole: 'EMPLOYEE' },
  { key: 'EMPLOYEE', label: 'Employee', menuRole: 'EMPLOYEE' },
];

/** App pages behind each catalog item that isn't a switchable feature. */
const ITEM_ROUTES: Record<string, string[]> = {
  HR_SETTINGS: ['/hr/settings'], PAYROLL: ['/hr/payroll'], DASHBOARD: ['/dashboard'], MY_WORK: ['/my-work'],
  CALENDAR: ['/calendar'], APPROVALS: ['/approvals'], PEOPLE: ['/people', '/hr/directory', '/hr/org'],
  ROLES: ['/admin/users', '/admin/roles', '/audit-logs'], SETTINGS: ['/branding', '/workspace', '/storage', '/billing'],
  ORG: ['/org-settings'],
};

/** Whether a role sees an app page in its menu — same rules as the org app's sidebar. */
function roleSees(route: string, r: typeof ROLE_VIEWS[number]): boolean {
  for (const s of NAV_SECTIONS) {
    const item = s.items.find(i => i.to === route);
    if (!item) continue;
    if (s.roles && !s.roles.includes(r.menuRole)) return false;
    return !item.roles || item.roles.includes(r.menuRole) || (!!r.hrPerms && !!item.perm?.startsWith('hr.'));
  }
  return true; // not a menu page (e.g. search, attachments): everyone
}

/** 'full' | 'part' | 'none' for each built-in role. */
export function roleAccessFor(id: string, feature?: string) {
  const routes = feature ? FEATURES.find(f => f.key === feature)?.routes ?? [] : ITEM_ROUTES[id] ?? [];
  return ROLE_VIEWS.map(r => {
    const seen = routes.filter(rt => roleSees(rt, r)).length;
    return { ...r, access: !routes.length || seen === routes.length ? 'full' as const : seen ? 'part' as const : 'none' as const };
  });
}

export type PlatformView = { kind: 'orgs' } | { kind: 'item'; id: string };

/**
 * Left panel of the platform admin console: the console's own pages, then
 * every product and feature of the app — so the platform admin can see what
 * exists, what each part does, and which organizations have it.
 */
export function PlatformSidebar({ view, onView, onNewOrg, onPricing, onSettings, onLogout, email }: {
  view: PlatformView; onView: (v: PlatformView) => void;
  onNewOrg: () => void; onPricing: () => void; onSettings: () => void; onLogout: () => void; email?: string;
}) {
  const [collapsed, setCollapsed] = useState<string[]>(['CORE']);
  const toggle = (id: string) => setCollapsed(c => c.includes(id) ? c.filter(x => x !== id) : [...c, id]);
  const active = (v: PlatformView) => v.kind === view.kind && (v.kind === 'orgs' || (view.kind === 'item' && v.id === view.id));
  const itemCls = (on: boolean) => `group relative w-full flex items-center gap-2.5 h-8 px-2.5 rounded-md text-[13px] text-left transition-colors ${on
    ? 'bg-sidebar-active text-sidebar-active-fg font-semibold'
    : 'font-medium text-sidebar-fg/90 hover:text-sidebar-fg hover:bg-sidebar-hover'}`;

  return (
    <aside className="hidden md:flex w-sidebar shrink-0 flex-col bg-sidebar border-r border-sidebar-line h-screen sticky top-0">
      <div className="px-4 h-topbar flex items-center border-b border-sidebar-line shrink-0">
        <div className="min-w-0">
          <p className="text-sidebar-fg font-semibold text-[13px] leading-tight">Platform Admin</p>
          <p className="text-sidebar-muted text-[11px] truncate">{CATALOG_ITEMS.length} features · {SWITCHABLE_COUNT} switchable</p>
        </div>
      </div>
      <nav className="flex-1 px-2.5 py-3 overflow-y-auto sidebar-scroll">
        <button type="button" className={itemCls(active({ kind: 'orgs' }))} onClick={() => onView({ kind: 'orgs' })}>
          <Building2 size={15} className="shrink-0 text-indigo-500" /> <span className="truncate">Organizations</span>
        </button>
        <button type="button" className={itemCls(false)} onClick={onNewOrg}>
          <Plus size={15} className="shrink-0 text-emerald-500" /> <span className="truncate">New organization</span>
        </button>
        <button type="button" className={itemCls(false)} onClick={onPricing}>
          <Tags size={15} className="shrink-0 text-amber-500" /> <span className="truncate">Pricing</span>
        </button>
        <button type="button" className={itemCls(false)} onClick={onSettings}>
          <SettingsIcon size={15} className="shrink-0 text-slate-400" /> <span className="truncate">Platform settings</span>
        </button>

        {CATALOG.map(g => {
          const isCollapsed = collapsed.includes(g.id) && !(view.kind === 'item' && g.items.some(i => i.id === view.id));
          return (
            <div key={g.id} className="mt-4">
              <button type="button" onClick={() => toggle(g.id)} aria-expanded={!isCollapsed}
                className="group/sec w-full flex items-center gap-1 px-2.5 mb-1 text-[10.5px] font-semibold text-sidebar-heading uppercase tracking-[0.08em] hover:text-sidebar-muted">
                <span className="truncate">{g.label}</span>
                <span className="ml-auto normal-case tracking-normal font-normal">{g.items.length}</span>
                <ChevronRight size={11} className={`shrink-0 transition-transform ${isCollapsed ? '' : 'rotate-90'}`} />
              </button>
              {!isCollapsed && g.items.map(i => {
                const Icon = i.icon;
                const on = active({ kind: 'item', id: i.id });
                return (
                  <button key={i.id} type="button" className={itemCls(on)} onClick={() => onView({ kind: 'item', id: i.id })}>
                    {on && <span className="absolute left-0 top-1/2 -translate-y-1/2 h-4 w-[3px] rounded-full bg-accent" aria-hidden="true" />}
                    <Icon size={15} className={`shrink-0 ${on ? 'text-sidebar-active-fg' : i.tint}`} />
                    <span className="truncate">{i.label}</span>
                  </button>
                );
              })}
            </div>
          );
        })}
      </nav>
      <div className="border-t border-sidebar-line px-3 py-3 shrink-0">
        <p className="text-[12px] text-sidebar-fg truncate px-1 mb-1">{email}</p>
        <button type="button" onClick={onLogout} className="flex items-center gap-2 px-1 text-[13px] text-sidebar-fg/80 hover:text-sidebar-fg">
          <LogOut size={14} /> Sign out
        </button>
      </div>
    </aside>
  );
}

/** What an item is, what it does, and a switch per organization. */
export function FeatureView({ id, orgs, onOpenOrg }: { id: string; orgs: PlatformOrgSummary[]; onOpenOrg: (orgId: string) => void }) {
  const item = CATALOG_ITEMS.find(i => i.id === id);
  const update = useUpdateOrgProducts();
  if (!item) return <PageBody><EmptyState icon={<Building2 />} title="Not found" description="That feature isn't in the catalog." /></PageBody>;
  const Icon = item.icon;
  const kind: 'feature' | 'product' | 'core' = item.feature ? 'feature' : item.product ? 'product' : 'core';

  const stateFor = (o: PlatformOrgSummary): { on: boolean; locked?: string } => {
    const products = o.enabledProducts ?? [];
    if (kind === 'core') return { on: true, locked: 'Always on' };
    if (item.product && !products.includes(item.product)) {
      return kind === 'product'
        ? { on: false, locked: item.product === 'PAYROLL' && !products.includes('HR') ? 'Needs HR' : undefined }
        : { on: false, locked: `${PRODUCT_INFO[item.product].label} is off` };
    }
    if (kind === 'product') return { on: true };
    return { on: !(o.disabledFeatures ?? []).includes(item.feature!) };
  };

  const flip = (o: PlatformOrgSummary, on: boolean) => {
    let products = [...(o.enabledProducts ?? [])] as Product[];
    let disabled = [...(o.disabledFeatures ?? [])];
    if (kind === 'product') {
      products = on ? [...products, item.product!] : products.filter(p => p !== item.product);
      if (!products.includes('HR')) products = products.filter(p => p !== 'PAYROLL');
      if (products.length === 0) { addToast('Keep at least one product switched on', 'error'); return; }
    } else {
      disabled = on ? disabled.filter(k => k !== item.feature) : [...disabled, item.feature!];
    }
    update.mutate({ id: o.id, products, disabledFeatures: disabled }, {
      onSuccess: () => addToast(`${item.label} ${on ? 'switched on' : 'switched off'} for ${o.name}`, 'success'),
      onError: (e: any) => addToast(e?.response?.data?.error || 'Could not change it', 'error'),
    });
  };

  const onCount = orgs.filter(o => stateFor(o).on).length;

  return (
    <>
      <PageHeader title={item.label} subtitle={`${item.group.label} · ${item.summary}`} />
      <PageBody>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <Card className="lg:col-span-1 space-y-3">
            <div className="flex items-center gap-2">
              <span className="w-9 h-9 rounded-lg bg-surface-sunken flex items-center justify-center"><Icon size={18} className={item.tint} /></span>
              <div>
                <p className="font-semibold text-fg">{item.label}</p>
                <p className="text-xs text-fg-muted">{item.group.label}</p>
              </div>
            </div>
            <div>
              <p className="text-xs font-semibold text-fg-muted uppercase mb-1.5">What it does</p>
              <ul className="space-y-1.5">
                {item.functions.map(f => (
                  <li key={f} className="flex gap-2 text-sm text-fg"><CheckCircle2 size={14} className="text-success mt-0.5 shrink-0" />{f}</li>
                ))}
              </ul>
            </div>
            <div className="border-t border-line-subtle pt-2">
              <p className="text-xs font-semibold text-fg-muted uppercase mb-1.5">Who can use it</p>
              <div className="flex flex-wrap gap-1.5">
                {roleAccessFor(item.id, item.feature).map(r => (
                  <Badge key={r.key} size="sm" variant={r.access === 'full' ? 'green' : r.access === 'part' ? 'yellow' : 'gray'}>
                    <span className={r.access === 'none' ? 'line-through opacity-70' : ''}>{r.label}</span>{r.access === 'part' ? ' · part' : ''}
                  </Badge>
                ))}
              </div>
              <p className="text-[11px] text-fg-muted mt-1.5">Built-in roles, by the menu each one sees. Which records they see inside is set in the organization's Roles &amp; Permissions.</p>
            </div>
            <p className="text-xs text-fg-muted border-t border-line-subtle pt-2">
              {kind === 'feature' && <>Can be switched on or off for each organization{item.product ? <>, while {PRODUCT_INFO[item.product].label} is on</> : null}.</>}
              {kind === 'product' && <>Comes with the {PRODUCT_INFO[item.product!].label} product — switching it here switches the whole product.</>}
              {kind === 'core' && <>Part of every organization; it can't be switched off.</>}
            </p>
          </Card>

          <Card padding="none" className="lg:col-span-2 overflow-hidden">
            <div className="px-4 py-3 border-b border-line-subtle flex items-center justify-between">
              <p className="text-sm font-semibold text-fg">Organizations</p>
              <Badge variant={onCount === orgs.length ? 'green' : 'yellow'} size="sm">On for {onCount} of {orgs.length}</Badge>
            </div>
            {orgs.length === 0 ? (
              <div className="p-4"><EmptyState icon={<Building2 />} title="No organizations yet" description="Create one from the left panel." /></div>
            ) : (
              <div className="divide-y divide-line-subtle">
                {orgs.map(o => {
                  const s = stateFor(o);
                  const busy = update.isPending && update.variables?.id === o.id;
                  return (
                    <div key={o.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                      <button type="button" className="min-w-0 text-left" onClick={() => onOpenOrg(o.id)}>
                        <p className="text-sm font-medium text-fg truncate hover:underline">{o.branding?.companyName || o.name}</p>
                        <p className="text-xs text-fg-muted truncate">{o.admins.find(a => a.isActive)?.email ?? 'No admin'} · {o.counts.users} users</p>
                      </button>
                      {s.locked ? (
                        <span className="inline-flex items-center gap-1 text-xs text-fg-muted"><Lock size={12} />{s.locked}</span>
                      ) : (
                        <Toggle checked={s.on} disabled={busy} onChange={on => flip(o, on)} label={<span className="text-xs text-fg-muted font-normal">{s.on ? 'On' : 'Off'}</span>} />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>
      </PageBody>
    </>
  );
}
