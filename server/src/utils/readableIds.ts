import { Prisma, PrismaClient } from '@prisma/client';

/**
 * Readable IDs for newly created records (owner's request, 2026-11-19).
 *
 *   User → USR-00005   Organization → ORG-00003   PortalUser → CUS-00001
 *   Contact → CON-00001   Account → ACC-00001   OrgSignupRequest → REQ-00001
 *
 * Only NEW rows get these. Existing rows keep their cuid ids, and nothing that
 * already exists is read for rewriting or updated. A user's org_id is simply
 * its organization's id, so users of a new organization get org_id = ORG-xxxxx;
 * new users added to an existing organization keep that org's existing id.
 *
 * Numbering continues after the larger of (rows already in the table) and
 * (highest readable number already used). A number is handed out per create
 * attempt, so a failed create or an upsert that updates leaves a gap.
 * A counter is kept in memory per prefix (the API runs as one process). If
 * another process (a script) took the same number, the unique-id conflict
 * refreshes the counter from the database and the create is retried.
 */
const MODELS: Record<string, { prefix: string; table: string }> = {
  User: { prefix: 'USR', table: 'users' },
  Organization: { prefix: 'ORG', table: 'organizations' },
  PortalUser: { prefix: 'CUS', table: 'portal_users' },
  Contact: { prefix: 'CON', table: 'contacts' },
  Account: { prefix: 'ACC', table: 'accounts' },
  OrgSignupRequest: { prefix: 'REQ', table: 'org_signup_requests' },
};

const PAD = 5;

interface Counter { last: number | null; loading: Promise<void> | null }
const counters = new Map<string, Counter>();

async function loadLast(base: PrismaClient, prefix: string, table: string): Promise<number> {
  // prefix/table come only from the fixed MODELS map above, never from input.
  const rows = await base.$queryRawUnsafe<{ c: bigint; n: bigint | null }[]>(
    `SELECT COUNT(*)::bigint AS c,
            MAX(CASE WHEN id ~ '^${prefix}-[0-9]+$'
                     THEN substring(id FROM ${prefix.length + 2})::bigint END) AS n
       FROM "${table}"`,
  );
  return Math.max(Number(rows[0]?.c ?? 0), Number(rows[0]?.n ?? 0));
}

async function nextId(base: PrismaClient, model: string): Promise<string> {
  const { prefix, table } = MODELS[model];
  let s = counters.get(prefix);
  if (!s) { s = { last: null, loading: null }; counters.set(prefix, s); }
  if (s.last === null) {
    const st = s;
    st.loading ??= loadLast(base, prefix, table)
      .then((n) => { if (st.last === null) st.last = n; })
      .finally(() => { st.loading = null; });
    await st.loading;
  }
  s.last = (s.last as number) + 1;
  return `${prefix}-${String(s.last).padStart(PAD, '0')}`;
}

function resetCounter(model: string) {
  const s = counters.get(MODELS[model].prefix);
  if (s) { s.last = null; s.loading = null; }
}

function isIdConflict(e: unknown): boolean {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== 'P2002') return false;
  const t = (e.meta as { target?: unknown } | undefined)?.target;
  return Array.isArray(t) ? t.length === 1 && t[0] === 'id' : typeof t === 'string' && t.endsWith('_pkey');
}

type Row = Record<string, unknown>;
const needsId = (row: unknown): row is Row =>
  !!row && typeof row === 'object' && (row as Row).id === undefined;

export function withReadableIds(base: PrismaClient) {
  return base.$extends({
    name: 'readable-ids',
    query: {
      $allModels: {
        async create({ model, args, query }) {
          if (!MODELS[model] || !needsId(args.data)) return query(args);
          const data = args.data as Row;
          for (let attempt = 0; ; attempt++) {
            data.id = await nextId(base, model);
            try {
              return await query(args);
            } catch (e) {
              if (attempt < 3 && isIdConflict(e)) { resetCounter(model); continue; }
              throw e;
            }
          }
        },
        async upsert({ model, args, query }) {
          if (MODELS[model] && needsId(args.create)) {
            (args.create as Row).id = await nextId(base, model);
          }
          return query(args);
        },
        async createMany({ model, args, query }) {
          if (MODELS[model]) {
            const rows = (Array.isArray(args.data) ? args.data : [args.data]) as unknown[];
            for (const r of rows) if (needsId(r)) r.id = await nextId(base, model);
          }
          return query(args);
        },
        async createManyAndReturn({ model, args, query }) {
          if (MODELS[model]) {
            const rows = (Array.isArray(args.data) ? args.data : [args.data]) as unknown[];
            for (const r of rows) if (needsId(r)) r.id = await nextId(base, model);
          }
          return query(args);
        },
      },
    },
  });
}

export type ExtendedPrismaClient = ReturnType<typeof withReadableIds>;
