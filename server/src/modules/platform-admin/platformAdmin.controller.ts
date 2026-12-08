import { testConnection } from '../../utils/s3Storage';
import { Response, NextFunction, Request } from 'express';
import { z } from 'zod';
import { optionalField, optionalText, emailField } from '../../utils/zodHelpers';
import { hashPassword } from '../../utils/password';
import { Prisma } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import { normaliseModules, getPricingConfig, savePricingOverride, DEFAULT_PRICING, PricingOverride } from '../../utils/pricing';
import { AppError } from '../../middleware/errorHandler';
import { AuthRequest } from '../../middleware/authenticate';
import { getHostedStorageUsageBytes, invalidateLicenseCache } from '../../utils/licensing';
import { getSendCounts, getSendCountsForOrgs } from '../../utils/usageTracking';
import { getPlatformStorageConfig, getPlatformSettingsForAdmin, upsertPlatformSettings } from '../../utils/platformSettings';
import { PLANS } from '../../utils/stripe';
import { secretsMatch } from '../../utils/crypto';
import { logAction } from '../../utils/auditLog';
import { PRODUCTS, FEATURE_KEYS, normaliseProducts, normaliseFeatures, invalidateOrgProducts } from '../../utils/orgProducts';
import { invalidatePermCtx } from '../../utils/permissions';
import { ensureEmployeeForUser } from '../../utils/employeeProvisioning';
import { invalidateOrgStatus } from '../../utils/orgStatus';
import {
  createOrgWithAdmin, decideSignupRequest, issueSetPasswordLink, mailAdminWelcome, unusablePasswordHash,
} from '../../utils/orgProvisioning';

const GB = 1024 * 1024 * 1024;
/** Quota computed inline from the plan (same numbers licensing.ts's getStorageQuotaBytes uses) rather than
 * calling that helper directly — it upserts a default Subscription row as a side effect on every call, which
 * would fire once per org on every admin page load. Read-only here on purpose. */
function storageQuotaBytesForPlan(plan: string): number {
  return ((PLANS as Record<string, { storageQuotaGB: number }>)[plan]?.storageQuotaGB ?? 0) * GB;
}

/**
 * POST /platform/bootstrap — creates (or promotes) the first PLATFORM_ADMIN
 * account. Gated by a shared secret header rather than a login session, same
 * pattern as demo.controller.ts's resetDemo(): if PLATFORM_BOOTSTRAP_SECRET
 * isn't set, the endpoint 404s so its existence isn't observable on a
 * deployment where nobody set the secret yet.
 *
 * Idempotent by email — safe to re-run (e.g. to reset the password) without
 * creating duplicate accounts. orgId is left null: PLATFORM_ADMIN users are
 * not scoped to any Organization (see schema.prisma UserRole comment).
 */
const BootstrapSchema = z.object({
  email: emailField(),
  password: z.string().min(8),
  name: z.string().min(1),
});

export async function bootstrap(req: Request, res: Response, next: NextFunction) {
  try {
    const configuredSecret = process.env.PLATFORM_BOOTSTRAP_SECRET;
    if (!configuredSecret) throw new AppError(404, 'Not found');

    const providedSecret = req.header('x-platform-bootstrap-secret');
    // Constant-time — this header mints a PLATFORM_ADMIN, the most valuable
    // secret comparison in the codebase. See secretsMatch() in utils/crypto.ts.
    if (!secretsMatch(providedSecret, configuredSecret)) {
      throw new AppError(404, 'Not found');
    }

    const { email, password, name } = BootstrapSchema.parse(req.body);
    const passwordHash = await hashPassword(password);

    const user = await prisma.user.upsert({
      where: { email },
      update: { role: 'PLATFORM_ADMIN', orgId: null, passwordHash, isActive: true },
      create: { email, name, passwordHash, role: 'PLATFORM_ADMIN', orgId: null },
    });

    res.json({ success: true, id: user.id, email: user.email });
  } catch (err) { next(err); }
}

/**
 * GET /platform/orgs — every Organization with the license/branding/sending
 * fields a platform operator needs at a glance. Deliberately omits secrets
 * (EmailAccount.password, WhatsAppConfig.authToken/accountSid) — only
 * connection status and the non-secret identifying fields are surfaced.
 */
