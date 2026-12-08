/**
 * Fills an organization with a realistic company so you can see how the app
 * flows: departments, employees with managers, logins for every role, project
 * teams with tasks, leave (approved / pending / rejected), attendance, work
 * reports, and a little CRM and IT desk data.
 *
 *   cd server
 *   npx ts-node --transpile-only scripts/seed-company.ts zenkara1   # add staff to Zenkara1
 *   npx ts-node --transpile-only scripts/seed-company.ts demo       # create "Zenkara Demo Technologies"
 *
 * Only adds. A login whose email already exists is left alone, and the work
 * data (projects, leave, CRM, tickets…) is skipped when it was seeded before.
 * Every login it creates has the password in DEMO_PASSWORD below.
 */
import bcrypt from 'bcryptjs';
import { prisma } from '../src/utils/prisma';
import { createOrgWithAdmin } from '../src/utils/orgProvisioning';
import { ensureEmployeeForUser } from '../src/utils/employeeProvisioning';
import { ensureDefaultGroup, computeDays } from '../src/utils/attendanceRegister';
import { ensureDefaultPipeline } from '../src/modules/crm/pipelines/pipelines.service';

const DEMO_PASSWORD = 'Demo@123';
const ZENKARA1_ID = 'cmx64aepe00mlbg2g7m4vne8t';

type RoleKey = 'SUPER_ADMIN' | 'HR_MANAGER' | 'CRM_MANAGER' | 'SALES_REP' | 'IT_MANAGER' | 'IT_AGENT' | 'FINANCE' | 'EXECUTIVE' | 'EMPLOYEE';
const LEGACY: Record<RoleKey, string> = {
  SUPER_ADMIN: 'SUPER_ADMIN', CRM_MANAGER: 'CRM_MANAGER', SALES_REP: 'SALES_REP', IT_MANAGER: 'IT_MANAGER', IT_AGENT: 'IT_AGENT',
  HR_MANAGER: 'EMPLOYEE', FINANCE: 'EMPLOYEE', EXECUTIVE: 'EMPLOYEE', EMPLOYEE: 'EMPLOYEE',
};

interface Person {
  key: string; first: string; last: string; role: RoleKey | null; dept: string; designation: string;
  manager?: string; type?: 'FULL_TIME' | 'CONTRACT' | 'INTERN'; status?: 'ACTIVE' | 'PROBATION'; joinedDaysAgo: number; location?: 'HQ' | 'BLR';
  workMode?: 'ONSITE' | 'HYBRID' | 'REMOTE';
}

const DEPARTMENTS = [
  { name: 'Management', code: 'MGMT', head: 'admin' },
  { name: 'Human Resources', code: 'HR', head: 'hr' },
  { name: 'Sales', code: 'SALES', head: 'salesmgr' },
  { name: 'IT Support', code: 'IT', head: 'itmgr' },
  { name: 'Engineering', code: 'ENG', head: 'englead' },
  { name: 'Finance', code: 'FIN', head: 'finance' },
];

