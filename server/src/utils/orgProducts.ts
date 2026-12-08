import { prisma } from './prisma';
import { AppError } from '../middleware/errorHandler';

/**
 * What an organization may use, as decided by the platform admin:
 *  - products (Organization.enabledProducts): CRM, IT Desk, HR, Payroll;
 *  - single features inside them, or workspace tools, switched off one by one
 *    (Organization.disabledFeatures), e.g. CRM_CAMPAIGNS, IT_ASSETS, CHAT.
 *
 * Anything switched off is hidden in the app and its API answers 403; nothing
 * is deleted, so switching it back on brings everything back.
 *
 * Checked on every authenticated request (middleware/authenticate.ts), so it
 * is cached briefly like utils/orgStatus.ts. The client mirror is
 * client/src/shared/products.ts — keep the keys in step.
 */

export const PRODUCTS = ['CRM', 'IT_DESK', 'HR', 'PAYROLL'] as const;
export type Product = typeof PRODUCTS[number];
export const PRODUCT_LABELS: Record<Product, string> = { CRM: 'CRM', IT_DESK: 'IT Desk', HR: 'HR', PAYROLL: 'Payroll' };
export const PRODUCT_DISABLED_CODE = 'PRODUCT_DISABLED';
export const FEATURE_DISABLED_CODE = 'FEATURE_DISABLED';

/** `product: null` = a workspace tool, available whatever products are on. */
export interface FeatureDef { key: string; label: string; product: Product | null; api: string[] }

export const FEATURES: FeatureDef[] = [
  // CRM
  { key: 'CRM_CONTACTS',  label: 'Contacts & accounts', product: 'CRM', api: ['/api/crm/contacts', '/api/crm/accounts', '/api/crm/activities'] },
  { key: 'CRM_LEADS',     label: 'Leads',               product: 'CRM', api: ['/api/crm/leads'] },
  { key: 'CRM_PIPELINE',  label: 'Pipeline & deals',    product: 'CRM', api: ['/api/crm/deals', '/api/crm/pipelines'] },
  { key: 'CRM_QUOTES',    label: 'Quotes',              product: 'CRM', api: ['/api/quotes', '/api/templates/quotes'] },
  { key: 'CRM_INVOICES',  label: 'Invoices',            product: 'CRM', api: ['/api/invoices'] },
  { key: 'CRM_CAMPAIGNS', label: 'Campaigns',           product: 'CRM', api: ['/api/campaigns'] },
  // IT Desk
  { key: 'IT_TICKETS',    label: 'Tickets & categories', product: 'IT_DESK', api: ['/api/itdesk/tickets', '/api/itdesk/categories', '/api/itdesk/sla-policies', '/api/itdesk/time-tracking'] },
  { key: 'IT_KB',         label: 'Knowledge base',      product: 'IT_DESK', api: ['/api/itdesk/articles'] },
  { key: 'IT_ASSETS',     label: 'Assets',              product: 'IT_DESK', api: ['/api/itdesk/assets'] },
  { key: 'IT_CHANGES',    label: 'Change requests',     product: 'IT_DESK', api: ['/api/change-requests'] },
  { key: 'IT_PORTAL',     label: 'Customer portal',     product: 'IT_DESK', api: ['/api/portal-users'] },
  // HR
  { key: 'HR_ATTENDANCE', label: 'Attendance',          product: 'HR', api: ['/api/hr/attendance'] },
  { key: 'HR_LEAVE',      label: 'Leave',               product: 'HR', api: ['/api/hr/leave'] },
  { key: 'HR_WORK_REPORTS', label: 'Work reports',      product: 'HR', api: ['/api/work-reports'] },
  // Workspace tools
  { key: 'INBOX',          label: 'Inbox (email & WhatsApp)', product: null, api: ['/api/inbox'] },
  { key: 'CHAT',           label: 'Team chat',          product: null, api: ['/api/chat'] },
  { key: 'AUTOMATION',     label: 'Automation & schedules', product: null, api: ['/api/workflows', '/api/schedules'] },
  { key: 'AI_TOOLS',       label: 'AI Builder, AI Studio & Solution Builder', product: null, api: [] },
  { key: 'ANALYTICS',      label: 'Analytics & reports pages', product: null, api: ['/api/analytics'] },
  { key: 'CUSTOM_MODULES', label: 'Custom modules',     product: null, api: ['/api/custom-modules'] },
  { key: 'WEB_FORMS',      label: 'Web forms',          product: null, api: ['/api/web-forms'] },
  { key: 'IMPORT',         label: 'CSV import',         product: null, api: ['/api/import'] },
  { key: 'SLACK',          label: 'Slack integration',  product: null, api: ['/api/slack'] },
  { key: 'TEAMS',          label: 'Microsoft Teams integration', product: null, api: ['/api/teams'] },
  { key: 'SSO',            label: 'Single sign-on & directory', product: null, api: ['/api/directory'] },
  { key: 'API_KEYS',       label: 'API keys',           product: null, api: ['/api/api-keys'] },
];
export const FEATURE_KEYS = FEATURES.map(f => f.key);
const FEATURE_BY_KEY = new Map(FEATURES.map(f => [f.key, f]));

