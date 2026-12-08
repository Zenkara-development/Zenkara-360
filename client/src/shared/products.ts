import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';

/**
 * What the platform admin lets an organization use: products (CRM, IT Desk,
 * HR, Payroll) and single features inside them or workspace tools, switched
 * off one by one. Mirror of server/src/utils/orgProducts.ts — keep the keys in
 * step. Anything switched off is hidden from the sidebar, its pages show a
 * notice, and the server refuses its API.
 */
export const PRODUCTS = ['CRM', 'IT_DESK', 'HR', 'PAYROLL'] as const;
export type Product = typeof PRODUCTS[number];

export const PRODUCT_INFO: Record<Product, { label: string; hint: string }> = {
  CRM:     { label: 'CRM',     hint: 'Contacts, leads, pipeline, quotes, invoices, campaigns' },
  IT_DESK: { label: 'IT Desk', hint: 'Tickets, categories, knowledge base, assets, changes, customer portal' },
  HR:      { label: 'HR',      hint: 'Attendance, leave, work reports, HR settings' },
  PAYROLL: { label: 'Payroll', hint: 'Salary runs and payslips (needs HR)' },
};

/** `product: null` = workspace tool, available whatever products are on. */
export interface FeatureDef { key: string; label: string; product: Product | null; routes: string[] }

export const FEATURES: FeatureDef[] = [
  { key: 'CRM_CONTACTS',  label: 'Contacts & accounts', product: 'CRM', routes: ['/crm/contacts'] },
  { key: 'CRM_LEADS',     label: 'Leads',               product: 'CRM', routes: ['/crm/leads'] },
  { key: 'CRM_PIPELINE',  label: 'Pipeline & deals',    product: 'CRM', routes: ['/crm/deals'] },
  { key: 'CRM_QUOTES',    label: 'Quotes',              product: 'CRM', routes: ['/quotes'] },
  { key: 'CRM_INVOICES',  label: 'Invoices',            product: 'CRM', routes: ['/invoices'] },
  { key: 'CRM_CAMPAIGNS', label: 'Campaigns',           product: 'CRM', routes: ['/campaigns'] },
  { key: 'IT_TICKETS',    label: 'Tickets & categories', product: 'IT_DESK', routes: ['/itdesk/tickets', '/itdesk/categories'] },
  { key: 'IT_KB',         label: 'Knowledge base',      product: 'IT_DESK', routes: ['/itdesk/articles'] },
  { key: 'IT_ASSETS',     label: 'Assets',              product: 'IT_DESK', routes: ['/itdesk/assets'] },
  { key: 'IT_CHANGES',    label: 'Change requests',     product: 'IT_DESK', routes: ['/change-requests'] },
  { key: 'IT_PORTAL',     label: 'Customer portal',     product: 'IT_DESK', routes: ['/portal-users'] },
  { key: 'HR_ATTENDANCE', label: 'Attendance',          product: 'HR', routes: ['/hr/attendance'] },
  { key: 'HR_LEAVE',      label: 'Leave',               product: 'HR', routes: ['/hr/leave'] },
  { key: 'HR_WORK_REPORTS', label: 'Work reports',      product: 'HR', routes: ['/work-reports'] },
  { key: 'INBOX',          label: 'Inbox (email & WhatsApp)', product: null, routes: ['/inbox'] },
  { key: 'CHAT',           label: 'Team chat',          product: null, routes: ['/chat'] },
  { key: 'AUTOMATION',     label: 'Automation & schedules', product: null, routes: ['/workflows'] },
  { key: 'AI_TOOLS',       label: 'AI Builder, AI Studio & Solution Builder', product: null, routes: ['/ai-builder', '/ai-studio', '/solution-builder'] },
  { key: 'ANALYTICS',      label: 'Analytics & reports pages', product: null, routes: ['/analytics', '/reports'] },
  { key: 'CUSTOM_MODULES', label: 'Custom modules',     product: null, routes: ['/custom-modules', '/modules'] },
  { key: 'WEB_FORMS',      label: 'Web forms',          product: null, routes: ['/web-forms'] },
  { key: 'IMPORT',         label: 'CSV import',         product: null, routes: ['/import'] },
  { key: 'SLACK',          label: 'Slack integration',  product: null, routes: ['/slack'] },
  { key: 'TEAMS',          label: 'Microsoft Teams integration', product: null, routes: ['/teams'] },
  { key: 'SSO',            label: 'Single sign-on & directory', product: null, routes: ['/directory-sso'] },
  { key: 'API_KEYS',       label: 'API keys',           product: null, routes: ['/api-keys'] },
];
const FEATURE_BY_KEY = new Map(FEATURES.map(f => [f.key, f]));