export async function listOrgs(_req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgs = await prisma.organization.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        subscription: true,
        branding: true,
        emailAccount: { select: { email: true, smtpHost: true, lastSyncAt: true } },
        whatsAppConfig: { select: { phoneNumber: true, notifyNumber: true } },
        storageConfig: { select: { provider: true, connectedEmail: true } },
        _count: { select: { users: true, contacts: true, tickets: true } },
        users: { where: { role: 'SUPER_ADMIN' }, select: { name: true, email: true, isActive: true }, orderBy: { createdAt: 'asc' } },
      },
    });

    // Attachment usage requires an aggregate query per org — read-only, run in parallel.
    // Send counts are a single batched groupBy across every org (see getSendCountsForOrgs).
    const [usageByOrg, sendCountsByOrg] = await Promise.all([
      Promise.all(orgs.map(o => getHostedStorageUsageBytes(o.id))),
      getSendCountsForOrgs(orgs.map(o => o.id)),
    ]);

    res.json(orgs.map((o, i) => {
      const plan = o.subscription?.plan ?? 'FREE';
      const overrideGb = (o.subscription as any)?.storageQuotaOverrideGb;
      const quotaBytes = overrideGb !== null && overrideGb !== undefined
        ? overrideGb * 1024 * 1024 * 1024
        : storageQuotaBytesForPlan(plan);
      return {
        id: o.id,
        name: o.name,
        slug: o.slug,
        plan,
        status: o.status,
        enabledProducts: normaliseProducts(o.enabledProducts),
        disabledFeatures: normaliseFeatures(o.disabledFeatures),
        suspendedAt: o.suspendedAt,
        suspendedReason: o.suspendedReason,
        admins: o.users,
        createdAt: o.createdAt,
        subscription: o.subscription
          ? {
              plan: o.subscription.plan,
              status: o.subscription.status,
              seats: o.subscription.seats,
              currentPeriodEnd: o.subscription.currentPeriodEnd,
              cancelAtPeriodEnd: o.subscription.cancelAtPeriodEnd,
              stripeCustomerId: o.subscription.stripeCustomerId,
              storageQuotaOverrideGb: (o.subscription as any).storageQuotaOverrideGb ?? null,
              aiTokenLimitMonthly: (o.subscription as any).aiTokenLimitMonthly ?? null,
            }
          : null,
        branding: o.branding
          ? {
              companyName: o.branding.companyName,
              logoUrl: o.branding.logoUrl,
              primaryColor: o.branding.primaryColor,
              supportEmail: o.branding.supportEmail,
            }
          : null,
        emailSending: {
          connected: !!o.emailAccount,
          email: o.emailAccount?.email ?? null,
          smtpHost: o.emailAccount?.smtpHost ?? null,
          lastSyncAt: o.emailAccount?.lastSyncAt ?? null,
        },
        whatsappSending: {
          connected: !!o.whatsAppConfig,
          phoneNumber: o.whatsAppConfig?.phoneNumber ?? null,
          notifyNumber: o.whatsAppConfig?.notifyNumber ?? null,
        },
        // "License" for attachments: which storage the org is on. `provider`
        // is null when nothing's explicitly connected — since storage.ts now
        // auto-falls-back an unconnected org straight to our hosted S3 (see
        // uploadAttachment), usedBytes is computed unconditionally: an org
        // can have real hosted usage purely from the fallback, with no
        // StorageConfig row ever created.
        storageLicense: {
          provider: o.storageConfig?.provider ?? null, // 'GOOGLE_DRIVE' | 'HOSTED_S3' | null (not connected — may still be using the platform fallback)
          connectedEmail: o.storageConfig?.connectedEmail ?? null,
          quotaBytes,
          usedBytes: usageByOrg[i],
        },
        // All-time email/WhatsApp sends, split by whether the org's own
        // connected account was used vs. the platform fallback — see
        // utils/usageTracking.ts's getSendCountsForOrgs.
        sendCounts: sendCountsByOrg[o.id],
        counts: { users: o._count.users, contacts: o._count.contacts, tickets: o._count.tickets },
      };
    }));
  } catch (err) { next(err); }
}