function roster(names: Record<string, [string, string]>, withExec: boolean): Person[] {
  const p = (key: string, rest: Omit<Person, 'key' | 'first' | 'last'>): Person | null =>
    names[key] ? { key, first: names[key][0], last: names[key][1], ...rest } : null;
  return [
    p('admin',    { role: 'SUPER_ADMIN', dept: 'Management', designation: 'Chief Executive Officer', joinedDaysAgo: 1500 }),
    withExec ? p('exec', { role: 'EXECUTIVE', dept: 'Management', designation: 'Chief Operating Officer', manager: 'admin', joinedDaysAgo: 1100 }) : null,
    p('hr',       { role: 'HR_MANAGER', dept: 'Human Resources', designation: 'HR Manager', manager: 'admin', joinedDaysAgo: 1000 }),
    p('hrexec',   { role: 'EMPLOYEE', dept: 'Human Resources', designation: 'HR Executive', manager: 'hr', joinedDaysAgo: 420 }),
    p('salesmgr', { role: 'CRM_MANAGER', dept: 'Sales', designation: 'Sales Manager', manager: 'admin', joinedDaysAgo: 900 }),
    p('rep1',     { role: 'SALES_REP', dept: 'Sales', designation: 'Sales Executive', manager: 'salesmgr', joinedDaysAgo: 500, workMode: 'HYBRID' }),
    p('rep2',     { role: 'SALES_REP', dept: 'Sales', designation: 'Sales Executive', manager: 'salesmgr', joinedDaysAgo: 260, location: 'BLR' }),
    p('itmgr',    { role: 'IT_MANAGER', dept: 'IT Support', designation: 'IT Manager', manager: 'admin', joinedDaysAgo: 850 }),
    p('ittech',   { role: 'IT_AGENT', dept: 'IT Support', designation: 'IT Support Engineer', manager: 'itmgr', joinedDaysAgo: 380 }),
    p('englead',  { role: 'EMPLOYEE', dept: 'Engineering', designation: 'Engineering Lead', manager: 'admin', joinedDaysAgo: 950, workMode: 'HYBRID' }),
    p('dev1',     { role: 'EMPLOYEE', dept: 'Engineering', designation: 'Software Engineer', manager: 'englead', joinedDaysAgo: 600, workMode: 'HYBRID' }),
    p('dev2',     { role: 'EMPLOYEE', dept: 'Engineering', designation: 'Software Engineer', manager: 'englead', joinedDaysAgo: 75, status: 'PROBATION', location: 'BLR' }),
    p('dev3',     { role: 'EMPLOYEE', dept: 'Engineering', designation: 'QA Engineer', manager: 'englead', joinedDaysAgo: 330, workMode: 'REMOTE' }),
    p('finance',  { role: 'FINANCE', dept: 'Finance', designation: 'Finance Manager', manager: 'admin', joinedDaysAgo: 700 }),
    // Staff without a login: they exist in People and the org chart only.
    p('nologin1', { role: null, dept: 'Management', designation: 'Office Assistant', manager: 'hr', type: 'CONTRACT', joinedDaysAgo: 200 }),
    p('nologin2', { role: null, dept: 'Engineering', designation: 'Engineering Intern', manager: 'englead', type: 'INTERN', joinedDaysAgo: 40, location: 'BLR' }),
  ].filter((x): x is Person => !!x);
}

const ZENKARA1_NAMES: Record<string, [string, string]> = {
  hrexec: ['Meena', 'Iyer'], salesmgr: ['Priya', 'Sharma'], rep1: ['Arjun', 'Mehta'], rep2: ['Neha', 'Gupta'],
  itmgr: ['Vikram', 'Singh'], ittech: ['Sita', 'Rao'], englead: ['Rahul', 'Verma'], dev1: ['Anil', 'Kumar'], dev2: ['Divya', 'Nair'],
  finance: ['Kavya', 'Reddy'], nologin1: ['Ramesh', 'Babu'], nologin2: ['Sneha', 'Patel'],
};
const DEMO_NAMES: Record<string, [string, string]> = {
  admin: ['Aditya', 'Rao'], exec: ['Harish', 'Chandra'], hr: ['Lakshmi', 'Menon'], hrexec: ['Farhan', 'Ali'],
  salesmgr: ['Sanjay', 'Kapoor'], rep1: ['Pooja', 'Desai'], rep2: ['Karthik', 'Raj'], itmgr: ['Manoj', 'Pillai'], ittech: ['Deepa', 'Joshi'],
  englead: ['Suresh', 'Babu'], dev1: ['Nikhil', 'Jain'], dev2: ['Ananya', 'Das'], dev3: ['Rohit', 'Shetty'],
  finance: ['Swathi', 'Krishnan'], nologin1: ['Gopal', 'Yadav'], nologin2: ['Isha', 'Malhotra'],
};