/* API path prefixes owned by each product (whole product). Shared pieces
   (people, org chart, org structure, calendar, approvals, settings) stay
   available whatever is switched on. Longest prefix wins. */
const PRODUCT_PREFIXES: [string, Product][] = [
  ['/api/crm/', 'CRM'],
  ['/api/quotes', 'CRM'],
  ['/api/invoices', 'CRM'],
  ['/api/campaigns', 'CRM'],
  ['/api/templates/quotes', 'CRM'],
  ['/api/itdesk/', 'IT_DESK'],
  ['/api/change-requests', 'IT_DESK'],
  ['/api/portal-users', 'IT_DESK'],
  ['/api/hr/attendance', 'HR'],
  ['/api/hr/leave', 'HR'],
  ['/api/work-reports', 'HR'],
  ['/api/hr/payroll', 'PAYROLL'],
];
const FEATURE_PREFIXES: [string, string][] = FEATURES.flatMap(f => f.api.map(p => [p, f.key] as [string, string]));

function matches(path: string, prefix: string): boolean {
  if (prefix.endsWith('/')) return path.startsWith(prefix);
  return path === prefix || path.startsWith(prefix + '/') || path.startsWith(prefix + '?');
}
function longest<T>(path: string, list: [string, T][]): T | null {
  let best: [string, T] | null = null;
  for (const entry of list) if (matches(path, entry[0]) && (!best || entry[0].length > best[0].length)) best = entry;
  return best ? best[1] : null;
}

export function productForPath(path: string): Product | null { return longest(path, PRODUCT_PREFIXES); }
export function featureForPath(path: string): string | null { return longest(path, FEATURE_PREFIXES); }

/** Keeps only known products, and drops Payroll when HR is off. */
export function normaliseProducts(list: string[]): Product[] {
  const set = new Set(list.filter((p): p is Product => (PRODUCTS as readonly string[]).includes(p)));
  if (!set.has('HR')) set.delete('PAYROLL');
  return PRODUCTS.filter(p => set.has(p));
}
/** Keeps only known feature keys, in catalog order. */
export function normaliseFeatures(list: string[]): string[] {
  const set = new Set(list);
  return FEATURE_KEYS.filter(k => set.has(k));
}

export interface OrgAccess { products: Product[]; disabledFeatures: string[] }
const ALL_ON: OrgAccess = { products: [...PRODUCTS], disabledFeatures: [] };

const TTL_MS = 30_000;
const cache = new Map<string, OrgAccess & { at: number }>();

export async function orgAccess(orgId: string): Promise<OrgAccess> {
  const hit = cache.get(orgId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit;
  try {
    const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { enabledProducts: true, disabledFeatures: true } });
    const access = org
      ? { products: normaliseProducts(org.enabledProducts), disabledFeatures: normaliseFeatures(org.disabledFeatures) }
      : { ...ALL_ON };
    cache.set(orgId, { ...access, at: Date.now() });
    return access;
  } catch (err: any) {
    // Column not there yet (migration pending) → everything stays on.
    if (err?.code === 'P2022' || err?.code === 'P2021') return { ...ALL_ON };
    throw err;
  }
}

/** Products switched on for the org (kept for callers that only need products). */
export async function orgProducts(orgId: string): Promise<Product[]> {
  return (await orgAccess(orgId)).products;
}

export function invalidateOrgProducts(orgId: string): void {
  cache.delete(orgId);
}

/** The error to answer with when `path` is switched off for this org, else null. */
export function accessError(path: string, access: OrgAccess): AppError | null {
  const product = productForPath(path);
  if (product && !access.products.includes(product)) return productDisabledError(product);
  const feature = featureForPath(path);
  if (feature) {
    const def = FEATURE_BY_KEY.get(feature)!;
    if (def.product && !access.products.includes(def.product)) return productDisabledError(def.product);
    if (access.disabledFeatures.includes(feature)) {
      const e = new AppError(403, `${def.label} is not enabled for your organization. Contact the platform administrator.`);
      (e as any).code = FEATURE_DISABLED_CODE;
      return e;
    }
  }
  return null;
}

/** True when the path belongs to a product or feature at all (so the lookup is worth doing). */
export function isGatedPath(path: string): boolean {
  return !!productForPath(path) || !!featureForPath(path);
}

export function productDisabledError(product: Product): AppError {
  const e = new AppError(403, `${PRODUCT_LABELS[product]} is not enabled for your organization. Contact the platform administrator.`);
  (e as any).code = PRODUCT_DISABLED_CODE;
  return e;
}