/** GET /platform/orgs/:id — fuller detail for a single org, including its staff user list (no password hashes). */
export async function getOrg(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const org = await prisma.organization.findUnique({
      where: { id: req.params.id },
      include: {
        subscription: true,
        branding: true,
        emailAccount: { select: { email: true, imapHost: true, smtpHost: true, smtpPort: true, lastSyncAt: true } },
        whatsAppConfig: { select: { phoneNumber: true, notifyNumber: true, createdAt: true } },
        storageConfig: { select: { provider: true, connectedEmail: true, rootFolderId: true, updatedAt: true } },
        users: {
          select: { id: true, name: true, email: true, role: true, isActive: true, createdAt: true, roleRef: { select: { id: true, name: true } } },
          orderBy: { createdAt: 'asc' },
        },
        _count: { select: { contacts: true, tickets: true, deals: true } },
      },
    });
    if (!org) throw new AppError(404, 'Organization not found');

    const overrideGb = (org.subscription as any)?.storageQuotaOverrideGb;
    const quotaBytes = overrideGb !== null && overrideGb !== undefined
      ? overrideGb * 1024 * 1024 * 1024
      : storageQuotaBytesForPlan(org.subscription?.plan ?? 'FREE');
    // Current-month AI token usage, shown next to the license's token
    // allowance in the org detail panel.
    const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
    const [usedBytes, sendCounts, tokenAgg] = await Promise.all([
      getHostedStorageUsageBytes(org.id), // real even without an explicit StorageConfig row — see the fallback in storage.ts
      getSendCounts(org.id),
      prisma.aiInteractionLog.aggregate({
        where: { orgId: org.id, createdAt: { gte: monthStart } },
        _sum: { totalTokens: true },
        _count: { _all: true },
      }),
    ]);

    // Roles a user in this org can be given: the built-in ones plus the org's own.
    const roles = await prisma.role.findMany({
      where: { isActive: true, OR: [{ orgId: null }, { orgId: org.id }] },
      select: { id: true, key: true, name: true, isSystem: true, legacyRole: true, orgId: true },
      orderBy: [{ rank: 'asc' }, { name: 'asc' }],
    });
    res.json({
      ...org,
      roles,
      plan: org.subscription?.plan ?? 'FREE',
      enabledProducts: normaliseProducts(org.enabledProducts),
      disabledFeatures: normaliseFeatures(org.disabledFeatures),
      storageLicense: { quotaBytes, usedBytes },
      sendCounts,
      aiUsage: {
        tokensUsedThisMonth: tokenAgg._sum.totalTokens ?? 0,
        callsThisMonth: tokenAgg._count._all,
        tokenLimitMonthly: (org.subscription as any)?.aiTokenLimitMonthly ?? null,
      },
    });
  } catch (err) { next(err); }
}

const UpdateOrgSchema = z.object({
  name: z.string().min(1).optional(),
});

/** PATCH /platform/orgs/:id — org identity fields only; plan/branding have their own endpoints below. */
export async function updateOrg(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const data = UpdateOrgSchema.parse(req.body);
    const org = await prisma.organization.update({ where: { id: req.params.id }, data });
    res.json(org);
  } catch (err) { next(err); }
}

const UpdateProductsSchema = z.object({
  products: z.array(z.enum(PRODUCTS)).min(1, 'Keep at least one product switched on'),
  /** Single features switched off (FEATURES keys). Left out = unchanged. */
  disabledFeatures: z.array(z.string()).optional(),
});

/**
 * PUT /platform/orgs/:id/products — which products (CRM, IT Desk, HR,
 * Payroll) this org may use, and which single features inside them (or
 * workspace tools such as Chat) are switched off. Payroll needs HR. Switching
 * something off hides it and refuses its API; no data is deleted.
 */
export async function updateProducts(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const { products, disabledFeatures } = UpdateProductsSchema.parse(req.body);
    if (products.includes('PAYROLL') && !products.includes('HR')) throw new AppError(400, 'Payroll needs HR switched on');
    const unknown = (disabledFeatures ?? []).filter(k => !FEATURE_KEYS.includes(k));
    if (unknown.length) throw new AppError(400, `Unknown feature: ${unknown.join(', ')}`);
    const org = await findOrg(req.params.id);
    const before = await prisma.organization.findUnique({ where: { id: org.id }, select: { enabledProducts: true, disabledFeatures: true } });
    const nextProducts = normaliseProducts(products);
    const nextDisabled = disabledFeatures ? normaliseFeatures(disabledFeatures) : normaliseFeatures(before?.disabledFeatures ?? []);
    await prisma.organization.update({ where: { id: org.id }, data: { enabledProducts: nextProducts, disabledFeatures: nextDisabled } });
    invalidateOrgProducts(org.id);
    logAction(req.user!.id, 'UPDATE', 'Organization', org.id, {
      action: 'PRODUCTS',
      before: before ? { products: normaliseProducts(before.enabledProducts), disabledFeatures: normaliseFeatures(before.disabledFeatures) } : null,
      after: { products: nextProducts, disabledFeatures: nextDisabled },
    });
    res.json({ id: org.id, enabledProducts: nextProducts, disabledFeatures: nextDisabled });
  } catch (err) { next(err); }
}

