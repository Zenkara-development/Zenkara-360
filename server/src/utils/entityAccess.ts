import { prisma } from './prisma';
import { AppError } from '../middleware/errorHandler';

// Shared by every polymorphic (entityType + entityId) feature — Comments and
// Attachments today. Single source of truth for which Prisma model backs
// each EntityType value, so adding a new entity type to one doesn't
// silently leave the other out of sync.
export const ENTITY_MODEL: Record<string, {
  findFirst: (args: any) => Promise<any>;
  /** Used by entityCleanup's orphan sweep to ask "which of these ids still exist?". */
  findMany: (args: any) => Promise<any>;
}> = {
  DEAL: prisma.deal,
  TICKET: prisma.ticket,
  CONTACT: prisma.contact,
  LEAD: prisma.lead,
  ACCOUNT: prisma.account,
  CHANGE_REQUEST: prisma.changeRequest,
  QUOTE: prisma.quote,
  ASSET: prisma.asset,
  CAMPAIGN: prisma.campaign,
  // Added with the people/task/approval platform. Every EntityType enum value
  // needs an entry here or polymorphic comments/attachments 404 for that type.
  EMPLOYEE: prisma.employee,
  TASK: prisma.task,
  APPROVAL_REQUEST: prisma.approvalRequest,
  DEPARTMENT: prisma.department,
  INVOICE: prisma.invoice,
};

/** Confirms the referenced Deal/Ticket/Contact/etc. actually belongs to the
 * caller's org before any polymorphic read/write touches it — a guessed
 * entityId from another tenant must never resolve to real data. */
export async function assertEntityInOrg(entityType: string, entityId: string, orgId: string): Promise<void> {
  const model = ENTITY_MODEL[entityType];
  const record = model && await model.findFirst({ where: { id: entityId, orgId }, select: { id: true } });
  if (!record) throw new AppError(404, 'Not found');
}

/** Foreign keys a client may send in a create/update body, and the model each points at. */
const REF_MODEL: Record<string, { model: { findFirst: (args: any) => Promise<any> }; label: string }> = {
  contactId: { model: prisma.contact, label: 'Contact' },
  accountId: { model: prisma.account, label: 'Account' },
  dealId: { model: prisma.deal, label: 'Deal' },
  leadId: { model: prisma.lead, label: 'Lead' },
  ticketId: { model: prisma.ticket, label: 'Ticket' },
  assignedTo: { model: prisma.user, label: 'Assignee' },
};

/**
 * Rejects any foreign-key id in a request body that belongs to another org.
 * Without this, e.g. POST /crm/leads { contactId: <org B's contact> } linked
 * the lead to org B's contact — leaking its name/email back through the lead
 * and letting a later lead update overwrite it. Null/undefined values (unset
 * or cleared links) are fine and skipped.
 */
export async function assertRefsInOrg(orgId: string, body: Record<string, unknown>, keys: (keyof typeof REF_MODEL)[]): Promise<void> {
  for (const key of keys) {
    const id = body[key];
    if (id === undefined || id === null || id === '') continue;
    if (typeof id !== 'string') throw new AppError(400, `${key} must be a string`);
    const { model, label } = REF_MODEL[key];
    const found = await model.findFirst({ where: { id, orgId }, select: { id: true } });
    if (!found) throw new AppError(400, `${label} not found in your organization`);
  }
}