/* App paths owned by a whole product. Shared pages (people, org chart,
   calendar, approvals, admin) stay whatever is switched on. */
const PRODUCT_ROUTES: [string, Product][] = [
  ['/crm', 'CRM'], ['/quotes', 'CRM'], ['/invoices', 'CRM'], ['/campaigns', 'CRM'],
  ['/itdesk', 'IT_DESK'], ['/change-requests', 'IT_DESK'], ['/portal-users', 'IT_DESK'],
  ['/hr/attendance', 'HR'], ['/hr/leave', 'HR'], ['/hr/settings', 'HR'], ['/work-reports', 'HR'],
  ['/hr/payroll', 'PAYROLL'],
];
const FEATURE_ROUTES: [string, string][] = FEATURES.flatMap(f => f.routes.map(r => [r, f.key] as [string, string]));

function longest<T>(path: string, list: [string, T][]): T | null {
  let best: [string, T] | null = null;
  for (const entry of list) {
    const [prefix] = entry;
    if ((path === prefix || path.startsWith(prefix + '/')) && (!best || prefix.length > best[0].length)) best = entry;
  }
  return best ? best[1] : null;
}

export function productForRoute(path: string): Product | null { return longest(path, PRODUCT_ROUTES); }
export function featureForRoute(path: string): FeatureDef | null {
  const key = longest(path, FEATURE_ROUTES);
  return key ? FEATURE_BY_KEY.get(key) ?? null : null;
}

/** Name of what blocks this page for the org ("IT Desk", "Campaigns"), or null if it's allowed. */
export function blockedBy(path: string, products: readonly Product[], disabled: readonly string[]): string | null {
  const product = productForRoute(path);
  if (product && !products.includes(product)) return PRODUCT_INFO[product].label;
  const feature = featureForRoute(path);
  if (feature) {
    if (feature.product && !products.includes(feature.product)) return PRODUCT_INFO[feature.product].label;
    if (disabled.includes(feature.key)) return feature.label;
  }
  return null;
}

/** What's switched on for the signed-in user's organization. Everything while loading. */
export function useOrgProducts(enabled = true) {
  const q = useQuery({
    queryKey: ['org-products'],
    queryFn: () => api.get('/auth/products').then(r => r.data as { products: Product[]; disabledFeatures?: string[] }),
    staleTime: 60_000,
    enabled,
  });
  const products: readonly Product[] = q.data?.products ?? PRODUCTS;
  const disabled: readonly string[] = q.data?.disabledFeatures ?? [];
  return {
    products,
    disabledFeatures: disabled,
    // Not known yet — including while the query is still disabled because the
    // signed-in user hasn't loaded. A failed lookup counts as known (all on;
    // the server still enforces the real list).
    isLoading: q.data === undefined && !q.isError,
    has: (p: Product) => products.includes(p),
    featureOn: (key: string) => {
      const f = FEATURE_BY_KEY.get(key);
      return !disabled.includes(key) && (!f?.product || products.includes(f.product));
    },
    routeEnabled: (path: string) => blockedBy(path, products, disabled) === null,
    blockedBy: (path: string) => blockedBy(path, products, disabled),
  };
}