const UpdateSubscriptionSchema = z.object({
  plan: z.enum(['FREE', 'PRO', 'ENTERPRISE', 'CUSTOM']).optional(),
  seats: z.number().int().positive().optional(),
  /** Feature keys for a CUSTOM licence (utils/pricing.ts MODULES; ignored for fixed plans). */
  features: z.array(z.string()).optional(),
  interval: z.enum(['month', 'year']).optional(),
  status: z.string().min(1).optional(),
  cancelAtPeriodEnd: z.boolean().optional(),
  /** Hosted-storage quota override in GB. null clears the override (plan
   *  default applies again); 0 is meaningful — it removes hosted storage
   *  from this org entirely. */
  storageQuotaOverrideGb: z.number().int().min(0).max(10000).nullable().optional(),
  /** Monthly AI token allowance. null or 0 = no token limit (only the org's
   *  own USD budget applies). Enforced as a hard cap by the AI gateway. */
  aiTokenLimitMonthly: z.number().int().min(0).max(2_000_000_000).nullable().optional(),
});

/**
 * PATCH /platform/orgs/:id/subscription — lets the platform operator override
 * an org's plan/seats/status directly (comping an account, fixing a stuck
 * Stripe webhook, correcting a manual sales deal) without needing the org's
 * own admin to go through Billing themselves. Upserts because not every org
 * has a Subscription row yet (see licensing.ts's getOrCreateSubscription —
 * same default-row pattern).
 * Subscription is the single source of truth for the plan (Organization.plan
 * was removed), so nothing needs mirroring.
 */
export async function updateSubscription(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.params.id;
    const data = UpdateSubscriptionSchema.parse(req.body);

    const payload = { ...data, ...(data.features ? { features: normaliseModules(data.features) } : {}) };
    const sub = await prisma.subscription.upsert({
      where: { orgId },
      create: { orgId, plan: 'FREE', status: 'active', seats: 5, ...payload },
      update: payload,
    });
    invalidateLicenseCache(orgId);

    res.json(sub);
  } catch (err) { next(err); }
}

const UpdateBrandingSchema = z.object({
  companyName: optionalField(z.string().min(1)),
  logoUrl: z.string().url().nullable().optional(),
  primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  supportEmail: z.string().email().nullable().optional(),
});

/** PATCH /platform/orgs/:id/branding — same fields the org's own Settings → Branding page edits, editable centrally. */
export async function updateBranding(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.params.id;
    const data = UpdateBrandingSchema.parse(req.body);

    const branding = await prisma.orgBranding.upsert({
      where: { orgId },
      create: { orgId, companyName: data.companyName ?? '', ...data },
      update: data,
    });

    res.json(branding);
  } catch (err) { next(err); }
}

/**
 * GET /platform/settings — the platform-wide email/WhatsApp fallback config
 * (see utils/platformSettings.ts). Secrets are reduced to a configured/source
 * flag, never sent back in the clear.
 */
export async function getSettings(_req: AuthRequest, res: Response, next: NextFunction) {
  try {
    res.json(await getPlatformSettingsForAdmin());
  } catch (err) { next(err); }
}

// Every field here is String? on PlatformSettings — the console reads the
// current values, so unset ones come back as null and are posted back as null.
const UpdateSettingsSchema = z.object({
  resendApiKey: optionalText(),
  resendFrom: optionalText(),
  smtpHost: optionalText(),
  smtpPort: z.number().int().min(1).max(65535).nullable().optional(),
  smtpUser: optionalText(),
  smtpPass: optionalText(),
  smtpFrom: optionalText(),
  twilioAccountSid: optionalText(),
  twilioAuthToken: optionalText(),
  twilioFromNumber: optionalText(),
  // The shared bucket behind provider HOSTED_S3 — every paying org that did
  // not connect storage of their own lands here. Same per-field semantics as
  // everything above: omitted = untouched, "" = back to the env var.
  s3Bucket: optionalText(),
  s3Region: optionalText(),
  s3Endpoint: optionalText(),
  s3AccessKeyId: optionalText(),
  s3SecretAccessKey: optionalText(),
});

/**
 * PATCH /platform/settings — updates any subset of the platform email/
 * WhatsApp fallback fields. Per-field: omitted = untouched, empty string =
 * cleared back to the env var, anything else = stored (encrypted for the
 * three secret fields). See upsertPlatformSettings for the exact semantics.
 */
export async function updateSettings(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const data = UpdateSettingsSchema.parse(req.body);
    await upsertPlatformSettings(data);
    res.json(await getPlatformSettingsForAdmin());
  } catch (err) { next(err); }
}


