import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { AppError } from '../middleware/errorHandler';
import { ensureEmployeeForUser } from './employeeProvisioning';
import { sendMail, emailTemplates } from './mailer';

/**
 * Creating organizations and their admins. Shared by the public signup
 * approval link (auth.controller.ts) and the platform admin console
 * (platform-admin/platformAdmin.controller.ts), so both create exactly the
 * same thing: an Organization, its first SUPER_ADMIN login, and that admin's
 * employee record.
 */

const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173';

export function slugify(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'org';
}

export async function uniqueSlug(base: string) {
  let slug = base;
  let i = 1;
  while (await prisma.organization.findUnique({ where: { slug } })) {
    slug = `${base}-${i++}`;
  }
  return slug;
}

export const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

/** A password nobody knows — the admin sets their own through a set-password link. */
export function unusablePasswordHash() {
  return bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);
}

export async function createOrgWithAdmin(input: {
  orgName: string;
  adminName: string;
  adminEmail: string;
  passwordHash: string;
  timezone?: string;
  currency?: string;
}) {
  const existing = await prisma.user.findUnique({ where: { email: input.adminEmail } });
  if (existing) throw new AppError(409, 'That email already has a login');

  const slug = await uniqueSlug(slugify(input.orgName));
  const { user, org } = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const org = await tx.organization.create({
      data: {
        name: input.orgName, slug,
        ...(input.timezone ? { timezone: input.timezone } : {}),
        ...(input.currency ? { currency: input.currency } : {}),
      },
    });
    const user = await tx.user.create({
      data: { name: input.adminName, email: input.adminEmail, passwordHash: input.passwordHash, role: 'SUPER_ADMIN', orgId: org.id },
      select: { id: true, name: true, email: true, role: true, orgId: true },
    });
    return { user, org };
  });
  // The founder is staff too — without this their own org has an employee
  // list that doesn't contain them.
  await ensureEmployeeForUser(user.id);
  return { user, org };
}

/**
 * A one-time "set your password" link, valid for `days`. Uses the same
 * table and /reset-password page as "forgot password". Earlier unused links
 * for the user stop working.
 */
export async function issueSetPasswordLink(userId: string, days = 7): Promise<string> {
  await prisma.passwordResetToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: new Date() } });
  const raw = crypto.randomBytes(32).toString('hex');
  await prisma.passwordResetToken.create({
    data: { userId, tokenHash: hashToken(raw), expiresAt: new Date(Date.now() + days * 86_400_000) },
  });
  return `${FRONTEND_URL}/reset-password?token=${raw}`;
}

/** Emails a set-password link for a new admin. Fire-and-forget; the link is also returned to the platform admin. */
export function mailAdminWelcome(to: string, name: string, orgName: string, link: string, orgId: string) {
  sendMail({
    to,
    subject: `You're the admin of ${orgName}`,
    html: `<p>Hi <strong>${escapeHtml(name)}</strong>,</p>
<p>You have been made an administrator of <strong>${escapeHtml(orgName)}</strong>. Set your password to sign in (the link works for 7 days):</p>
<p><a href="${link}">Set my password</a></p>
<p style="color:#6b7280;font-size:13px">Or copy this link: <code>${link}</code></p>`,
    orgId,
  } as any).catch(() => {});
}

/** Approve or reject a pending signup request. Approving creates the org with the requester as its admin. */
export async function decideSignupRequest(requestId: string, action: 'approve' | 'reject') {
  const request = await prisma.orgSignupRequest.findUnique({ where: { id: requestId } });
  if (!request) throw new AppError(404, 'Signup request not found');
  if (request.status !== 'PENDING') throw new AppError(400, `Request already ${request.status.toLowerCase()}`);

  if (action === 'reject') {
    await prisma.orgSignupRequest.update({ where: { id: request.id }, data: { status: 'REJECTED', decidedAt: new Date() } });
    return { status: 'REJECTED' as const };
  }

  // Re-check — email could've been registered by another route since the request was submitted
  const existing = await prisma.user.findUnique({ where: { email: request.email } });
  if (existing) {
    await prisma.orgSignupRequest.update({ where: { id: request.id }, data: { status: 'REJECTED', decidedAt: new Date() } });
    throw new AppError(409, 'Email was already registered elsewhere — request auto-rejected');
  }

  const { user, org } = await createOrgWithAdmin({
    orgName: request.organizationName, adminName: request.name, adminEmail: request.email, passwordHash: request.passwordHash,
  });
  await prisma.orgSignupRequest.update({ where: { id: request.id }, data: { status: 'APPROVED', decidedAt: new Date() } });

  // orgId included for consistency, though a just-created org will always
  // fall through to the platform mailer here (no EmailAccount yet).
  sendMail({ ...emailTemplates.orgSignupApproved(user.email, user.name, org.name, `${FRONTEND_URL}/login`), orgId: org.id }).catch(() => {});
  return { status: 'APPROVED' as const, org: { id: org.id, name: org.name, slug: org.slug }, user };
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}
