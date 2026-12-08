/**
 * Monthly salaries for the demo staff, by designation, so a payroll run has
 * everyone in it. Only demo logins (emails ending in .test) — real users are
 * left alone. Anyone who already has an active salary is skipped, so it is
 * safe to run again.
 *
 *   npx ts-node --transpile-only scripts/seed-salaries.ts zenkara1|demo|all
 *
 * Amounts are monthly: BASIC and ALLOWANCES are set per person; HRA is the
 * org's standard component (40% of Basic), PF / PT / LOP come from their
 * formulas and attendance.
 */
import { prisma } from '../src/utils/prisma';
import { ensureDefaultComponents } from '../src/utils/payrollEngine';
import { ensureDefaultCycle } from '../src/modules/hr/payroll/payrollConfig.controller';

const ORGS: Record<string, string> = {
  zenkara1: 'cmx64aepe00mlbg2g7m4vne8t', // Zenkara1
  demo: 'cmx7e9ci80000bg5412mljwn0', // Zenkara Demo Technologies
};

/** Monthly [Basic, Other allowances] by designation. */
const PAY: Record<string, [number, number]> = {
  'Chief Executive Officer': [120000, 60000],
  'Chief Operating Officer': [100000, 50000],
  'HR Manager': [50000, 25000],
  'Sales Manager': [50000, 25000],
  'IT Manager': [50000, 25000],
  'Finance Manager': [50000, 25000],
  'Engineering Lead': [55000, 25000],
  'Software Engineer': [30000, 15000],
  'QA Engineer': [25000, 12000],
  'Sales Executive': [22000, 12000],
  'IT Support Engineer': [20000, 10000],
  'HR Executive': [20000, 10000],
};
const FALLBACK: [number, number] = [20000, 10000];
const EFFECTIVE_FROM = new Date(Date.UTC(2026, 10, 1)); // 1 Nov 2026

async function seedOrg(orgId: string) {
  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { id: true, name: true } });
  if (!org) { console.log(`- ${orgId}: not found, skipped`); return; }
  await ensureDefaultComponents(org.id);
  const cycle = await ensureDefaultCycle(org.id);

  const users = await prisma.user.findMany({
    where: { orgId: org.id, isActive: true, email: { endsWith: '.test' } },
    select: { id: true, name: true, employee: { select: { designation: true, employmentStatus: true, probationEndDate: true } } } as any,
    orderBy: { name: 'asc' },
  }) as any[];

  console.log(`\n${org.name}`);
  for (const u of users) {
    const has = await prisma.employeeSalary.findFirst({ where: { orgId: org.id, userId: u.id, isActive: true } });
    if (has) { console.log(`  = ${u.name}: already has a salary, left as is`); continue; }
    const title = u.employee?.designation ?? '';
    let [basic, allow] = PAY[title] ?? FALLBACK;
    // People on probation start a little lower.
    const onProbation = u.employee?.employmentStatus === 'PROBATION' || (u.employee?.probationEndDate && new Date(u.employee.probationEndDate) > new Date());
    if (onProbation) { basic = Math.round(basic * 0.85); allow = Math.round(allow * 0.85); }
    const gross = basic * 1.4 + allow; // Basic + HRA (40%) + allowances
    await prisma.employeeSalary.create({
      data: {
        orgId: org.id, userId: u.id, payrollCycleId: cycle.id, currency: 'INR',
        ctcAnnual: gross * 12,
        overrides: { BASIC: { amount: basic }, ALLOWANCES: { amount: allow } },
        effectiveFrom: EFFECTIVE_FROM,
        notes: 'Demo salary (scripts/seed-salaries.ts)',
      },
    });
    console.log(`  + ${u.name} (${title || 'no designation'}): Basic ${basic}, Allowances ${allow}, gross ${gross}/month`);
  }
}

(async () => {
  const which = (process.argv[2] || 'all').toLowerCase();
  const keys = which === 'all' ? Object.keys(ORGS) : [which];
  for (const k of keys) {
    if (!ORGS[k]) throw new Error(`Unknown org "${k}" — use zenkara1, demo or all`);
    await seedOrg(ORGS[k]);
  }
  await prisma.$disconnect();
})().catch(async e => { console.error(e); await prisma.$disconnect(); process.exit(1); });