// ── dates ────────────────────────────────────────────────────────────────────
const DAY = 86_400_000;
const todayUtc = (() => { const n = new Date(); return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate())); })();
const dayOffset = (n: number) => new Date(todayUtc.getTime() + n * DAY);
const isWeekday = (d: Date) => d.getUTCDay() !== 0 && d.getUTCDay() !== 6;
/** The last `n` weekdays before today, oldest first. */
function pastWeekdays(n: number): Date[] {
  const out: Date[] = [];
  for (let i = 1; out.length < n; i++) { const d = dayOffset(-i); if (isWeekday(d)) out.unshift(d); }
  return out;
}
function nextWeekday(from: number): Date { for (let i = from; ; i++) { const d = dayOffset(i); if (isWeekday(d)) return d; } }
/** A UTC instant for an IST wall-clock time on `date`. */
const ist = (date: Date, hh: number, mm: number) => new Date(date.getTime() + (hh * 60 + mm - 330) * 60_000);

// ── main ─────────────────────────────────────────────────────────────────────
async function main() {
  const which = process.argv[2];
  if (which !== 'zenkara1' && which !== 'demo') throw new Error('Usage: seed-company.ts zenkara1 | demo');
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const roles = new Map((await prisma.role.findMany({ where: { orgId: null, isSystem: true }, select: { id: true, key: true } })).map(r => [r.key, r.id]));

  let orgId: string;
  let domain: string;
  let people: Person[];
  const existingUserByKey = new Map<string, string>(); // roster key → existing user id

  if (which === 'zenkara1') {
    orgId = ZENKARA1_ID;
    domain = 'zenkara1.test';
    people = roster({ admin: ['Asta', ''], hr: ['Rama', ''], ...ZENKARA1_NAMES }, false);
    const asta = await prisma.user.findUnique({ where: { email: 'asta@gmail.com' }, select: { id: true } });
    const rama = await prisma.user.findUnique({ where: { email: 'rama@gmail.com' }, select: { id: true } });
    if (asta) existingUserByKey.set('admin', asta.id);
    if (rama) existingUserByKey.set('hr', rama.id);
  } else {
    domain = 'zenkarademo.test';
    people = roster(DEMO_NAMES, true);
    const adminEmail = `admin@${domain}`;
    const found = await prisma.user.findUnique({ where: { email: adminEmail }, select: { id: true, orgId: true } });
    if (found?.orgId) {
      orgId = found.orgId;
      existingUserByKey.set('admin', found.id);
    } else {
      const { user, org } = await createOrgWithAdmin({
        orgName: 'Zenkara Demo Technologies', adminName: 'Aditya Rao', adminEmail, passwordHash,
        timezone: 'Asia/Kolkata', currency: 'INR',
      });
      orgId = org.id;
      await prisma.user.update({ where: { id: user.id }, data: { roleId: roles.get('SUPER_ADMIN') } });
      await prisma.subscription.upsert({
        where: { orgId }, create: { orgId, plan: 'ENTERPRISE', status: 'active', seats: 50 }, update: { plan: 'ENTERPRISE', seats: 50 },
      });
      existingUserByKey.set('admin', user.id);
      console.log(`Created organization Zenkara Demo Technologies (${orgId})`);
    }
  }

  // ── structure: locations, departments, designations ──────────────────────
  const loc = async (name: string, type: 'HEAD_OFFICE' | 'BRANCH', city: string, state: string) =>
    prisma.location.upsert({ where: { orgId_name: { orgId, name } }, update: {}, create: { orgId, name, type, city, state, country: 'India', timezone: 'Asia/Kolkata' } });
  const hq = await loc('Hyderabad HQ', 'HEAD_OFFICE', 'Hyderabad', 'Telangana');
  const blr = await loc('Bengaluru Office', 'BRANCH', 'Bengaluru', 'Karnataka');

  const deptId = new Map<string, string>();
  for (const d of DEPARTMENTS) {
    const row = await prisma.department.upsert({ where: { orgId_name: { orgId, name: d.name } }, update: {}, create: { orgId, name: d.name, code: d.code } });
    deptId.set(d.name, row.id);
  }
  const designations = [...new Set(people.map(p => p.designation))];
  for (const [i, name] of designations.entries()) {
    await prisma.designation.upsert({ where: { orgId_name: { orgId, name } }, update: {}, create: { orgId, name, level: i + 1 } });
  }

  // ── people ───────────────────────────────────────────────────────────────
  const userId = new Map<string, string>();     // roster key → user id
  const employeeId = new Map<string, string>(); // roster key → employee id
  const created: { email: string; role: string; name: string }[] = [];

  let nextCode = (await prisma.employee.count({ where: { orgId } })) + 1;
  const freshCode = async () => {
    for (;;) {
      const code = `EMP-${String(nextCode++).padStart(4, '0')}`;
      if (!(await prisma.employee.findUnique({ where: { orgId_employeeCode: { orgId, employeeCode: code } } }))) return code;
    }
  };

  for (const p of people) {
    const name = [p.first, p.last].filter(Boolean).join(' ');
    let uid = existingUserByKey.get(p.key);
    if (!uid && p.role) {
      const email = `${p.first.toLowerCase()}@${domain}`;
      const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
      if (existing) uid = existing.id;
      else {
        const u = await prisma.user.create({
          data: { orgId, name, email, passwordHash, role: LEGACY[p.role] as any, roleId: roles.get(p.role), department: p.dept },
        });
        uid = u.id;
        created.push({ email, role: p.role, name });
      }
    }
    if (uid) {
      userId.set(p.key, uid);
      const eid = await ensureEmployeeForUser(uid);
      if (eid) employeeId.set(p.key, eid);
    } else {
      // No login: find by name or create.
      const found = await prisma.employee.findFirst({ where: { orgId, displayName: name, userId: null }, select: { id: true } });
      const eid = found?.id ?? (await prisma.employee.create({
        data: { orgId, employeeCode: await freshCode(), firstName: p.first, lastName: p.last, displayName: name, joiningDate: dayOffset(-p.joinedDaysAgo) },
      })).id;
      employeeId.set(p.key, eid);
    }
  }

  // Job details and reporting lines. Existing people (Asta, Rama) only get a
  // department / manager when they don't have one; their designation is kept.
  for (const p of people) {
    const eid = employeeId.get(p.key)!;
    const isExisting = existingUserByKey.has(p.key);
    const current = await prisma.employee.findUnique({ where: { id: eid }, select: { departmentId: true, managerId: true, designation: true, locationId: true } });
    const managerId = p.manager ? employeeId.get(p.manager) : undefined;
    await prisma.employee.update({
      where: { id: eid },
      data: isExisting
        ? {
            departmentId: current?.departmentId ?? deptId.get(p.dept),
            locationId: current?.locationId ?? hq.id,
            designation: current?.designation ?? p.designation,
            ...(current?.managerId || !managerId ? {} : { managerId }),
          }
        : {
            departmentId: deptId.get(p.dept), locationId: p.location === 'BLR' ? blr.id : hq.id,
            designation: p.designation, managerId: managerId ?? null,
            employmentType: p.type ?? 'FULL_TIME', employmentStatus: p.status ?? 'ACTIVE',
            workMode: p.workMode ?? 'ONSITE', joiningDate: dayOffset(-p.joinedDaysAgo),
            probationEndDate: p.status === 'PROBATION' ? dayOffset(180 - p.joinedDaysAgo) : null,
            phone: `+91 98${String(Math.abs(hashCode(p.key + orgId)) % 100000000).padStart(8, '0')}`,
            city: p.location === 'BLR' ? 'Bengaluru' : 'Hyderabad', country: 'India',
          },
    });
  }
  for (const d of DEPARTMENTS) {
    const head = employeeId.get(d.head);
    if (head) await prisma.department.updateMany({ where: { id: deptId.get(d.name)!, headId: null }, data: { headId: head } });
  }

  // ── policies: attendance group, leave types, holidays ────────────────────
  await ensureDefaultGroup(orgId);
  const leaveTypeDefs = [
    { name: 'Casual Leave', annualQuota: 12, color: '#6366f1', approvalFlow: 'MANAGER' },
    { name: 'Sick Leave', annualQuota: 10, color: '#ef4444', approvalFlow: 'MANAGER', documentRequiredAfterDays: 2, minNoticeDays: 0 },
    { name: 'Earned Leave', annualQuota: 15, color: '#10b981', approvalFlow: 'MANAGER_HR', carryForward: true, carryForwardMaxDays: 10, encashable: true, minNoticeDays: 7 },
    { name: 'Comp Off', annualQuota: 0, color: '#f59e0b', approvalFlow: 'MANAGER', isCompOff: true },
    { name: 'Loss of Pay', annualQuota: 0, color: '#64748b', approvalFlow: 'MANAGER', isPaid: false, isUnlimited: true },
  ];
  const leaveType = new Map<string, string>();
  for (const lt of leaveTypeDefs) {
    const row = await prisma.leaveType.upsert({ where: { orgId_name: { orgId, name: lt.name } }, update: {}, create: { orgId, ...lt } });
    leaveType.set(lt.name, row.id);
  }
  const year = todayUtc.getUTCFullYear();
  await prisma.holiday.createMany({
    skipDuplicates: true,
    data: [
      [`${year}-10-02`, 'Gandhi Jayanti'], [`${year}-10-20`, 'Diwali'], [`${year}-12-25`, 'Christmas'],
      [`${year + 1}-01-01`, 'New Year\'s Day'], [`${year + 1}-01-14`, 'Sankranti'], [`${year + 1}-01-26`, 'Republic Day'],
      [`${year + 1}-03-04`, 'Holi'], [`${year + 1}-08-15`, 'Independence Day'],
    ].map(([d, name]) => ({ orgId, date: new Date(`${d}T00:00:00Z`), name })),
  });

  // ── work data (once per org) ─────────────────────────────────────────────
  const already = await prisma.team.findFirst({ where: { orgId, name: 'Project Phoenix' } });
  if (already) {
    console.log('Work data was seeded before — skipping projects, leave, attendance, CRM and tickets.');
  } else {
    await seedWork({ orgId, people, userId, employeeId, leaveType });
  }

  console.log(`\nDone for ${which}. Logins created this run (password ${DEMO_PASSWORD}):`);
  for (const c of created) console.log(`  ${c.role.padEnd(12)} ${c.email.padEnd(32)} ${c.name}`);
  if (!created.length) console.log('  (none — they already existed)');
}