/**
 * POST /platform/settings/storage/test — round-trips a probe object against
 * the bucket HOSTED_S3 would use right now.
 *
 * Deliberately tests the RESOLVED config (database layered over environment)
 * rather than whatever is in the form. The question a platform admin actually
 * has is "does hosted storage work", and with two possible sources for every
 * field, reading that off the form is guesswork.
 *
 * Optionally accepts a candidate config, so the console can test credentials
 * before saving them — the same pattern the per-org S3 connect uses.
 */
const TestStorageSchema = z.object({
  bucket: z.string().trim().optional(),
  region: z.string().trim().optional(),
  endpoint: z.string().trim().optional(),
  accessKeyId: z.string().trim().optional(),
  secretAccessKey: z.string().trim().optional(),
}).optional();

export async function testStorage(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const candidate = TestStorageSchema.parse(req.body ?? {});
    const live = await getPlatformStorageConfig();

    // Per field: use what was typed, else what is live. This makes "I only
    // changed the bucket" testable without re-entering the secret key.
    const target = {
      bucket: candidate?.bucket || live.bucket || '',
      region: candidate?.region || live.region || 'auto',
      endpoint: candidate?.endpoint || live.endpoint || null,
      accessKeyId: candidate?.accessKeyId || live.accessKeyId || '',
      secretAccessKey: candidate?.secretAccessKey || live.secretAccessKey || '',
    };

    if (!target.bucket || !target.accessKeyId || !target.secretAccessKey) {
      return res.json({
        ok: false,
        error: 'Hosted storage is not configured — set a bucket, access key ID and secret, here or as S3_* environment variables.',
      });
    }

    const result = await testConnection(target);
    res.json({ ...result, bucket: target.bucket, endpoint: target.endpoint });
  } catch (err) { next(err); }
}

// ─── Licence pricing (Platform Admin → Pricing) ──────────────────────────────
//
// The platform operator — not a customer org's SUPER_ADMIN — decides what
// every plan and custom-licence module costs. Stored as one JSON override on
// PlatformSettings and layered over the code defaults (utils/pricing.ts).

const PricingSchema = z.object({
  baseSeatPriceCents: z.number().int().min(0).max(1_000_000).optional(),
  planPrices: z.object({
    PRO: z.number().min(0).max(1_000_000).optional(),
    ENTERPRISE: z.number().min(0).max(1_000_000).optional(),
  }).optional(),
  customStorageGb: z.number().int().min(0).max(100_000).optional(),
  yearlyMonthsCharged: z.number().min(1).max(12).optional(),
  gracePeriodDays: z.number().int().min(0).max(365).optional(),
  minSeats: z.number().int().min(1).max(100_000).optional(),
  maxSeats: z.number().int().min(1).max(100_000).optional(),
  volumeTiers: z.array(z.object({ minSeats: z.number().int().min(1).max(100_000), discountPct: z.number().min(0).max(90) })).max(10).optional(),
  modules: z.array(z.object({
    key: z.string().min(1),
    name: z.string().min(1).max(60).optional(),
    description: z.string().max(200).optional(),
    pricePerSeatCents: z.number().int().min(0).max(1_000_000).optional(),
    enabled: z.boolean().optional(),
  })).max(50).optional(),
});

/** GET /platform/pricing — effective pricing plus the code defaults (so the UI can show "default: …"). */
export async function getPricing(_req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const [effective, row] = await Promise.all([
      getPricingConfig(),
      prisma.platformSettings.findUnique({ where: { id: 'platform' }, select: { pricing: true, updatedAt: true } }),
    ]);
    res.json({ effective, defaults: DEFAULT_PRICING, hasOverride: !!row?.pricing, updatedAt: row?.updatedAt ?? null });
  } catch (err) { next(err); }
}

/** PUT /platform/pricing — replace the operator override (send the full desired config). Every org sees it on its next request. */
export async function updatePricing(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const override = PricingSchema.parse(req.body) as PricingOverride;
    const effective = await savePricingOverride(override);
    invalidateLicenseCache(); // grace days / custom storage feed entitlements
    res.json({ effective, defaults: DEFAULT_PRICING, hasOverride: true, updatedAt: new Date() });
  } catch (err) { next(err); }
}

/** DELETE /platform/pricing — drop the override and go back to code/env defaults. */
export async function resetPricing(_req: AuthRequest, res: Response, next: NextFunction) {
  try {
    await prisma.platformSettings.upsert({ where: { id: 'platform' }, create: { id: 'platform' }, update: { pricing: Prisma.DbNull } });
    const { invalidatePricingCache } = await import('../../utils/pricing');
    invalidatePricingCache();
    invalidateLicenseCache();
    res.json({ effective: DEFAULT_PRICING, defaults: DEFAULT_PRICING, hasOverride: false, updatedAt: null });
  } catch (err) { next(err); }
}

