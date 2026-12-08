/**
 * "Which records may this person see or change?" as a Prisma where-fragment,
 * from their role's scope (Roles & Permissions): ALL, TEAM (them + their
 * reports), DEPARTMENT, OWN or NONE.
 *
 * Always combine it with the tenancy filter and keep it apart from the
 * caller's own OR (search etc.):  `{ orgId, AND: [await recordScope(...)] }`.
 *
 * Built-in defaults: Sales Reps see their own contacts, leads, deals and
 * quotes; IT Technicians see tickets assigned to them, unassigned ones (the
 * queue) and their own requests; everyone else outside IT sees the tickets
 * they raised. Managers and admins see everything.
 */
import { getPermCtx, scopeFor, scopedWhere, type PermCtx, type Scope } from './permissions';

export type ScopedResource = 'contact' | 'account' | 'lead' | 'deal' | 'quote' | 'ticket';
type Action = 'read' | 'update' | 'delete';

const MODULE: Record<ScopedResource, string> = {
  contact: 'crm', account: 'crm', lead: 'crm', deal: 'crm', quote: 'crm', ticket: 'itdesk',
};

const NO_ACCESS = { id: '__no_access__' };

export async function recordScope(
  user: { id: string; orgId: string; role: string },
  resource: ScopedResource,
  action: Action = 'read',
): Promise<Record<string, unknown>> {
  const ctx = await getPermCtx(user);
  const key = `${MODULE[resource]}.${resource}.${action}`;
  if (resource === 'ticket') return ticketScope(ctx, scopeFor(ctx, key));
  return scopedWhere(ctx, resource, key);
}

/** Tickets have two "owners": who raised it and who works it. */
function ticketScope(ctx: PermCtx, scope: Scope): Record<string, unknown> {
  if (scope === 'ALL') return {};
  if (scope === 'NONE') return NO_ACCESS;
  const people = scope === 'OWN' ? [ctx.userId] : [ctx.userId, ...ctx.reportUserIds];
  const ors: Record<string, unknown>[] = [{ requesterId: { in: people } }, { assignedTo: { in: people } }];
  // Technicians pick work up from the shared queue.
  if (ctx.role === 'IT_AGENT' || ctx.roleKey === 'IT_AGENT') ors.push({ assignedTo: null });
  return { OR: ors };
}