async function seedWork(ctx: {
  orgId: string; people: Person[]; userId: Map<string, string>; employeeId: Map<string, string>; leaveType: Map<string, string>;
}) {
  const { orgId, userId: U, employeeId: E, leaveType: LT } = ctx;
  const has = (k: string) => U.has(k);
  const admin = U.get('admin')!;

  // Projects = internal teams of type PROJECT, plus a task list per project.
  const projects = [
    {
      name: 'Project Phoenix', description: 'Customer portal revamp: new login, ticket tracking and self-service pages.', dept: 'Engineering', lead: 'englead',
      members: ['dev1', 'dev2', 'dev3', 'ittech'],
      tasks: [
        ['Design new portal login screen', 'dev2', 'DONE', 'HIGH', -12],
        ['Build ticket tracking page', 'dev1', 'IN_PROGRESS', 'HIGH', 4],
        ['Write test plan for portal release', 'dev3', 'IN_PROGRESS', 'MEDIUM', 6],
        ['Set up staging server for portal', 'ittech', 'BLOCKED', 'URGENT', 2],
        ['Release portal v2 to customers', 'englead', 'OPEN', 'HIGH', 21],
      ],
    },
    {
      name: 'Project Atlas', description: 'Q1 sales expansion into Bengaluru: new accounts, partner meetings and campaign.', dept: 'Sales', lead: 'salesmgr',
      members: ['rep1', 'rep2', 'finance'],
      tasks: [
        ['List 50 target accounts in Bengaluru', 'rep2', 'DONE', 'MEDIUM', -6],
        ['Book 10 partner meetings', 'rep1', 'IN_PROGRESS', 'HIGH', 9],
        ['Approve Q1 sales budget', 'finance', 'OPEN', 'HIGH', 5],
        ['Launch "New Year" email campaign', 'salesmgr', 'OPEN', 'MEDIUM', 25],
      ],
    },
    {
      name: 'Project Orbit', description: 'Office IT upgrade: new laptops, Wi-Fi and backup policy.', dept: 'IT Support', lead: 'itmgr',
      members: ['ittech', 'hrexec'],
      tasks: [
        ['Order 12 replacement laptops', 'itmgr', 'DONE', 'MEDIUM', -15],
        ['Install new Wi-Fi access points', 'ittech', 'IN_PROGRESS', 'MEDIUM', 3],
        ['Collect old laptops from staff', 'hrexec', 'OPEN', 'LOW', 10],
      ],
    },
  ] as const;

  for (const pr of projects) {
    const lead = E.get(pr.lead);
    const team = await prisma.team.create({
      data: {
        orgId, name: pr.name, description: pr.description, type: 'PROJECT', leadId: lead,
        departmentId: (await prisma.department.findFirst({ where: { orgId, name: pr.dept }, select: { id: true } }))?.id,
      },
    });
    const members = [pr.lead, ...pr.members].filter(k => E.has(k));
    await prisma.teamMember.createMany({
      data: members.map(k => ({ teamId: team.id, employeeId: E.get(k)!, role: k === pr.lead ? 'LEAD' : 'MEMBER' })), skipDuplicates: true,
    });
    const creator = U.get(pr.lead) ?? admin;
    const epic = await prisma.task.create({
      data: { orgId, title: pr.name, description: pr.description, status: 'IN_PROGRESS', priority: 'HIGH', createdBy: creator,
        assigneeUserId: U.get(pr.lead), assigneeEmployeeId: lead, startAt: dayOffset(-20), dueAt: dayOffset(30), tags: [pr.name, 'project'] },
    });
    for (const [title, who, status, priority, due] of pr.tasks) {
      if (!E.has(who)) continue;
      await prisma.task.create({
        data: {
          orgId, title, status: status as any, priority: priority as any, createdBy: creator, parentTaskId: epic.id,
          assigneeUserId: U.get(who), assigneeEmployeeId: E.get(who), dueAt: dayOffset(due), startAt: dayOffset(Math.min(due, 0) - 5),
          completedAt: status === 'DONE' ? dayOffset(due) : null, tags: [pr.name], estimateMinutes: 480,
        },
      });
    }
  }

  // Attendance: check-ins for the last 10 working days, then the app's own
  // engine turns them into present / late / leave days.
  const days = pastWeekdays(10);
  const leaveDayIdx = 6; // dev1 is on approved leave this day
  const loginKeys = ctx.people.filter(p => p.role && U.has(p.key)).map(p => p.key);
  for (const k of loginKeys) {
    const uid = U.get(k)!;
    const records = days.flatMap((d, i) => {
      if (k === 'dev1' && i === leaveDayIdx) return [];
      if (k === 'rep2' && i === 2) return []; // absent, no leave applied
      const seed = Math.abs(hashCode(k + i));
      const late = seed % 7 === 0;
      const inAt = ist(d, late ? 9 : 8, late ? 50 + (seed % 9) : 45 + (seed % 14));
      const outAt = ist(d, 18, 5 + (seed % 50));
      return [{ orgId, userId: uid, date: d, checkInAt: inAt, checkOutAt: outAt, source: 'SELF', checkOutSource: 'SELF', checkInPassed: true, checkOutPassed: true }];
    });
    await prisma.attendanceRecord.createMany({ data: records });
  }

  // Leave in every state, so the approvals queue and calendar have something.
  const leave = async (k: string, type: string, start: Date, end: Date, days: number, status: string, extra: Record<string, any> = {}, approvals: { level: number; by: string; decision: string; note?: string }[] = []) => {
    if (!U.has(k)) return;
    const r = await prisma.leaveRequest.create({
      data: { orgId, userId: U.get(k)!, leaveTypeId: LT.get(type)!, startDate: start, endDate: end, days, status, appliedBy: U.get(k), ...extra },
    });
    for (const a of approvals) {
      const by = U.get(a.by);
      if (by) await prisma.leaveApproval.create({ data: { orgId, leaveRequestId: r.id, level: a.level, approverId: by, decision: a.decision, note: a.note } });
    }
  };
  const decided = (by: string) => ({ decidedBy: U.get(by), decidedAt: dayOffset(-8) });
  await leave('dev1', 'Casual Leave', days[leaveDayIdx], days[leaveDayIdx], 1, 'APPROVED', { reason: 'Family function', ...decided('englead') }, [{ level: 1, by: 'englead', decision: 'APPROVED' }]);
  await leave('ittech', 'Casual Leave', dayOffset(-20), dayOffset(-20), 1, 'REJECTED', { reason: 'Personal work', ...decided('itmgr'), rejectionReason: 'Server migration that day — please pick another date' }, [{ level: 1, by: 'itmgr', decision: 'REJECTED', note: 'Server migration that day' }]);
  const nxt = nextWeekday(1);
  await leave('rep2', 'Sick Leave', nxt, nxt, 1, 'PENDING', { reason: 'Fever, doctor visit' });
  const d2a = nextWeekday(7), d2b = new Date(d2a.getTime() + DAY);
  await leave('dev2', 'Casual Leave', d2a, isWeekday(d2b) ? d2b : d2a, isWeekday(d2b) ? 2 : 1, 'PENDING', { reason: 'Travelling home' });
  const e1 = nextWeekday(18), e2 = nextWeekday(21);
  await leave('rep1', 'Earned Leave', e1, e2, 4, 'PENDING', { reason: 'Year-end vacation', approvalLevel: 2 }, [{ level: 1, by: 'salesmgr', decision: 'APPROVED', note: 'Fine from sales side' }]);
  await leave('hrexec', 'Casual Leave', nextWeekday(4), nextWeekday(4), 0.5, 'PENDING', { reason: 'Bank work', halfDay: true, halfDayPeriod: 'PM' });

  for (const k of loginKeys) await computeDays(orgId, U.get(k)!, days[0], days[days.length - 1]);

  // Daily work reports for the last three working days.
  const reportDays = days.slice(-3);
  const writers: [string, string, string[]][] = [
    ['dev1', 'englead', ['Built ticket list API for the portal', 'Fixed pagination bug on ticket list', 'Started ticket detail page']],
    ['dev2', 'englead', ['Finished login screen design review', 'Added forgot-password flow', 'Paired with Anil on API contracts']],
    ['dev3', 'englead', ['Wrote 20 test cases for login', 'Regression test of release 1.4', 'Logged 3 bugs on ticket page']],
    ['rep1', 'salesmgr', ['Called 14 leads, 3 meetings booked', 'Sent 2 quotes', 'Partner meeting at Whitefield']],
    ['rep2', 'salesmgr', ['Researched 20 Bengaluru accounts', 'Followed up on 6 proposals', 'Demo for Skyline Infra']],
    ['ittech', 'itmgr', ['Closed 6 tickets', 'Installed 2 access points', 'Laptop setup for new joiner']],
  ];
  for (const [k, reviewer, lines] of writers) {
    if (!E.has(k)) continue;
    for (const [i, d] of reportDays.entries()) {
      const approved = i === 0;
      await prisma.workReport.create({
        data: {
          orgId, employeeId: E.get(k)!, type: 'DAILY', periodStart: d, summary: lines[i], plans: lines[Math.min(i + 1, 2)],
          blockers: k === 'ittech' && i === 2 ? 'Waiting for staging server access' : null, hoursWorked: 8,
          status: approved ? 'APPROVED' : 'SUBMITTED', submittedAt: ist(d, 18, 20), reviewerId: E.get(reviewer),
          ...(approved ? { reviewedAt: ist(new Date(d.getTime() + DAY), 10, 0), reviewedByUserId: U.get(reviewer), reviewComment: 'Good progress, thanks.' } : {}),
        },
      });
    }
  }

  // A little CRM, owned by the sales team.
  const sales = U.get('salesmgr'), rep1 = U.get('rep1') ?? sales, rep2 = U.get('rep2') ?? sales;
  if (sales && (await prisma.contact.count({ where: { orgId } })) === 0) {
    const pipeline = await ensureDefaultPipeline(orgId);
    const stages = (pipeline.stages as any[]).map(s => s.label as string);
    const acc = await Promise.all([
      ['Skyline Infra Pvt Ltd', 'Construction'], ['Aurelia Foods', 'Food & Beverage'], ['Nandan Housing', 'Real Estate'],
    ].map(([name, industry]) => prisma.account.create({ data: { orgId, name, industry, ownerId: sales } as any })));
    const contacts = await Promise.all([
      ['Arvind Rao', 'arvind@skylineinfra.example.in', 'Procurement Head', 0, rep2], ['Shalini Verma', 'shalini@skylineinfra.example.in', 'CFO', 0, rep2],
      ['Mohit Bansal', 'mohit@aureliafoods.example.in', 'IT Director', 1, rep1], ['Ritu Saxena', 'ritu@nandanhousing.example.in', 'Admin Manager', 2, rep1],
      ['Kiran Shah', 'kiran@nandanhousing.example.in', 'Managing Director', 2, sales],
    ].map(([name, email, jobTitle, a, owner]) => prisma.contact.create({ data: { orgId, name: name as string, email: email as string, jobTitle: jobTitle as string, accountId: acc[a as number].id, ownerId: owner as string, source: 'Referral' } })));
    for (const [ci, status, who, src] of [[0, 'NEW', rep2, 'Website'], [2, 'CONTACTED', rep1, 'Cold Call'], [3, 'QUALIFIED', rep1, 'Referral'], [1, 'NEW', rep2, 'Trade Show']] as const) {
      await prisma.lead.create({ data: { orgId, contactId: contacts[ci].id, status: status as any, assignedTo: who, source: src, notes: 'Interested in the annual plan' } });
    }
    for (const [title, value, si, ci, ai, who, close] of [
      ['Skyline – 120 seat licence', 1450000, 1, 0, 0, rep2, 20], ['Aurelia – IT desk rollout', 620000, 2, 2, 1, rep1, 12],
      ['Nandan – HR & payroll', 380000, 0, 3, 2, rep1, 35], ['Nandan – Annual support', 150000, 3, 4, 2, sales, -5],
    ] as const) {
      const stage = stages[Math.min(si, stages.length - 1)];
      await prisma.deal.create({ data: { orgId, title, value, stage, pipelineId: pipeline.id, contactId: contacts[ci].id, accountId: acc[ai].id, assignedTo: who, closeDate: dayOffset(close), probability: [20, 40, 65, 100][si], status: si === 3 ? 'WON' : 'OPEN' } });
    }
  }

  // IT desk tickets raised by staff, worked by IT.
  const tech = U.get('ittech') ?? U.get('itmgr');
  if (tech) {
    for (const [title, body, who, priority, status] of [
      ['Laptop very slow after update', 'My laptop takes 10 minutes to start since yesterday\'s update.', 'dev1', 'MEDIUM', 'IN_PROGRESS'],
      ['Need VPN access for client site', 'Please give me VPN access, I visit Skyline from Monday.', 'rep2', 'HIGH', 'OPEN'],
      ['Printer on 2nd floor not working', 'Paper jam error even with no paper inside.', 'hrexec', 'LOW', 'RESOLVED'],
      ['Email not syncing on phone', 'Outlook on my phone stopped syncing.', 'finance', 'MEDIUM', 'OPEN'],
    ] as const) {
      if (!U.has(who)) continue;
      await prisma.ticket.create({ data: {
        orgId, title, body, requesterId: U.get(who)!, assignedTo: status === 'OPEN' && who === 'finance' ? null : tech,
        priority: priority as any, status: status as any, resolvedAt: status === 'RESOLVED' ? dayOffset(-1) : null,
        departmentId: (await prisma.department.findFirst({ where: { orgId, name: 'IT Support' }, select: { id: true } }))?.id,
      } });
    }
  }
  console.log('Seeded projects, tasks, attendance, leave, work reports, CRM and tickets.');
}

function hashCode(s: string) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return h; }

main()
  .catch(e => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