// ─── Organization lifecycle ──────────────────────────────────────────────────
//
// The platform admin's side of "who runs which organization":
//   signup requests → approve / reject in the console (same code as the email link)
//   create an organization directly, with its first admin
//   suspend / reactivate an organization (enforced in middleware/authenticate.ts)
//   manage each organization's admins and logins
// Every action is written to the audit log under the platform admin's id.

const SIGNUP_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;

/** GET /platform/signup-requests?status=PENDING|APPROVED|REJECTED|ALL */
export async function listSignupRequests(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const status = String(req.query.status || 'PENDING').toUpperCase();
    const where = (SIGNUP_STATUSES as readonly string[]).includes(status) ? { status } : {};
    const [rows, pending] = await Promise.all([
      prisma.orgSignupRequest.findMany({
        where, orderBy: { createdAt: 'desc' }, take: 200,
        // Never the password hash or the approval token.
        select: { id: true, organizationName: true, name: true, email: true, status: true, createdAt: true, decidedAt: true },
      }),
      prisma.orgSignupRequest.count({ where: { status: 'PENDING' } }),
    ]);
    res.json({ data: rows, pending });
  } catch (err) { next(err); }
}

/** POST /platform/signup-requests/:id/decide  { action: 'approve' | 'reject' } */
export async function decideSignup(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const { action } = z.object({ action: z.enum(['approve', 'reject']) }).parse(req.body);
    const result = await decideSignupRequest(req.params.id, action);
    logAction(req.user!.id, 'UPDATE', 'OrgSignupRequest', req.params.id, { action, orgId: result.status === 'APPROVED' ? result.org.id : undefined });
    res.json(result.status === 'APPROVED' ? { status: result.status, org: result.org } : { status: result.status });
  } catch (err) { next(err); }
}

const CreateOrgSchema = z.object({
  name: z.string().trim().min(2).max(120),
  adminName: z.string().trim().min(2).max(120),
  adminEmail: emailField(),
  plan: z.enum(['FREE', 'PRO', 'ENTERPRISE', 'CUSTOM']).default('FREE'),
  seats: z.number().int().positive().max(100_000).default(5),
  timezone: z.string().trim().min(1).max(64).optional(),
  currency: z.string().trim().length(3).toUpperCase().optional(),
  /** Products to switch on; all of them when left out. */
  products: z.array(z.enum(PRODUCTS)).min(1, 'Pick at least one product').optional(),
});

/**
 * POST /platform/orgs — create an organization and its first admin without a
 * signup request. The admin gets a 7-day set-password link by email; the link
 * is also returned so the platform admin can pass it on if mail isn't set up.
 */
export async function createOrg(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const data = CreateOrgSchema.parse(req.body);
    if (data.products && data.products.includes('PAYROLL') && !data.products.includes('HR')) throw new AppError(400, 'Payroll needs HR switched on');
    if (data.timezone) {
      try { new Intl.DateTimeFormat('en', { timeZone: data.timezone }); } catch { throw new AppError(400, 'Unknown time zone'); }
    }
    const { user, org } = await createOrgWithAdmin({
      orgName: data.name, adminName: data.adminName, adminEmail: data.adminEmail,
      passwordHash: await unusablePasswordHash(), timezone: data.timezone, currency: data.currency,
    });
    await prisma.subscription.upsert({
      where: { orgId: org.id },
      create: { orgId: org.id, plan: data.plan, status: 'active', seats: data.seats },
      update: { plan: data.plan, seats: data.seats },
    });
    if (data.products) {
      await prisma.organization.update({ where: { id: org.id }, data: { enabledProducts: normaliseProducts(data.products) } });
    }
    invalidateLicenseCache(org.id);
    const setPasswordLink = await issueSetPasswordLink(user.id);
    mailAdminWelcome(user.email, user.name, org.name, setPasswordLink, org.id);
    logAction(req.user!.id, 'CREATE', 'Organization', org.id, { name: org.name, admin: user.email, plan: data.plan, seats: data.seats, products: data.products ? normaliseProducts(data.products) : [...PRODUCTS] });
    res.status(201).json({ org: { id: org.id, name: org.name, slug: org.slug }, admin: user, setPasswordLink });
  } catch (err) { next(err); }
}

async function findOrg(id: string) {
  const org = await prisma.organization.findUnique({ where: { id }, select: { id: true, name: true, status: true } });
  if (!org) throw new AppError(404, 'Organization not found');
  return org;
}

