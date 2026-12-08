/**
 * Random but realistic check-ins for the demo staff over a date range, so the
 * register and payroll have a full month to work with. Only demo logins
 * (emails ending in .test). Days that already have a check-in, weekly offs,
 * holidays and approved leave are left alone, so it is safe to run again.
 * Same input → same days (seeded per person and date).
 *
 *   npx ts-node --transpile-only scripts/seed-random-attendance.ts demo|zenkara1 2026-11-01 2026-11-18
 *
 * Mix per working day: ~72% on time, 8% a little late, 4% late but stayed
 * back the full shift, 4% very late (after 11), 4% half day, 3% left early,
 * 5% absent. Times are India time (UTC+5:30).
 */
import { prisma } from '../src/utils/prisma';
import { computeDays, parseDateOnly, dateKey, policyForUser } from '../src/utils/attendanceRegister';

const ORGS: Record<string, string> = {
  zenkara1: 'cmx64aepe00mlbg2g7m4vne8t',
  demo: 'cmx7e9ci80000bg5412mljwn0',
};
const DAY = 86_400_000;
const IST_OFFSET_MIN = 330;

/** Small deterministic random number generator from a string. */
function rng(seedText: string) {
  let h = 2166136261;
  for (const ch of seedText) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return ((h ^= h >>> 16) >>> 0) / 4294967296; };
}
const between = (r: () => number, a: number, b: number) => a + Math.floor(r() * (b - a + 1));
/** A UTC instant for hh:mm India time on a date. */
const ist = (d: Date, minutesOfDay: number) => new Date(d.getTime() + (minutesOfDay - IST_OFFSET_MIN) * 60_000);

type Kind = 'ON_TIME' | 'LATE' | 'LATE_STAYED' | 'VERY_LATE' | 'HALF_DAY' | 'EARLY' | 'ABSENT';
function pick(r: () => number): Kind {
  const x = r();
  if (x < 0.72) return 'ON_TIME';
  if (x < 0.80) return 'LATE';
  if (x < 0.84) return 'LATE_STAYED';
  if (x < 0.88) return 'VERY_LATE';
  if (x < 0.92) return 'HALF_DAY';
  if (x < 0.95) return 'EARLY';
  return 'ABSENT';
}

/** [check-in, check-out] in minutes after midnight, India time. */
function times(kind: Kind, r: () => number): [number, number] | null {
  switch (kind) {
    case 'ON_TIME':     return [between(r, 8 * 60 + 40, 9 * 60 + 12), between(r, 18 * 60, 18 * 60 + 45)];
    case 'LATE':        return [between(r, 9 * 60 + 20, 9 * 60 + 50), between(r, 18 * 60 + 5, 18 * 60 + 35)];
    case 'LATE_STAYED': { const i = between(r, 10 * 60, 10 * 60 + 20); return [i, i + between(r, 9 * 60 + 5, 9 * 60 + 30)]; }
    case 'VERY_LATE':   return [between(r, 11 * 60, 11 * 60 + 40), between(r, 18 * 60, 18 * 60 + 20)];
    case 'HALF_DAY':    return [between(r, 8 * 60 + 50, 9 * 60 + 10), between(r, 13 * 60 + 15, 13 * 60 + 50)];
    case 'EARLY':       return [between(r, 8 * 60 + 50, 9 * 60 + 10), between(r, 16 * 60 + 20, 17 * 60)];
    case 'ABSENT':      return null;
  }
}

(async () => {
  const [which, fromS, toS] = process.argv.slice(2);
  const orgId = ORGS[(which || '').toLowerCase()];
  if (!orgId || !fromS || !toS) throw new Error('Usage: seed-random-attendance.ts demo|zenkara1 YYYY-MM-DD YYYY-MM-DD');
  const from = parseDateOnly(fromS), to = parseDateOnly(toS);

  const users = await prisma.user.findMany({ where: { orgId, isActive: true, email: { endsWith: '.test' } }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
  const holidays = await prisma.holiday.findMany({ where: { orgId, date: { gte: from, lte: to } }, select: { date: true } });
  const holidayKeys = new Set(holidays.map(h => dateKey(h.date)));
  const tally: Record<string, number> = {};

  for (const u of users) {
    const { policy } = await policyForUser(orgId, u.id);
    const [existing, leaves] = await Promise.all([
      prisma.attendanceRecord.findMany({ where: { orgId, userId: u.id, date: { gte: from, lte: to } }, select: { date: true } }),
      prisma.leaveRequest.findMany({ where: { orgId, userId: u.id, status: 'APPROVED', startDate: { lte: to }, endDate: { gte: from } }, select: { startDate: true, endDate: true } }),
    ]);
    const taken = new Set(existing.map(e => dateKey(e.date)));
    const rows: any[] = [];
    const mine: Record<string, number> = {};
    for (let t = from.getTime(); t <= to.getTime(); t += DAY) {
      const d = new Date(t); const key = dateKey(d);
      if ((policy.weeklyOffs ?? [0, 6]).includes(d.getUTCDay())) continue;
      if (holidayKeys.has(key) || taken.has(key)) continue;
      if (leaves.some(l => l.startDate.getTime() <= t && l.endDate.getTime() >= t)) continue;
      const r = rng(`${u.id}:${key}`);
      const kind = pick(r);
      mine[kind] = (mine[kind] ?? 0) + 1; tally[kind] = (tally[kind] ?? 0) + 1;
      const tm = times(kind, r);
      if (!tm) continue;
      rows.push({ orgId, userId: u.id, date: d, checkInAt: ist(d, tm[0]), checkOutAt: ist(d, tm[1]), source: 'SELF', checkOutSource: 'SELF', checkInPassed: true, checkOutPassed: true, notes: 'Demo attendance' });
    }
    if (rows.length) await prisma.attendanceRecord.createMany({ data: rows });
    // Rebuild the day statuses for the whole of each month touched.
    const mStart = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1));
    const mEnd = new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth() + 1, 0));
    await computeDays(orgId, u.id, mStart, mEnd);
    console.log(`  ${u.name}: +${rows.length} days  ${Object.entries(mine).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  }
  console.log('\nTotal:', Object.entries(tally).map(([k, v]) => `${k} ${v}`).join(', '));
  await prisma.$disconnect();
})().catch(async e => { console.error(e); await prisma.$disconnect(); process.exit(1); });