/** POST /platform/orgs/:id/suspend  { reason } — everyone in the org is signed out and refused until reactivated. */
export async function suspendOrg(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const { reason } = z.object({ reason: z.string().trim().min(3, 'Give a reason (at least 3 characters)').max(300) }).parse(req.body);
    const org = await findOrg(req.params.id);
    if (org.status === 'SUSPENDED') throw new AppError(409, 'This organization is already suspended');
    const [updated, revoked] = await prisma.$transaction([
      prisma.organization.update({ where: { id: org.id }, data: { status: 'SUSPENDED', suspendedAt: new Date(), suspendedReason: reason } }),
      // Kill every session; access tokens still in flight are refused by authenticate().
      prisma.refreshToken.deleteMany({ where: { user: { orgId: org.id } } }),
    ]);
    invalidateOrgStatus(org.id);
    logAction(req.user!.id, 'UPDATE', 'Organization', org.id, { action: 'SUSPEND', reason, sessionsRevoked: revoked.count });
    res.json({ id: updated.id, status: updated.status, suspendedAt: updated.suspendedAt, suspendedReason: updated.suspendedReason, sessionsRevoked: revoked.count });
  } catch (err) { next(err); }
}

/** POST /platform/orgs/:id/reactivate */
export async function reactivateOrg(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const org = await findOrg(req.params.id);
    if (org.status !== 'SUSPENDED') throw new AppError(409, 'This organization is not suspended');
    const updated = await prisma.organization.update({ where: { id: org.id }, data: { status: 'ACTIVE', suspendedAt: null, suspendedReason: null } });
    invalidateOrgStatus(org.id);
    logAction(req.user!.id, 'UPDATE', 'Organization', org.id, { action: 'REACTIVATE' });
    res.json({ id: updated.id, status: updated.status });
  } catch (err) { next(err); }
}

async function systemRoleId(key: 'SUPER_ADMIN' | 'EMPLOYEE') {
  const r = await prisma.role.findFirst({ where: { orgId: null, key }, select: { id: true } });
  return r?.id ?? null;
}

async function activeAdminCount(orgId: string, exceptUserId?: string) {
  return prisma.user.count({ where: { orgId, role: 'SUPER_ADMIN', isActive: true, ...(exceptUserId ? { id: { not: exceptUserId } } : {}) } });
}

const AddAdminSchema = z.object({ email: emailField(), name: z.string().trim().min(2).max(120).optional() });

/**
 * POST /platform/orgs/:id/admins  { email, name? }
 * - email already a login in this org → promoted to admin
 * - email unknown → new admin login + 7-day set-password link
 * - email a login in another org → refused
 */
export async function addOrgAdmin(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const { email, name } = AddAdminSchema.parse(req.body);
    const org = await findOrg(req.params.id);
    const existing = await prisma.user.findUnique({ where: { email }, select: { id: true, orgId: true, role: true, name: true, email: true, isActive: true } });

    if (existing) {
      if (existing.orgId !== org.id) throw new AppError(409, 'That email is a login in another organization');
      if (existing.role === 'SUPER_ADMIN') throw new AppError(409, `${existing.name} is already an admin of this organization`);
      const user = await prisma.user.update({
        where: { id: existing.id },
        data: { role: 'SUPER_ADMIN', roleId: await systemRoleId('SUPER_ADMIN'), isActive: true },
        select: { id: true, name: true, email: true, role: true, isActive: true },
      });
      invalidatePermCtx(user.id);
      logAction(req.user!.id, 'UPDATE', 'User', user.id, { action: 'PROMOTE_TO_ADMIN', orgId: org.id, from: existing.role });
      return res.json({ user, promoted: true });
    }

    if (!name) throw new AppError(400, 'Give a name for the new admin');
    const user = await prisma.user.create({
      data: { orgId: org.id, email, name, role: 'SUPER_ADMIN', roleId: await systemRoleId('SUPER_ADMIN'), passwordHash: await unusablePasswordHash() },
      select: { id: true, name: true, email: true, role: true, isActive: true },
    });
    await ensureEmployeeForUser(user.id);
    const setPasswordLink = await issueSetPasswordLink(user.id);
    mailAdminWelcome(user.email, user.name, org.name, setPasswordLink, org.id);
    logAction(req.user!.id, 'CREATE', 'User', user.id, { action: 'ADD_ADMIN', orgId: org.id });
    res.status(201).json({ user, promoted: false, setPasswordLink });
  } catch (err) { next(err); }
}

const UpdateOrgUserSchema = z.object({
  isActive: z.boolean().optional(),
  /** false = take admin rights away (the login becomes a plain Employee). */
  admin: z.boolean().optional(),
  /** Any role row of this org, or a built-in one (Admin, IT Manager, Sales Rep, Employee…). */
  roleId: z.string().min(1).optional(),
}).refine(b => b.isActive !== undefined || b.admin !== undefined || b.roleId !== undefined, 'Nothing to change');

const LEGACY_ROLES = ['SUPER_ADMIN', 'CRM_MANAGER', 'SALES_REP', 'IT_MANAGER', 'IT_AGENT', 'EMPLOYEE'] as const;

/** PATCH /platform/orgs/:id/users/:userId  { isActive?, admin? } — never leaves an org without an active admin. */
export async function updateOrgUser(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const body = UpdateOrgUserSchema.parse(req.body);
    const org = await findOrg(req.params.id);
    const target = await prisma.user.findFirst({ where: { id: req.params.userId, orgId: org.id }, select: { id: true, role: true, isActive: true } });
    if (!target) throw new AppError(404, 'User not found in this organization');

    // A role row picked from the list → the enum role it maps to (custom roles
    // without one fall back to EMPLOYEE, same as the org's own Users page).
    let newRole: { id: string; legacy: typeof LEGACY_ROLES[number] } | null = null;
    if (body.roleId) {
      const r = await prisma.role.findFirst({ where: { id: body.roleId, OR: [{ orgId: org.id }, { orgId: null }] }, select: { id: true, legacyRole: true, isActive: true } });
      if (!r) throw new AppError(404, 'That role was not found in this organization');
      if (!r.isActive) throw new AppError(400, 'That role is deactivated');
      newRole = { id: r.id, legacy: (LEGACY_ROLES as readonly string[]).includes(r.legacyRole ?? '') ? r.legacyRole as typeof LEGACY_ROLES[number] : 'EMPLOYEE' };
    }

    const losesAdmin = target.role === 'SUPER_ADMIN' && target.isActive
      && (body.isActive === false || body.admin === false || (!!newRole && newRole.legacy !== 'SUPER_ADMIN'));
    if (losesAdmin && (await activeAdminCount(org.id, target.id)) === 0) {
      throw new AppError(409, 'This is the last active admin of the organization — add another admin first');
    }

    const data: Prisma.UserUpdateInput = {};
    if (body.isActive !== undefined) data.isActive = body.isActive;
    if (body.admin === true && target.role !== 'SUPER_ADMIN') {
      data.role = 'SUPER_ADMIN';
      const id = await systemRoleId('SUPER_ADMIN');
      data.roleRef = id ? { connect: { id } } : { disconnect: true };
    }
    if (body.admin === false && target.role === 'SUPER_ADMIN') {
      data.role = 'EMPLOYEE';
      const id = await systemRoleId('EMPLOYEE');
      data.roleRef = id ? { connect: { id } } : { disconnect: true };
    }
    if (newRole) {
      data.role = newRole.legacy;
      data.roleRef = { connect: { id: newRole.id } };
    }
    const user = await prisma.user.update({ where: { id: target.id }, data, select: { id: true, name: true, email: true, role: true, isActive: true, roleRef: { select: { id: true, name: true } } } });
    // A changed role takes effect on the next sign-in; end current sessions so it applies now.
    if (newRole && newRole.legacy !== target.role) await prisma.refreshToken.deleteMany({ where: { userId: target.id } });
    if (body.isActive === false) await prisma.refreshToken.deleteMany({ where: { userId: target.id } });
    invalidatePermCtx(user.id);
    logAction(req.user!.id, 'UPDATE', 'User', user.id, { orgId: org.id, ...body });
    res.json(user);
  } catch (err) { next(err); }
}

/** POST /platform/orgs/:id/users/:userId/password-link — a fresh 7-day set-password link (emailed and returned). */
export async function sendPasswordLink(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const org = await findOrg(req.params.id);
    const user = await prisma.user.findFirst({ where: { id: req.params.userId, orgId: org.id }, select: { id: true, name: true, email: true, isActive: true } });
    if (!user) throw new AppError(404, 'User not found in this organization');
    if (!user.isActive) throw new AppError(409, 'Reactivate this login first');
    const link = await issueSetPasswordLink(user.id);
    mailAdminWelcome(user.email, user.name, org.name, link, org.id);
    logAction(req.user!.id, 'UPDATE', 'User', user.id, { action: 'PASSWORD_LINK', orgId: org.id });
    res.json({ setPasswordLink: link });
  } catch (err) { next(err); }
}
