# Changelog

Recent changes and enhancements to the CRM & IT Desk platform, newest first. This file is written for anyone picking up the project — what changed, why, and what (if anything) you need to do before it works.

## Action required

Before testing or deploying anything below, run the pending migration:

```bash
cd server
npx prisma migrate dev --name add_schedules_and_whatsapp
```

This adds the `schedules` table and the `phone` / `notify_number` columns described below. Nothing in this changelog works until it's applied.

---

## Attendance: early check-out permission

- Employees can ask in advance to leave early: Attendance → Corrections & requests → New request → "I need to leave early", with the date (today or later), the time they plan to leave and a reason.
- The request goes to the reporting manager, team lead(s) and HR together. The manager (or anyone above them) or HR approves or rejects it under Approvals.
- Once approved, checking out from the approved time (15 minutes' grace) needs no reason, and nobody is alerted again. The session is marked "Approved early check-out: <reason>".
- If the request is still pending, was rejected, or was never sent, check-out asks for a reason as before. The dialog says when a request is still waiting, and links to asking for permission.
- Database: migration `20261209100000_early_checkout_request` adds the `EARLY_CHECKOUT` request type (additive only).

## Deploy: automatic on every push to main

- Pushing to `main` now builds the app on GitHub and deploys it to https://360.zenkara.in (workflow `.github/workflows/deploy.yml`).
- The server backs up the current version and the database (when migrations are pending) before switching, and rolls back by itself if the health check fails.
- How it works, the server setup and manual rollback: `deploy/AUTO-DEPLOY.md`.

## Attendance: late-arrival warnings

- New switch per policy group in HR Settings → Attendance Policies. Off by default, so existing groups keep working as before.
- HR picks how many warnings a month to allow (1–5 or a custom number). HR also picks what a late day past the limit counts as: **half day** (half pay) or **absent** (no pay).
- Each "Late"-band arrival in a calendar month is one warning. Arrivals already in the half-day or absent band are judged by their band and don't count. The count starts again on the 1st.
- At check-in the employee is told "Late arrival warning 2 of 3" (or that today now counts as a half day). After the limit, their reporting manager, team lead(s) and HR are told too.
- The register applies the rule: the day's reason says "late warning n of L" or "over the L-warning limit". While warnings are on, the old month-end "lates allowed / every N extra" rule is off.
- Migration `20261205120000_late_warnings_early_checkout` (already applied to the Neon database).

## Attendance: reason needed for an early check-out

- New switch per policy group, off by default. Checking out within N minutes of the shift end (default 10, quick picks 10/15/30/60 or custom) is fine. Earlier than that, the employee has to type a reason before the check-out goes through.
- The reason is sent to their reporting manager, team lead(s) and HR. It is saved on the session, and the session shows an "early" marker with the reason as its tooltip.
- No reason is asked on weekly offs, holidays, or approved full-day or afternoon half-day leave. The API refuses a check-out without a reason (428 `EARLY_CHECKOUT_REASON`), so it can't be skipped from outside the app.
- A break check-out (for example lunch) before the threshold also asks for a reason.

## Payslip PDFs now print the company logo

- Every built-in layout now draws the template's logo in its PDF, in the same place as on screen. Minimal is the exception: it is monochrome by design and has never shown a logo. This covers single payslips, the e-mail attachment and the whole-run download. Standard now shows the logo on screen too.
- The server fetches the logo URL safely through `utils/ssrfGuard`, so localhost, private ranges and cloud metadata are refused. Each redirect is checked again. The fetch has a 5-second limit and a 2 MB cap.
- Only PNG and JPEG can be drawn; a `data:image/png;base64,…` URL also works. An SVG, a WebP, a broken link or a blocked address prints the payslip without the logo and never fails it. Each logo is fetched once and cached for 10 minutes.
- Custom-HTML templates are unchanged. Code: `server/src/utils/payslipLogo.ts`.

## Payslip templates: two new layouts

- **Clean grid**: a large "PAYSLIP" + month title, with the company and address on the left and the logo on the right. Employee details sit in a four-column grid and the days in a "Salary details" row. Earnings (A) are on the left and deductions (B) on the right, with employer contributions when switched on. Net pay and the amount in words sit in a grey band, followed by a currency note.
- **Classic boxed**: a centred serif letterhead and a "Payslip for the month of …" title. Details sit in a bordered four-column box, with earnings and deductions in one ruled table and net pay in words. Grey-banded "Attendance details" and "Employer contributions" tables follow, then remarks and a print date.
- Both work with the field switches, your own fields and sections, signature and PAID stamp. The PDF and the preview match and fit on one A4 page. Bank account numbers stay masked.
- Only the layout of the two sample payslips was used; none of their names, numbers or company details are in the code.
- Code: `server/src/utils/payslipOffice.ts`. Layout keys `GRID` and `CLASSIC`; `layout` is a text column, so no migration.

## Payslip templates: your own fields and sections

HR and admins can now add whatever their office prints on a payslip that the built-in fields don't cover. Open Payroll → Templates, edit a template, then go to the **Fields** tab.

- **Your own fields** print with the employee details, e.g. Grade, Shift or Reporting manager. Each value comes from one of three places:
  - the same text for everyone;
  - a detail already held for the employee or the payslip (manager, employment type, date of birth, phone, period dates, paid days…);
  - a value typed in for each employee, from a searchable list of employees.
- **Your own sections** are titled boxes with an optional note and rows of details, e.g. a leave balance or payment notes. Each one is placed below the employee details, below earnings and deductions, or above the signature.
- One-click starting points: Reporting manager, Grade, Shift, Employment type, Leave balance, Notes and Payment details.
- They show in the live preview, the HTML payslip, e-mails and the PDF, for every built-in layout. Custom-HTML templates are not affected.
- A field with nothing to show for someone is left off their payslip. In the sample preview, a per-employee field shows "(filled in per employee)".
- Limits: 20 fields and 8 sections per template, with 20 rows per section. Labels are required. Per-employee values are kept only for people in your organisation.
- No migration is needed. The definitions are stored in the template's existing `showFields` JSON under `_extras`.
- Code: `server/src/utils/payslipExtras.ts` (new), `payslipRender.ts`, `payslipStandard.ts`, `payslipTemplates.controller.ts`; `client/src/modules/hr/payroll/PayslipExtrasEditor.tsx` (new), `PayslipTemplatesSection.tsx`, `client/src/api/payslipTemplates.ts`.

## Payroll: amounts in rupees, and payroll cycle fixes

No migration needed.

- **Payroll amounts show in the salary's own currency.** Salaries and payslips are stored in INR, but the payroll screens used the company's display currency. A company set to USD therefore showed `$30,000.00` for a ₹30,000 salary. The Employee Salaries, Pay Slips, My Payslips, payslip detail and payroll run screens now use the record's currency (INR by default). Rupees use Indian digit grouping (₹27,36,000.00) everywhere in the app. Other screens (CRM deals, invoices) still use the company currency, set under the organisation settings. (`moneyIn` in `client/src/hooks/useFormat.ts`, `formatCurrency` in `client/src/utils/format.ts`)
- **Weekly, bi-weekly and custom cycles no longer pay a full month every period.** Salary amounts are monthly. Fixed amounts and TDS are now scaled to the period (× days/30.44), and each line's basis shows the calculation. Before, a weekly payslip for Basic ₹30,000 paid ₹52,000 gross every week. It now pays ₹11,959. Monthly cycles are unchanged.
- **Saving a cycle is checked against your company first.** Before, it saved by id and only checked the company afterwards, so another company's cycle could be changed. The default-flag change now happens in the same transaction.
- **Cycle rules:**
  - Bi-weekly cycles need an anchor date. Without one, two runs could overlap and pay a week twice.
  - The default cycle can't be unticked as default or made inactive; make another cycle the default instead.
  - A cycle with people on it can't be made inactive.
  - Timing (frequency, start weekday, anchor, length) can't change once a cycle has payroll runs. Create a new cycle instead.
- **Payroll can't be run on an inactive cycle,** and a salary can't be put on another company's or an inactive cycle.

## Payroll and leave fixes

No migration needed.

**Payroll**
- **PF, ESI and PT now follow loss of pay.** When LOP is shown as a deduction line, earnings stay at the full-month figure. Before, PF, ESI and PT were also worked out on that full figure. They now use what was actually earned. Example: Basic ₹20,000 with 11 of 22 days LOP used to give PF ₹1,800; it now gives ₹1,200, and PT uses the lower slab. (`server/src/utils/payrollEngine.ts`)
- **Salary effective dates are respected.** A run uses the salary in force for that period, not whichever row is active today:
  - A raise dated next month no longer leaks into this month.
  - Re-running an old period uses the salary of that time.
  - A period before anyone's salary starts is refused.
  - A revision that starts mid-month is split by calendar days. Each line's basis says so, for example "15 days from 1 Nov + 16 days from 16 Dec".
- **Payslip numbers stay unique.** A recalculation keeps each payslip's number. New numbers continue from the highest one used, instead of counting rows (which handed out a number that was already taken).
- **Only issued payslips can be marked paid.** Before, a draft payslip could be marked paid. The employee could then see it, and the next recalculation deleted it.
- **Leavers get a final payslip.** People whose last working day falls in or after the period are included even though their login is off. Working days after their last day are unpaid, including days still ahead when payroll is run before month end.
- **Recalculate adds people** who were given a salary in the cycle after the draft was made.
- **Run review shows two new notes:**
  - pending leave in the period (counted as unpaid until it's decided)
  - a leaver's last working day

**Leave**
- **Carry-forward builds up over the years, up to the type's cap.** Before, only last year's quota was carried. With 15 days a year, nothing used and a cap of 45, the carried days now go 15 → 30 → 45. The calculation goes back to the joining year, at most 10 years. (`server/src/utils/leavePolicy.ts`)
- **Convert absence to leave** now counts days like any other leave. A weekly off or holiday is refused, and the balance must cover it (before, it always took 1 day and could push the balance below zero).
- **Approved leave replaces HR's manual "Absent" / "LOP" mark** on the same days. Before, the manual mark was kept and payroll deducted LOP for approved paid leave. Clearing the mark is recorded in the attendance audit.
- **Cancelling approved leave:** the person the request was sent to (team lead, department head…) is told about the cancellation request and can decide it.
- **Managers can see their team's leave balances.** Before, only HR could see anyone else's.
- **A morning and an afternoon half day on the same date** no longer clash. Modifying a request now also checks for clashes with other leave.
- **Leave page:** the org-wide Approvals and Employees tabs now depend on permission to *update* leave, as the server does. A role that can only *read* everyone's leave no longer gets buttons that fail.

## HR gaps: employee edit screen, probation, exits, job history, org edits, register export

No migration needed. These changes reuse existing columns: PAN is stored in `taxId`, Aadhaar in `nationalId` and UAN in `socialSecurityId`. Job history is read from the audit log.

- **Employee edit screen** (`client/src/modules/hr/EmployeeEditModal.tsx`, the **Edit** button on an employee's profile) has three tabs:
  - **Job:** designation, department, manager, dotted-line manager, location, work mode, type, status, joining date, probation end date and cost centre.
  - **Personal:** contact details, date of birth, address and similar.
  - **Bank & statutory:** PAN, Aadhaar, UAN, account and IFSC.

  It sends only the fields that changed. Values shown masked (••••) are never written back.
- **Validation on the server** (`server/src/utils/employeeLifecycle.ts`):
  - PAN, Aadhaar, UAN, IFSC and account numbers are checked for the right format and normalised.
  - Manager, dotted-line manager, department and location must be in the same organisation, and nobody can be their own manager.
  - A probation end date can't be before the joining date.
  - Status can't be set to Exited from the edit form; use **Record exit**.
- **History:** an employee's profile now has a History section (`GET /hr/employees/:id/history`). It lists:
  - transfers, promotions, manager changes and status changes, each with old and new values (names, not ids), who made the change and when
  - confirmations
  - exits and withdrawn exits
- **Probation:**
  - **Add employee** and **People → Add person** take a probation end date, and the person starts as Probation.
  - Profiles show the probation end date and warn when it has passed.
  - **Confirm employee** (`POST /:id/confirm`) moves them to Active and records the confirmation date.
- **Exits:**
  - **Record exit** now asks for the resignation date and whether the person can be rehired.
  - If the person has direct reports, you must choose who they report to next; they are moved in the same step.
  - It refuses your own exit and people senior to you.
  - When the last working day is in the past, the login is switched off at once and any department-head or team-lead post is cleared.
  - Otherwise the person stays in Notice period. An hourly job (`completeDueExits`) finishes the exit the day after their last working day.
  - **Withdraw exit** (`POST /:id/withdraw-exit`) undoes an exit during the notice period.
  - Deleting an employee who has a login is refused; record an exit instead.
- **Org Structure:**
  - Departments, teams and locations can now be edited, not only created and deleted. This includes the name, parent, head or lead, and active/inactive.
  - The ids they point at are checked against your organisation.
  - A team's lead is kept as a member of the team.
  - Edit controls only show for people allowed to change the structure.
- **Attendance → Register → Export CSV:** downloads one row per person for the month. Each row has:
  - the payroll totals: working days, paid days, LOP, present, half days, paid and unpaid leave, absent, late arrivals and the late-to-LOP note, overtime hours
  - a code per day, with a legend at the bottom

**Still to do, needs a database migration (not applied):**
- a proper job-history table
- ESIC and PF number columns
- notice-period rules per grade
- full-and-final settlement

## HR security fixes: logins, AI actions, self-approval, invites

- **Logins and roles.** People → Give login / Revoke / Change role are now HR and Super Admin only. Everywhere logins change (People and Administration → Users), seniority uses the real role rank (`assertCanChangeAccess` / `assertCanGrantRole` in `server/src/utils/roleRank.ts`), not the old role names. Before, HR Manager was stored as EMPLOYEE and so looked junior to an IT Manager. Nobody changes their own login or role. Apart from the Super Admin, you can only change logins of people junior to you and hand out roles junior to your own. So only the Super Admin can create another HR, IT or Sales Manager. Role changes on People are now audit-logged.
- **AI assistant.** Request, approve and reject leave, and manual attendance, now run the regular leave and attendance code as the signed-in user. They get the same reporting-line, not-your-own, multi-level, balance, overlap and working-day checks as the screens. Manual attendance is HR/admin only. The assistant is only shown pending leave the person could decide.
- **Direct reports** (`GET /hr/employees/:id/reports`) needs employee-read permission and only returns people the caller could already see.
- **Attendance policy groups** are checked to belong to your organisation before they are saved. Changing the default group happens in one transaction.
- **Office network (IP) check** uses Express's proxy-aware `req.ip` instead of the first `X-Forwarded-For` entry, which any browser can set. Set `TRUST_PROXY_HOPS=0` when no proxy sits in front of the server (now allowed and documented in `server/.env.example`).
- **HR on their own records.** HR can't adjust their own leave balance, modify their own leave, convert their own absence to leave, set their own salary or adjust their own draft payslip (`assertNotOwnRecord` in `server/src/middleware/requireAccess.ts`). Another HR person or the Super Admin does it.
- **Invites.** Accepting an invite now links the login to the employee record HR already created (matched on work email), instead of creating a blank duplicate with a new employee code. No existing duplicates were found in the database.

## Attendance fixes: forgotten check-outs, early-morning "today", half-days, night shifts

- **Forgotten check-out no longer becomes a 24-hour day.** Location heartbeats, "update your location" nudges and the live map now only use sessions under 20 hours old (`OPEN_SESSION_MS` in `server/src/utils/attendanceAutoCheckout.ts`). Before, today's GPS fixes attached to yesterday's open session and auto-checkout closed it with today's time.
- **Attendance screen between 00:00 and 05:30 IST.** "Today" on the employee card, the team "on leave today" list and the register's today highlight now use the organisation's calendar date (`dateKeyIn` / `todayKey` in `client/src/hooks/useFormat.ts`), not the UTC date. A session still open from a night shift counts as the current one, so Check Out stays available.
- **Morning (AM) half-day leave + afternoon work** is no longer marked Absent. Lateness is measured from the middle of the shift on those days, so arriving after lunch is on time and the day is paid in full (half leave + half worked).
- **Night shifts after midnight.** A check-in at 00:15 for a 22:00–06:00 shift now belongs to the shift that started the previous evening (`shiftDateFor` in `server/src/utils/attendanceRegister.ts`). Before, that day showed Absent and the next day got a very late arrival. The cut-off is halfway between shift end and next start (14:00 for 22:00–06:00).

## IT and Sales managers: their own team only in HR

- IT Managers and Sales Managers no longer get HR powers just from their role. HR settings, attendance policies, holidays, office locations, Face ID enrolments, everyone's attendance and leave, leave types and balances, departments, teams, locations and adding or removing employees now belong to **HR and the Super Admin** only.
- In HR they work their **own team** (people who report to them): approve or reject their leave and attendance requests, see their attendance, the office map and their work reports. Their own leave, attendance and payslips work as for any employee.
- The **HR Settings** and **Org Structure** menu items are hidden for them.
- Office movement history (office map and entry/exit events) is now open org-wide to HR (attendance read for everyone), and otherwise limited to the caller's team members and reports.
- Data change already applied: the built-in *IT Manager* and *Sales Manager* roles had every `hr.*` permission at "All". They were narrowed to the team scopes above (`TEAM_MANAGER_HR` in `server/src/utils/permissions.ts`). An admin can still widen a role under Roles & Permissions if needed.

## HR can approve Face ID re-enrolments

- Face ID re-enrolment requests (People → Face Approvals) can now be reviewed, approved and rejected by **HR** as well as the Super Admin.
- "HR" means the HR Manager role, or a custom role that holds `hr.attendance.update` across the organization. The built-in IT Manager and Sales Manager roles also hold that permission (for attendance), but they are not HR, so they still can't review faces.
- New safeguard: nobody except a Super Admin can approve or reject their **own** re-enrolment. That stops an HR person swapping their own Face ID without anyone checking.
- HR now gets the "Face ID re-enrolment awaiting approval" notification too.
- Employee-facing wording says "HR or an admin" instead of "a Super Admin".
- Unchanged: resetting (deleting) someone's Face ID from HR Settings is still Super Admin only.
- Server: `utils/faceReenrollment.ts` (`faceReviewerIds`, `isFaceReviewer`), the `requireFaceReviewer` gate in `attendance.routes.ts`, and `assertNotOwnRequest` in `attendanceFace.controller.ts`. Client: `useCanReviewFaces` in `api/faceReenrollment.ts`.

## Org chart as a tree diagram

- The Org chart (Employees → Org chart, and Org Chart in the menu) is now a top-down tree instead of an indented list:
  - Each person is a card with their photo, name, designation and a colour-coded department tag. Lines run from each manager down to their reports.
  - A manager with 3 or more reports who have no team of their own shows them in a column under the manager, which keeps wide teams narrow.
  - The "N reports" button under a card folds or unfolds that branch. A folded card also shows the size of its whole team. Expand all and Collapse buttons are at the top. Organisations of over 40 people start folded below the second level.
  - It opens fitted to the view, with the whole tree visible (never larger than 100%). It re-fits when a branch is opened or closed and when the window is resized, until you zoom by hand.
  - Zoom with − / + (or Ctrl + scroll). Click the percentage to reset it to 100%. "Fit to screen" goes back to the fitted view. Drag the background to move around.
  - "Find a person" highlights matches. Press Enter or click a name to open the branches above that person and scroll to them.
  - Clicking a card opens that person's employee profile.
- New: `client/src/modules/hr/OrgTree.tsx`. The connector lines are CSS in `index.css` (`.org-tree`).

## Attendance office map, and People by location

- **Attendance → Office map** (HR, admins, and managers for their own team):
  - Pick an office and a day. Everyone assigned to that office is listed as Present, Checked in elsewhere, On leave or Absent, with a count for each that also works as a filter. A search box filters by name, code or department.
  - Each person who checked in is a point on the map, at the place they checked in, inside the office boundary. Points that land on the same spot are spread a few metres apart so each can be clicked.
  - Clicking a point or a name shows who it is: designation, department, office, check-in and check-out times, hours worked, where they checked in, email and phone.
  - "All offices" shows everyone. People who checked in inside an office they aren't assigned to also appear on that office's map.
  - It uses the position recorded at every check-in, so it works whether live location sharing is on or off. It refreshes every minute when showing today.
  - Uses Google Maps when the key is set, OpenStreetMap otherwise.
  - New endpoint: `GET /hr/attendance/office-map?officeId=<id|all>&date=YYYY-MM-DD`. An employee belongs to an office when their HR location is the office's location.
- **People:** a new "All locations" filter next to "All departments" (including "No location set"). Each person's location now shows on their row. `GET /people` accepts `locationId`.
- Fix: the "who is inside which office" counts (`GET /hr/attendance/office-locations/presence`, shown in HR Settings → Office locations when live location sharing is on) never counted anyone inside a **circular** office. Only polygon offices ever matched. They now use the same inside-the-boundary check as check-in.
- Demo data: the demo staff's (`.test`) November check-ins now have a check-in position (Hyderabad office, or Bengaluru for the two Bengaluru staff), so the map has points to show.

## Leave: choose who to send the request to

- The "Apply for leave" dialog has a new **Send request to** field. The list is built for each employee:
  - their reporting manager (the default);
  - the team lead of each team they're in;
  - their department head;
  - their manager's manager;
  - HR (HR Manager roles) and admins.
  Someone who fills several of these roles appears once, with all of them listed.
- The chosen person gets the notification and email, sees the request in Leave → Approvals (even with no direct reports) and can approve or reject it. They can also open its documents.
- The manager line, HR and admins can still decide it as before. Multi-step leave types still need their later steps.
- Each request shows "Sent to …" in the lists.
- The server refuses an approver who isn't on the employee's list.
- New endpoint: `GET /hr/leave/approvers`. `POST /hr/leave/requests` accepts an optional `sendToId`.
- **Database:** migration `20261204150000_leave_sent_to` adds an empty `sent_to_id` column to `leave_requests`. It has been applied to Neon.

## Google Maps for attendance

- The attendance maps use Google Maps when `VITE_GOOGLE_MAPS_API_KEY` is set (for local dev: `client/.env.local`, git-ignored):
  - HR Settings → Office locations: the small boundary preview of each office;
  - the "Draw office boundary" editor (click to add corners; Map / Satellite switch; Google zoom and full-screen buttons);
  - Attendance → Live map: office geofences, people, trails, and a details pop-up when you click a person.
- Office-address search (`GET /hr/attendance/geocode`) uses Google's Geocoding API when `GOOGLE_MAPS_API_KEY` is set in `server/.env`, falling back to OpenStreetMap if Google can't answer.
- Without the keys everything keeps working on OpenStreetMap, as before.
- New shared pieces in `client/src/shared/maps/GoogleMapKit.tsx` (map, circle, polygon, line, dot, fit-to-view). New client package: `@vis.gl/react-google-maps`.
- The boundary editor now fits the map to the shape once when it opens, instead of after every click.
- Google Cloud: the key needs the Maps JavaScript API and the Geocoding API enabled.
- Render: `render.yaml` declares `GOOGLE_MAPS_API_KEY` (server) and `VITE_GOOGLE_MAPS_API_KEY` (static site) with `sync: false`, so the values are entered in the Render dashboard, not the repo. The client key is built into the public JS, so it needs a redeploy of the static site after setting it. Restrict it to your site's URL.

## Team pay slips list (from GitHub)

- Payroll has a new first tab, **Pay Slips**, for payroll admins (Super Admin or a role with `hr.payslip.read` at org scope). It lists everyone's issued pay slips (drafts are hidden), with a month picker that opens on the latest month, a search by name or department, and a View button. Admins land on this tab; the page title reads "Monthly Pay Slips".
- **My Payslips** is now a table: Month, Basic Salary, Allowances (every earning except Basic), Deductions, Net Pay and View, with a month filter when there is more than one month. The title reads "My Pay Slips".
- Uses the existing `GET /hr/payroll/payslips?scope=org`; no server change.

## HR navigation extras from GitHub

- HR Settings: a row of pill buttons under the title (Office Locations, Attendance Policies, Holidays, Verification, Leave Types) that scroll to each section.
- Attendance: the header shows a clock icon, today's date and, for HR/admins, a "Mark Attendance" button that opens the Register.

## New look brought over from GitHub (Zenkara-development/Zenkara-360)

- **Login page** redesigned (GitHub commit `4feeff2`), keeping the local "organization suspended" message. The Google sign-in button shows only when `VITE_GOOGLE_CLIENT_ID` is set.
- **AI assistant** is now an animated 3D robot that reacts to the chat (listening, thinking, talking, happy, error). It falls back to a flat robot when WebGL isn't available. New client packages: `three`, `@react-three/fiber`, `@types/three`.
- **Pastel stat cards** (`PastelStatCard`, with an optional `hint` line added locally) on:
  - Dashboard: GitHub's redesign (welcome banner, overview cards, Quick Access tiles), with the local product and feature switches still deciding what each person sees;
  - Attendance: Total / Present / Absent / On Leave cards and GitHub's "Today" table (check-in, check-out, working hours, On Leave), for HR and for team leads (their own team);
  - Leave: Pending / Approved / Rejected / Days taken, and the balance cards;
  - People, Employees and Org Structure (Org Structure also has a Designations card).
- **Theme:** GitHub's larger `index.css` (pastel tile colours, robot styles, page-header icons, pill tabs). `PageHeader` takes an `icon`; `Card` and `Tabs` got GitHub's styling hooks.
- Local features on these pages (team-lead views, approvals, attendance requests, permission checks, employee attendance history) were kept.
- **Payroll → Employee Salaries** (GitHub commit `040f38a`): a redesigned table (avatar, department, cycle, Basic, CTC per year, effective date) and a salary dialog with a live payslip preview for the current month, including a "What if LOP days" box. The local file had not changed since GitHub's previous version, so GitHub's file was taken as is.
- Every GitHub commit is now in the local copy.

## HR features brought over from GitHub (Zenkara-development/Zenkara-360)

Merged from GitHub commits `9401e00`, `ebf66d9`, `861089c`, `5d92fc6` and `0f9b029`. Local changes in the same files were kept. Not brought over: `040f38a` (Employee salaries section) and `4feeff2` (login redesign).

- **Polygon geofences.** HR Settings → Office locations can now use a circle or a polygon drawn on a map, with place search, an "Entry / exit events" log per office and a presence view.
  - Migration `20261111025019_polygon_geofencing` (applied to Neon; `ROLLBACK.sql` is in the folder).
  - See `POLYGON-GEOFENCE-MIGRATION.md`.
- **Face ID re-enrolment.** An employee can ask to replace their Face ID; a Super Admin approves or rejects it under People → Face Approvals.
  - Migration `20260924090000_face_reenrollment_requests` (applied to Neon).
  - Deleting someone's Face ID is now Super Admin only.
- **HTML payslip designer.** Payroll → Templates → "Start from HTML": write the payslip in HTML/CSS with `{{fields}}`, with a live A4 preview and the PDF made from the same markup. The standard template was also redesigned.
  - Fixed a bug carried over from GitHub: the code editor showed attribute values with doubled quotes (`class=""sheet""`).
- New tests: `server/tests/unit/geofence.test.ts`, `tests/e2e/face-reenrollment.spec.ts`, `tests/e2e/polygon-geofence.spec.ts`. Unit tests pass (215); the e2e tests have not been run.

## November demo payroll

- New `server/scripts/seed-random-attendance.ts` adds random but realistic check-ins for demo logins over a date range:
  - mostly on time, with some late, late-but-stayed-back, very late, half-day, early-exit and absent days;
  - the same input always gives the same days;
  - days that already have a check-in, weekly offs, holidays and approved leave are skipped.
- Ran it for Zenkara Demo Technologies, 1–18 Nov: 175 days added.
- Ran November 2026 payroll there as the HR Manager, then finalised it.
  - 14 payslips: gross ₹12,07,050, deductions ₹1,30,398, net ₹10,76,652, 26 Loss of Pay days in total.

## Demo salaries for everyone

- New `server/scripts/seed-salaries.ts` gives every demo login (emails ending in `.test`) in Zenkara1 and Zenkara Demo Technologies a monthly salary by job title, from 1 Nov 2026. It can be run again safely.
- It added 23 salaries; Nikhil kept his existing one. Real users (Asta, Rama) were left alone.
- Zenkara1 had no payroll setup, so it now has the standard salary components and a Monthly cycle.

## Register no longer shows days to come as Absent

- On 3 December the register showed every employee as "2 / 22 paid, 20 LOP", because the days still to come were counted as Absent, and so was today.
- Now:
  - later days show "·" (not yet), and today shows "•" while the person is checked in;
  - weekly offs, holidays and approved leave ahead still show;
  - the Paid / Work, LOP and Late totals count only finished days;
  - HR corrections always count.
- Payroll was never affected: it already treats future days as paid.

## Attendance → salary: late made up by staying back, day-by-day history, salaries for HR only

- **New shift-group setting** (HR Settings → shift groups): "Forgive a late arrival when the person stays back for the full shift length".
  - Example on a 9:00–18:00 shift: someone who comes at 10:00 and leaves at 19:00 is Present, with no pay cut and no late mark.
  - Coming at 10:00 and leaving at 18:00 is still Late.
  - Off by default.
  - Migration `20261204000000_late_waiver`, applied to Neon.
  - The logic is in `attendanceEngine.ts` (`evaluateDay`).
- **Attendance history on the employee profile:** People → click a name, or Org Chart → click a person.
  - The profile shows every day of the month: status, check-in, check-out, hours worked, late and early minutes, overtime, the paid share, and HR edits.
  - The totals (working days so far, present, late, half day or absent, leave, paid days, unpaid days) are what payroll uses.
  - Today shows as "In progress" while the person is checked in.
  - Who can see it: HR and admins see anyone's, managers see their team's, and everyone else only their own.
- **Salaries and payroll limited to HR and the Super Admin:**
  - Salaries, payroll runs, pay items, cycles, payslip templates and other people's payslips are now limited to the Super Admin and roles with the salary or payslip permission (HR Manager).
  - IT and Sales Managers no longer get them just because of their role. They still see their own payslips.
  - The narrow-role-scopes script removes those grants from existing manager roles.
- **Test offices:** "Hyderabad test office" (50 km radius) was added to Zenkara1 and Zenkara Demo Technologies so check-in works. Edit it in HR Settings → Offices.
- **How it flows** (already in place, now checked end to end):
  1. Check-in and check-out sessions are recorded.
  2. Each day is given a status and a paid share under the person's shift group.
  3. The month's paid days, unpaid days and late penalties are added up.
  4. The payroll run prorates pay or deducts Loss of Pay (`LOP = gross ÷ working days × LOP days`).

## People pages: no "Add" button for staff who can't add people

- **Add buttons:** "Add person" (People) and "Add employee" (Org Chart / Employees) now only show for people who can create employee records: Super Admin, HR Manager, and the IT and Sales managers.
  - That covers the header button and the "nobody here yet" shortcut.
  - The headcount cards (total, can sign in, no login, on notice) are hidden from everyone else too.
- **Fixed popup:** employees got an "Insufficient permissions" popup on People, because the department filter's list of departments (and offices) was refused.
  - Every signed-in user can now read department and office names (`BASELINE_SELF_GRANTS` in `utils/permissions.ts`).
  - Creating or changing departments still needs HR or admin rights.

## Front-line roles see only their own records

- **Who sees what:**
  - **Sales Reps:** only their own contacts, leads, deals and quotes. That's what they own or are assigned, and it covers lists, record pages, edits, deletes, deal totals, the dashboard and search.
  - **IT Technicians:** tickets assigned to them, unassigned tickets (the queue), and tickets they raised.
  - **Other roles outside IT** (Sales Manager, HR, Finance, Employee): only the tickets they raised.
  - **Unchanged:** Super Admin, Sales Manager (all CRM records) and IT Manager (all tickets) still see everything in their area.
- **Rules live in the role:** the defaults are in `utils/permissions.ts` (`ROLE_SCOPE_DEFAULTS`), and `utils/recordScope.ts` turns a role's scope into a database filter.
  - An admin can widen or narrow a role in Roles & Permissions: Own, Team, Department or All.
- **Existing databases:** run `npx ts-node --transpile-only scripts/narrow-role-scopes.ts` once. It only changes grants that are still "All". This has already been done on the Neon database.
- **Reps can see deal totals:** `/crm/deals/reports` is now open to Sales Reps, with totals for their own deals only, so their dashboard shows their own pipeline.
- **Not yet scoped:** the AI assistant and the Analytics and Reports pages still read across the whole organization. Those pages are only shown to managers.

## Fix: switching users showed the previous user's role and data

- **Problem:** after signing out and signing in as someone else in the same browser, the app kept the previous user's cached server data for a few minutes.
  - That data included their permissions, so a Sales Rep's sidebar said "Super Admin". It also included dashboard numbers and lists.
- **Fix:** `AuthContext` now clears the React Query cache whenever the signed-in user changes.

## Demo company data, and "who can use it" per role

- **Seed script:** `server/scripts/seed-company.ts` fills an organization with a working company so the flows can be tried end to end.
  - It adds 6 departments, 2 offices, employees with managers (2 of them without a login), and a login for every built-in role.
  - It also adds 3 projects as teams with task lists, plus 10 days of check-ins that the attendance engine turns into present, late, absent and leave days.
  - It adds leave in every state (approved, rejected, pending with the manager, pending with HR), daily work reports, and some CRM accounts, contacts, leads, deals and IT tickets.
  - `... seed-company.ts zenkara1` adds the staff to Zenkara1 around Asta (CEO) and Rama (HR head). `... seed-company.ts demo` creates "Zenkara Demo Technologies".
  - It only adds data: existing logins are left alone, and the work data is skipped if it was seeded before.
  - The logins are listed in `DEMO_LOGINS.md`.
- **Platform admin, feature page:** a new "Who can use it" row shows each built-in role as full, part or none. It uses the same menu rules as the organization app.

## Platform admin: left panel with every feature of the app

- **Left panel:** /platform-admin now has a sidebar, like the organization app.
  - At the top: Organizations, New organization, Pricing and Platform settings.
  - Below: every part of the app grouped as CRM, IT Desk, HR, Payroll, Workspace tools and Core (always on). That's 38 entries, of which 26 can be switched per organization.
- **Feature page:** clicking an entry opens a page that shows what it does, whether it can be switched off, and every organization with a switch for it (or "Always on", or "IT Desk is off").
  - Clicking an organization's name opens its detail panel.
- **Code:** the catalog with descriptions is in `client/src/pages/platform/featureCatalog.ts`, and the sidebar and feature page are in `PlatformNav.tsx`. No server or database change.

## Platform admin: switch single features per organization, and set users' roles

**Migration** `20261203230000_org_features` adds `organizations.disabled_features` (text array, empty by default). Applied to production Neon on 2026-12-03, and nothing changed for existing organizations.

- **Products & features** panel in each organization's detail:
  - Each product (CRM, IT Desk, HR, Payroll) has a switch and an expandable list of its features.
  - CRM: contacts & accounts, leads, pipeline, quotes, invoices, campaigns.
  - IT Desk: tickets & categories, knowledge base, assets, change requests, customer portal.
  - HR: attendance, leave, work reports.
  - "Workspace tools" work with any product: inbox, team chat, automation, AI Builder/Studio, analytics & reports pages, custom modules, web forms, CSV import, Slack, Teams, SSO, API keys.
  - Saved with the same `PUT /api/platform/orgs/:id/products`, now taking `disabledFeatures`, and audited.
- **When a feature is off:** it disappears from that organization's sidebar and dashboard shortcuts, and its page shows "isn't switched on". Its API answers `403` with code `FEATURE_DISABLED`, while a whole product switched off answers `PRODUCT_DISABLED`. No data is deleted.
  - AI tools are hidden in the app only, because the shared `/api/ai` endpoints also serve search and the command bar.
- **Organizations table:** has a Products column showing the switched-on products and how many features are off.
- **Users and roles:** each login in the organization's people list has a role picker, with the built-in roles plus the organization's own custom roles.
  - Saved with `PATCH /api/platform/orgs/:id/users/:userId { roleId }`.
  - The last active admin can't be demoted.
  - A role change ends that user's sessions so it applies at once.
- **Code:** server in `utils/orgProducts.ts` (feature catalog) and `middleware/authenticate.ts`; client in `shared/products.ts`.

## Platform admin: choose which products each organization gets

**Migration** `20261203220000_org_products` adds `organizations.enabled_products` (text array, default all four). Every existing organization keeps CRM, IT Desk, HR and Payroll. **Not yet applied to production Neon.** The server code reads this column, so apply the migration before deploying.

- **Products section** in each organization's detail panel on /platform-admin has switches for CRM, IT Desk, HR and Payroll, saved with `PUT /api/platform/orgs/:id/products`.
  - Payroll needs HR, and at least one product must stay on.
  - Each change is written to the audit log with the before and after lists.
- **New organization** has a product choice, with all four ticked by default.
- **Switching a product off** hides it from that organization's sidebar and dashboard. Its pages show "isn't switched on", and its API answers `403` with code `PRODUCT_DISABLED`. Nothing is deleted, and switching it back on restores everything.
- **What each product covers:**
  - CRM: contacts, leads, pipeline, quotes, invoices, campaigns.
  - IT Desk: tickets, categories, knowledge base, assets, change requests, customer portal.
  - HR: attendance, leave, work reports, HR settings.
  - Payroll: salary runs and payslips.
  - People, org chart, org structure, calendar, approvals, chat and admin stay available whatever is switched on.
- **Where it's enforced:** the server checks in `middleware/authenticate.ts` using `utils/orgProducts.ts`, cached for 30 seconds and refreshed at once on the server that saved the change. The client uses `shared/products.ts`.

---

## Leave policy: rules, accrual, cancellations, multi-step approval, comp-off, encashment

**Migration** `20261203200000_leave_policy`, additive only:
- New columns on `leave_types`, `leave_requests` and `leave_balance_adjustments`.
- New tables `leave_approvals` and `leave_quota_history`.
- New enum values `COMP_OFF` (attendance requests) and `LEAVE_REQUEST` (attachments).

Every new setting defaults to the old behaviour, so existing leave types work as before until HR changes them. **Applied to production Neon on 2026-12-03.** The server code reads the new columns, so any other database needs `npx prisma migrate deploy` (direct, non-pooler URL) first.

New settings per leave type (*HR Settings → Leave types → Policy rules*):
- **Approval flow:** *Reporting manager* (as before), *Manager then HR*, or *Manager then their manager*.
  - Each step is recorded with who approved it.
  - One person can't approve two steps, and nobody approves their own leave.
  - HR or an admin approving at any step settles the whole chain, so a request can't get stuck.
  - Rejecting at any step ends the request.
  - The next approver is notified.
- **Monthly accrual:** a twelfth of the quota is earned each month, and only what's earned so far can be used.
- **Pro rata for joiners:** someone joining mid-year gets the quota from their joining month.
- **Not during probation:** uses the employee's probation end date (or a PROBATION status).
- **Notice, longest request, back-dating:** minimum notice in days; longest single request; whether past dates are allowed and how far back. HR applying on someone's behalf is exempt from notice, back-dating and probation, but not from the longest-request limit.
- **Supporting document:** for requests longer than N days, approval waits until a document is attached.
  - The employee (or HR) uploads it from the request. Their reporting line and HR can view and download it.
  - These files are kept out of the general attachments endpoints.
- **Sandwich rule:** weekly offs and holidays between two leave days count as leave.
- **Comp-off type:** an employee who worked on a holiday or weekly off raises a **comp-off** request (*Attendance → Corrections & requests*).
  - Their manager approves it. They are credited 1 day for a full day's work, or ½ for a half day.
  - Credits lapse after the type's expiry (90 days by default).
  - The day's sessions must be recorded first.
- **Encashable:** HR can record days paid out (*Leave → Employees → Encash*). They leave the balance; the payment itself is still done in payroll.

Also:
- **Cancelling approved leave:** the employee clicks *Ask to cancel* with a reason. Their reporting line or HR allows it (status becomes CANCELLED and the days return to the balance) or refuses it with a reason (the leave stays approved).
- **Quota changes no longer rewrite the past:** changing a type's quota records the old value for earlier years (`leave_quota_history`).
- **Leave crossing New Year** is split, and each year's days are checked against and taken from that year's balance.

Known limits:
- A comp-off credit belongs to the year of the day worked.
- The sandwich rule changes the balance only; the attendance register still shows those days as weekly off or holiday.

---

## Attendance: local time zone, night shifts, faster register, audited HR sessions

No migration; code only.

- **Dates follow the organization's time zone.** A check-in is dated by today in the person's attendance time zone: the policy group's zone, else `Organization.timezone`. It used to be the server's UTC date, so in India anything before 05:30 landed on the previous day. The Today view, attendance request limits, "My attendance" default month, the live-map trail default and payroll's "future days" cutoff use the same rule. *Set the organization's time zone (for example `Asia/Kolkata`) if it is still `UTC`.*
- **Night shifts.** Check-out now finds your open session by age (started in the last 20 hours) instead of by today's date, so a 22:00–06:00 shift can be checked out after midnight. The session keeps the date it started on. The day engine measures late arrival, early leaving and overtime from the shift start across midnight. Day shifts give the same numbers as before, except that working past midnight now counts as overtime instead of "left 17 hours early".
- **Faster register.** Each person's month is computed once instead of twice. Unchanged days are no longer re-saved; a repeat load of an unchanged month writes nothing, where 100 people used to mean about 6,000 writes per view. Up to six people are computed at a time.
- **HR-added sessions** (`POST /hr/attendance/manual`) are now written to the attendance change history, and the day's status is recalculated straight away. A session must have a check-in time, check-out must be after check-in, and a session overlapping one already recorded that day is refused (`409`).

Still open: people without a login can't have attendance or leave (both are tied to user accounts). Day-of-month boundaries in the register query still use UTC midnight, which only matters for a person's very first hours of the 1st.

---

## Leave and attendance: approval by reporting line, attendance requests, team views

**Migration** `20261203180000_attendance_requests` adds the `AttendanceRequestType` and `AttendanceRequestStatus` enums and a new `attendance_requests` table. No existing table changes. **Applied to production Neon on 2026-12-03.** Any other database needs `npx prisma migrate deploy` (direct, non-pooler URL) before the request endpoints work; until then they answer `503` and the register ignores requests.

**Leave**
- **Who approves:** a leave request goes to the person's reporting manager (`Employee.managerId`). Anyone above them in the chain (Member → Team Lead → Manager → …) can approve or reject, and so can HR or an admin (`hr.leave.update` at org-wide scope). Approve and reject are open to every role; the check happens in the controller.
- **No self-approval:** nobody can approve or reject their own leave, and "apply on behalf" with auto-approve is refused for yourself.
- **Notifications:** the reporting manager is notified (bell and email). If someone has no manager with an active login, the org-wide approvers get it instead. Before this, every admin got every request.
- **Team view:** `GET /hr/leave/requests?scope=team` lists everyone below you. Each row has `canDecide`. The Leave page shows a **Team approvals** tab to anyone with direct reports. HR and admins keep the org-wide **Approvals** and **Employees** tabs, and they alone can modify or cancel approved leave.
- **Working days only:** leave days now skip the person's weekly offs and holidays (non-optional ones at their location). Leave that falls entirely on offs or holidays is refused.
- **Balance enforced:** applying is refused when the days asked exceed the balance minus the person's other pending requests of that type. Approval re-checks the balance. Unlimited types are never checked.
- **Double approval:** two approvers clicking at once can no longer both decide the same request; the second gets `409`.

**Attendance**
- **Requests:** employees can raise a **missed punch** (forgot to check in or out), **work from home** or **on duty** request (*My Attendance → Corrections & requests*). Their manager chain or HR decides under **Attendance → Approvals**, with the same rules as leave: no self-approval, and a reason is required to reject.
  - Approving a missed punch either creates a MANUAL session, refusing times that overlap an existing session, or closes that day's open session.
  - An approved WFH day counts as `WFH` and an approved on-duty day as `PRESENT`, both paid in full.
  - Every approval is written to the attendance audit trail.
  - Limits: requests go back at most 60 days, WFH and on duty can be up to 60 days ahead, a missed punch can't be in the future, one request per type per day, and none on a full-day leave.
- **Team views:** a team lead or manager now sees **Team today** and **Team register** for the people below them. HR and admins still see everyone, and only they can correct a day directly.
- **Half-day pay fix:** a half-day leave with no punches for the other half now pays 0.5 for paid leave and 0 for unpaid. It used to pay 1 and 0.5.

Known gaps not covered here: "today" is still the UTC date, and a session closed automatically by the auto-checkout can't be fixed through a missed-punch request (HR can still correct it in the register).

---

## Platform admin: organization management (signups, create, suspend, admins)

**Migration** `20261203150000_org_suspension` adds the `OrgStatus` enum and three columns to `organizations`: `status` (default `ACTIVE`), `suspended_at` and `suspended_reason`. Nothing is removed. **Applied to production Neon on 2026-12-03.** The server code reads these columns, so any other database needs `npx prisma migrate deploy` (direct, non-pooler URL) before it runs this code.

The platform admin (`PLATFORM_ADMIN`, created with `npm run platform:admin`) now runs the whole life of an organization from `/platform-admin`:

- **Signup requests:** a card at the top lists requests waiting for a decision (and past ones on demand), with **Approve** and **Reject** buttons. It never shows password hashes or approval tokens. Approving here and approving through the emailed link run the same code (`utils/orgProvisioning.ts`), which creates the organization, its first admin login and that admin's employee record.
- **New organization:** creates an organization and its first admin directly, with plan, seats, time zone and currency. The admin gets a one-time **set-password link** valid for 7 days. It is emailed, and also shown to the platform admin to copy in case email isn't set up. Nobody else ever knows the password.
- **Suspend / reactivate:** suspending needs a reason. It signs out every session in the organization at once, and every API call from that organization is then refused with `403` (code `ORG_SUSPENDED`, cached for 30 s per server). Sign-in, token refresh, SSO and invite acceptance are refused too. The app sends a signed-in user to the sign-in page with "access suspended". No data is deleted, and reactivating restores access.
- **Admins and logins** (in the organization's detail panel): add an admin (an existing login in that organization is promoted; a new email gets a new admin login and a set-password link), remove admin rights (the login becomes an Employee), deactivate or reactivate a login (deactivating signs it out), and send a fresh password link. An organization can never be left without an active admin. Logins belonging to another organization are refused.
- **Org list:** shows each organization's status and admin, and the stats show how many are suspended.
- Every platform action is written to the audit log under the platform admin's id.
- Licensed modules ("what an organization can use") stay where they were: the License / Plan section (choose CUSTOM to pick modules).

**Verified** on a local copy of the database: 40/40 checks pass, covering approve, reject and the email link; create plus set password plus sign-in; promote, add, demote and deactivate, including the last-admin and other-organization guards; suspend (API refused, sign-in refused with the reason, session revoked, other organizations unaffected) and reactivate; and the audit log. The earlier suites still pass (HR 19/19, work reports 24/24, calendar 33/33). Also checked in the browser: creating an organization (link shown), the detail panel, suspending from the panel, and a signed-in user of a suspended organization being sent to the sign-in page with the message. Both apps type-check.

---

## Organization calendar: holidays, company events, who's away, anniversaries

**Migration** `20261203120000_org_calendar` adds the `org_events` table and the `OrgEventCategory` enum; no existing table is changed. **Applied to production Neon on 2026-12-03.** On any database without it, `/api/hr/calendar` returns 503 and the page says the calendar isn't available. Apply it with `npx prisma migrate deploy`, using the direct (non-pooler) URL.

- **Page:** sidebar → **Calendar** (`/calendar`), for everyone. It's a month grid (Monday first) with a panel for the selected day and a "Coming up" list. Each kind of entry can be shown or hidden from the legend.
- **What's on it:**
  - **Holidays:** the same table attendance and payroll use. People see the holidays for their own location; HR sees all of them, with location-limited ones labelled.
  - **Company events** (company, meeting / town hall, training, celebration, deadline, other): all-day or timed, can run over several days (up to 31), with a venue or link. Each is for everyone, or only for chosen departments and/or locations, and people outside the audience can't see or open it.
  - **Who's on leave** (approved leave only). You see your own leave, everyone below you (with the leave type), and your manager and department colleagues (as "On leave", with no type). HR sees everyone.
  - **Work anniversaries** (from the joining date), for everyone.
  - **Birthdays:** org-wide HR / Admin only, because date of birth is a masked field.
- **Who manages it:** HR Manager and Admin (new catalog keys `hr.calendar.*`) can add, edit and delete events, and add, rename or delete holidays from the calendar. Holidays limited to certain locations are edited in HR Settings → Attendance → Holidays, because the holiday save replaces the location list. Adding or editing an event can notify the whole audience in the app.
- **API:** `GET /api/hr/calendar?from&to` (at most 120 days), plus `GET`, `POST`, `PUT` and `DELETE /api/hr/calendar/events[/:id]`.

**Verified** on a local copy of the database: 33/33 checks pass, covering:
- audience filtering by department and location, for both events and holidays;
- leave visibility for the manager, a colleague in the same department, another department, the person themselves and HR;
- birthdays shown only to HR, and anniversaries shown to everyone;
- employees refused when adding or deleting events and holidays;
- input validation and range limits;
- editing and deleting events, and notifications.

Also checked in the browser: as HR, adding a department-only timed event (3 people notified) and opening it; as an employee in another department, the event, the location-limited holiday and the colleague's leave are hidden, and there are no buttons to add events or holidays. Both apps type-check.

---

## Work reports: daily / weekly reports that go up the reporting line

**Migration** `20261203090000_work_reports` adds the `work_reports` table and two enums (`WorkReportType`, `WorkReportStatus`); no existing table is changed. **Applied to production Neon on 2026-12-03.** On any database without it, `/api/work-reports/*` returns 503 "not set up yet" and the page shows that message. Apply it with `npx prisma migrate deploy`, using the direct (non-pooler) URL.

- **Page:** sidebar → **Work Reports** (`/work-reports`), for every logged-in user whose login is linked to an employee.
  - **My report:** pick Daily or Weekly (weekly snaps to Monday) and a date, then fill in what you worked on, plans, blockers and hours. Save a draft or Submit. The page shows who the report goes to (your manager on the Org Chart). If the reviewer asks for changes, their comment shows and you can edit and resubmit.
  - **Team:** shown to anyone with direct reports, and to HR/Admin. Lists your team for the day or week, with each person's status (not submitted, waiting, approved, changes requested). Scopes: direct reports, whole chain below you (roll-up), or the whole organization (org-wide roles only). Open a report to **Approve** or **Request changes** (a comment is required for changes).
- **Flow:** Team Member → Team Lead → Manager → Senior Manager → … The reviewer is the author's manager. Anyone higher in the chain, and HR/Admin, can also open and review it. Nobody can review their own report. A submitted or approved report is locked; only "changes requested" reopens it.
- **Notifications:** the manager is notified on submit, and the author on approve or changes requested.
- **Permissions:** the new catalog keys are `hr.workreport.*`. Org-wide view uses the same org-wide rule as the rest of HR, so the HR Manager sees everyone.
- **API:** `GET /api/work-reports/mine`, `GET /mine/current`, `PUT /mine`, `GET /team`, `GET /pending`, `GET /:id`, `POST /:id/submit`, `POST /:id/review`.

**Verified** on a local copy of the database: 24/24 flow checks pass, covering draft hiding, submit and notify, lock after submit, peer access refused, skip-level roll-up, request changes and resubmit, self-review refused, double review refused, future date refused, weekly snapping, HR org-wide view, and a team member refused org scope. Also checked in the browser as a Team Lead: the Team tab, the pending alert, the review modal and Approve. Both apps type-check.

---

## Designation ladder: CEO → CTO → HR Manager → Senior Manager → Manager → Team Lead → Team Member

**Migration** `20261202182506_designation_ladder` adds one new table, `designations`; no existing table is changed. **Applied to production Neon on 2026-12-03.** On any database without it, the feature switches itself off: the Designations tab says "not set up yet", employee forms keep the free-text box, and no ladder rules run. Apply it with `npx prisma migrate deploy`, using the direct (non-pooler) URL.

- **Ladder:** Org Structure → **Designations**. Each org gets the default ladder above the first time it's opened. Level 1 is the most senior, and titles can share a level (e.g. CTO and CFO at L2). Renaming a title also renames it on every employee who has it. A title still in use can't be deleted.
- **Rules** (`utils/designationLadder.ts`, enforced on People → Add person and on employee create/edit):
  1. The designation must be on the ladder.
  2. Everyone reports to someone strictly more senior, and nobody can be moved below one of their own reports.
  3. You can only give, or edit, titles **below your own**. The Admin sets CEO / CTO / HR Manager; HR then sets everyone from Senior Manager down. You can't change the title or manager of anyone at or above you, or of anyone whose login is more senior (so HR can't retitle the Admin).
- `Employee.designation` stays a text column, so payroll rules and payslips keep matching on it.
- **Note:** a manager-role user with no designation of their own (e.g. an IT Manager) can no longer assign designations until the Admin gives them one. The error message says so.
- **UI:** a designation dropdown ("L4 · Senior Manager") in Add person and the employee form, with rungs above your own greyed out.

**Verified** on a local copy of the database: 23/23 ladder checks pass, the earlier 19 HR-access checks still pass, and both apps type-check.

---

## HR Manager can now run HR (employees, holidays, leave, attendance, org structure, payroll)

**Problem.** The HR Manager role (and Finance / Executive / custom roles) has no value in the `UserRole` enum, so its holders are stored as `EMPLOYEE`. Every HR route was guarded by `requireRole(...MANAGERS)` (Super Admin / IT Manager / Sales Manager only), so an HR Manager could not add employees, holidays, departments, leave types or run payroll, even though their Role granted all `hr.*` permissions. Giving someone the HR Manager role from People also failed: `HR_MANAGER` was written raw into the enum column.

**Fix.**
- New `middleware/requireAccess.ts`: `requireRoleOr(MANAGERS, 'hr.x.y')` keeps the old roles and also admits anyone whose Role grants that permission **org-wide**. It fails at boot on an unknown key. Applied to all 91 manager-gated routes in attendance, employees, leave, org structure, payroll and People, and to `GET /permissions/roles`. `isOrgWide()` replaces the hard-coded `MANAGER_ROLES` checks inside the HR controllers. Leave-request e-mails also go to HR.
- Live location, location trail and face enrolments need `hr.attendance.update`, not read, so read-only Executives don't get them.
- HR Manager additionally gets `core.user.create/update` (give staff logins) and `core.role.read` (pick a role). These are added on the next boot by `seedPermissionCatalog`, without overwriting edited grants.
- New `utils/roleRank.ts` adds seniority rules. Only a Super Admin can give a role more senior than their own, or change or revoke the login of someone more senior. So HR cannot create Admins or Executives (CEO/CTO), and **IT/Sales Managers can no longer make someone Super Admin**, which they previously could. Non-enum roles are stored as `EMPLOYEE` + `roleId` (this fixes the crash).
- Frontend: `useOrgWide()` hook. The sidebar / route guard accept `perm` on nav items, so HR sees Org Structure and HR Settings. The Attendance, Leave, Payroll and People admin views open for HR. The sidebar badge shows the real role ("HR Manager").

**Verified** on a local copy of the database: 19/19 API checks pass. An HR Manager can add an employee, a holiday, a department, a leave type, see payroll runs and grant an HR Manager login. HR is refused (403) when granting Super Admin, promoting to Executive or revoking the Admin. A plain employee is still refused everywhere and still sees their own leave. Unit tests: 189/190 (the known Windows-path test).

---

## HRMS blueprint Phase 1 — stabilize: tenant isolation, token types, SSRF, payroll integrity

No migration needed. **Deploy note:** `POST /api/auth/demo-login` now returns 404 when `NODE_ENV=production` unless `ENABLE_DEMO_LOGIN=true` — set that only on a dedicated demo instance. Open sessions refresh once silently after deploy (old access tokens lack the new `typ` claim).

- **Token types** (`utils/tokens.ts`): access tokens carry `typ:'access'`, OAuth state tokens carry `entra_state` / `calendar_state` / `storage_state`; algorithm pinned to HS256. `authenticate()` and the SSE stream accept only access tokens with `id`, `role` and `orgId` present. Before, a portal session or an Entra state value (obtainable anonymously) passed as a staff login with `orgId` undefined, which Prisma treats as "no filter" — exposing users/notifications across tenants.
- **Cross-tenant read-back**: `PATCH` on accounts, assets, articles, categories, change requests and campaigns now re-reads with `{ id, orgId }` and 404s instead of returning another org's record.
- **Foreign keys in request bodies** (`assertRefsInOrg` in `utils/entityAccess.ts`): contact/account/deal/lead/assignee ids on deals, leads, activities and contacts must belong to the caller's org.
- **SSRF**: custom-module external sync and workflow webhooks resolve the host and refuse private/metadata addresses (`assertPublicHttpUrl`) and do not follow redirects; sync URLs are also checked when saved.
- **Holidays**: ownership is checked before the update (it was checked after writing).
- **Payroll**: a run that fails mid-build is deleted instead of left half-built; simultaneous run creation returns 409; each payslip recalculation (delete + rebuild + adjustments) is one transaction; finalize and discard are conditional on `status = DRAFT`, so two users can't both finalize.
- **Robustness / abuse**: hourly refresh-token purge no longer crashes the server on a DB error; quote share links have no hardcoded `'dev-secret'` fallback and compare tokens in constant time; per-IP limit on CSAT submit, portal access requests and public quote acceptance.

Pre-change copies of `server/src` and `schema.prisma` are in `.baseline/` (no git yet).

---

## Payslip templates — eight layouts, field visibility, per-department/branch assignment, server-side PDF and e-mail (phase 4 of the payroll/attendance rebuild)

**Action required:** `npm install` (adds `pdfkit` to the server) and `cd server && npx prisma migrate dev && npx prisma generate` (migration `20260923170000_payslip_templates`: `payslip_templates` becomes many-per-org with `name`, `layout`, `is_default`, `is_active`, `accent_color`, `header_title`, `header_note`, `signatory_name`, `signature_url`, `show_fields`, `applicability`; `payslips` gains `template_id` and `emailed_at`). Your existing letterhead becomes the "Default" template — nothing changes until you add more.

**Templates** (Payroll → Templates). Create as many as you need. Each has a **layout** — Standard, Modern (colour band), Minimal (mono, prints well in B&W), Detailed (every field, bank + statutory IDs, employer contributions), Compact (dense, boxed), Corporate (serif, fully boxed), Branch (office address in the header), Statement (one earnings/deductions table) — plus colours, logo, company name/address, document title, header and footer notes, and a signature block (label, signatory name, optional signature image). **Fields** tab: tick which employee details print (code, designation, department, location, joining date, cost centre, e-mail, masked bank account, PAN/UAN/ESI) and which sections show (days summary, employer contributions, annual CTC, net pay in words, signature, PAID stamp, calculation basis under each line); defaults follow the layout. **Applies to** tab: assign by department, location/branch and employment type — an employee gets the first template that matches all of its chosen groups, otherwise the default. A live preview on sample data updates as you type; "Open sample PDF" shows the real PDF. Duplicate, make default, deactivate; a template used by issued payslips is deactivated instead of deleted.

**Rendering** now happens on the server (`server/src/utils/payslipRender.ts`): one document model, one HTML renderer (in-app print view, previews, e-mail) and one **PDFKit** renderer (no headless browser, runs on Render's free tier) that share the same layout registry. When a run is **finalised, each payslip is pinned to the template that applied to that employee**, so editing a template later never restyles issued documents. Net pay in words uses Indian numbering (lakh/crore) for INR. Amounts follow the org currency.

**Download and send**: every payslip has *Download PDF* (employees too); the run review has *All payslips (PDF)* — one file, a page per employee — and *E-mail payslips*, which sends each employee their PDF (skips ones already sent; per-payslip re-send from the row). The mailer now supports attachments on Resend, platform SMTP and org SMTP. The print page (`/hr/payroll/payslips/:id/print`) renders the server HTML; managers can append `?templateId=` to preview a payslip in another template.

Endpoints under `/api/hr/payroll`: `templates` (GET/POST), `templates/preview` (POST, unsaved draft), `templates/:id` (PUT/DELETE), `templates/:id/preview[?payslipId&format=pdf]`, `templates/:id/duplicate`, `payslips/:id/html[?embed=1&templateId]`, `payslips/:id/pdf`, `payslips/:id/email`, `runs/:id/pdf`, `runs/:id/email`. Legacy `GET/PUT template` now read/edit the default template. e2e: `tests/e2e/payslip-templates.spec.ts`.

---

## Payroll runs now use the attendance register (phase 3 of the payroll/attendance rebuild)

**Action required:** `cd server && npx prisma migrate dev && npx prisma generate` (migration `20260923150000_payroll_attendance_mode` adds `payroll_runs.attendance_mode`).

Running payroll now reads each employee's period from the attendance policy engine instead of paying every calendar day: working days (period minus weekly offs and holidays), paid days, LOP days (absences, unpaid leave, half days, late-count conversions, manual corrections), paid leave and overtime hours all come from `payrollSummary()` in `attendanceRegister.ts`. The **Run payroll** dialog has a "Paid days come from" choice — *Attendance register* (default) or *Calendar — pay every day* for orgs not tracking attendance yet — and the mode is stored on the run. If a run is started before the period ends, days after today are assumed paid, counted, and flagged in the review so you recalculate before finalising.

The **review screen** shows LOP days per run, marks payslips with projected days, and the side panel shows an *Attendance basis* card for the selected employee: working / paid / LOP / OT hours, the day-status breakdown (Present, Late, WFH, Half day, Leave, Unpaid leave, Absent, Holiday, Week off), late arrivals and any conversion, future days assumed paid and manual corrections included. Every payslip stores this in `attendanceSummary` (JSON) alongside the day counts, and the print view lists half days and overtime hours. **Recalculate** re-reads attendance, so an HR correction in the register flows into the draft with one click.

`POST /hr/payroll/preview` accepts `attendance: false` to ignore the register (the salary editor's preview uses this so it stays a pure structure preview; "what-if LOP" still works) and returns `attendance` (policy group, byStatus, lateCount, lateConversion, futureDaysAssumedPaid, manualCorrections). `POST /hr/payroll/runs` accepts `attendanceMode`. e2e: `tests/e2e/payroll-attendance.spec.ts`.

---

## Attendance policy engine, admin attendance register and leave control (phase 2 of the payroll/attendance rebuild)

**Action required:** `cd server && npx prisma migrate dev && npx prisma generate`. Migration `20260923120000_attendance_policy_engine` adds `attendance_policy_groups`, `holidays`, `attendance_days`, `attendance_audits`, `leave_balance_adjustments`, and extends `leave_types` / `leave_requests` (half days, carry-forward, cancellation fields). Existing check-in/out records are untouched; day statuses are computed from them on demand.

**Attendance policies** (HR Settings → Attendance policies). One or more policy groups per org, each with: shift start/end and timezone; grace minutes; **late bands** (e.g. up to 60 min late → Late, up to 180 → Half day, beyond → Absent); minimum worked minutes for a full day / half day; early-departure grace and whether leaving early costs a half day; overtime start (minutes after shift end) and minimum OT block; **late conversion** (N lates allowed per month, every further M lates = a half day / a LOP day / nothing); weekly offs; and what to assume when someone forgets to check out. Groups apply by department, location, employment type or named users; the most specific group wins and the default group covers everyone else. A "Standard (9:00 – 18:00)" default is seeded the first time the org touches attendance.

**Holidays** (HR Settings → Holidays): per year, optionally scoped to office locations, optional holidays flagged. Holidays and weekly offs are never counted as absent or LOP.

**Attendance register** (Attendance → Register, managers). A month grid of employee × day with computed statuses — Present, Late, Half day, Absent, Leave, Unpaid leave, WFH, Holiday, Week off, LOP — plus per-row paid days / working days, LOP days (including late conversion), late count and OT hours. Clicking a day opens a correction modal: set the status, edit check-in/check-out times, add a note the employee sees, and a **mandatory reason** that goes to the audit trail. Manual corrections are marked with a dot, always win over the computed value, and can be reset to computed. A day can also be **converted to leave** (full or half) straight from the grid, which creates an approved request and updates the balance. "Change history" shows every correction, leave change and reset for that employee with before/after and who did it. Employees see their own monthly register and their applicable policy on the Attendance page.

**Leave admin** (Leave → Employees, managers): pick an employee, see balances for any year (quota + carry-forward + adjustments − used; unlimited types show usage only), **apply on their behalf** (auto-approved by default, or routed to approval), **adjust balances** with a reason (e.g. comp-off), **modify** a pending or approved request (type, dates, half day) with a change reason, and **cancel approved leave** — the balance is restored and attendance for those days is recomputed. Everyone can now apply **half-day leave** (first/second half) where the leave type allows it. Leave types gained carry-forward (max days, expiry months), half-day and unlimited flags.

Endpoints: `/api/hr/attendance/policy-groups` (GET/POST/PUT/DELETE), `my-policy`, `holidays` (GET/POST/PUT/DELETE, `POST holidays/bulk`), `GET register?month=YYYY-MM[&userId][&includeEmployees=1]`, `GET summary`, `POST days`, `DELETE days/:userId/:date`, `GET audit`; `/api/hr/leave/balance?userId&year`, `POST balances/adjust`, `POST requests/on-behalf`, `PATCH requests/:id`, `POST requests/:id/admin-cancel`, `POST convert`. Engine: `server/src/utils/attendanceEngine.ts` (pure, unit-testable), `attendanceRegister.ts` (DB glue; `periodSummary()` is what phase 3 payroll will consume). e2e: `tests/e2e/attendance-policy.spec.ts`.

---

## Configurable payroll — salary components, payroll cycles, draft runs (phase 1 of the payroll/attendance rebuild)

**Action required:** `cd server && npx prisma migrate dev && npx prisma generate`. The migration (`20260923090000_configurable_payroll`) copies every active legacy salary structure into the new `employee_salaries` table and adds component lines to existing payslips, so nothing already generated changes.

**Salary components** (Payroll → Salary Components). The fixed basic/HRA/allowances/PF/PT/other columns are replaced by a per-org catalogue: each component has a code (usable in formulas), category (earning, deduction, reimbursement, employer contribution), a calculation — fixed amount, percentage of another component / gross / CTC, or a formula (`min(BASIC * 0.12, 1800)`, `if(GROSS_EARNINGS > 21000, 0, …)`; safe evaluator, no `eval`) — flags for proration, taxability and payslip visibility, a display order, and applicability by department, location, employment type or designation. **Statutory presets for India** ship with editable rules: PF employee/employer (rate, wage ceiling, on-full-basic), ESI employee/employer (rate, threshold), Professional Tax (monthly slabs, per-state slabs via `stateSlabs`), TDS (per-employee amount). A default catalogue is seeded per org on first use. `LOP` is a component too: active → earnings shown in full with a Loss of Pay deduction; disabled → earnings prorated by paid days (never both).

**Payroll cycles** (Payroll → Cycles): monthly (calendar month), weekly / bi-weekly (start weekday, anchor), custom (N days from an anchor). Each employee's salary is assigned to a cycle, so weekly contractors and monthly staff run separately.

**Employee salaries** (Payroll → Employee Salaries): per-employee values per component (amount, percent, formula, or off), annual CTC, cycle, effective date; a **live preview** of the resulting payslip with a "what if LOP days" box. Saving creates a revision; past payslips keep the old one.

**Payroll runs are now draft → review → finalise**: Run Payroll calculates a DRAFT for a cycle's period; the review screen shows every payslip's lines with the basis of each figure ("12% of BASIC (ceiling 15000)"), lets a manager adjust any line (totals re-derive, adjustments survive Recalculate), discard the draft, or finalise to issue payslips. Employees never see drafts. Payslips store `PayslipLine` rows plus period, paid/working/LOP days (phase 2/3 will feed these from attendance; today every calendar day counts as paid) and the legacy totals for older views. The print view lists earnings and deductions from the lines.

New endpoints under `/api/hr/payroll`: `components` (GET/POST/PATCH/DELETE, `PATCH components/reorder`), `cycles` (GET/POST/PUT), `employee-salaries` (GET/GET :userId/POST/DELETE), `POST preview`, `POST runs/:id/recalculate`, `PATCH runs/:id/payslips/:payslipId`, `POST runs/:id/finalize`, `DELETE runs/:id`. Engine: `server/src/utils/payrollEngine.ts`, `payrollFormula.ts`. e2e: `tests/e2e/payroll-config.spec.ts`.

Coming next: attendance policy engine (timings, grace, late bands, half-day/LOP rules, holidays, shifts, admin corrections with audit) feeding payroll; then payslip templates (8 layouts, field visibility, per-department assignment, server-side PDF).

---

## Attendance — configurable verification rules (location / network / face, AND / OR) + face verification

**Action required:** `cd server && npx prisma migrate dev && npx prisma generate` (adds `attendance_policies`, `face_enrollments`, `attendance_location_pings` and new columns on `attendance_records`), and `npm install` (adds `@vladmandic/face-api`, `leaflet`, `react-leaflet`). Model weights (~6.5 MB) ship in `client/public/models/face`.

**Rules.** Each org now decides, separately for check-in and check-out, which of the three signals are required — **location** (GPS geofence), **office network** (IP allowlist; skipped when no office has one) and **face** — whether they combine as **All (AND)** or **Any (OR)**, and whether a failure **blocks** the action or is only recorded (`AttendancePolicy.checkInRule` / `checkOutRule`, evaluated by `utils/attendanceRules.ts`). Defaults reproduce the previous behaviour: check-in = location AND network, blocked on failure; check-out = same signals, record-only. The overall outcome is stored as `checkInPassed` / `checkOutPassed` and drives the "Verified" badge. **HR Settings → Check-in / check-out verification** has the editor; the Attendance page shows the active rule under the buttons and only asks for location when the rule uses it.

**Auto check-out on leaving the office.** HR Settings → *Check out automatically when someone leaves the office* (default off). While the app is open, `useAttendanceHeartbeat` (mounted in the app shell, so it works from any page) posts the user's location to `POST /hr/attendance/heartbeat` every minute during an open session. The server tracks `lastSeenAt/Lat/Lng/Inside` and `outsideSince` on the record; once the person has been outside every office radius for *Outside for (minutes)* (default 5), the session is closed at the moment they were first seen outside, with `checkOutSource = AUTO_GEOFENCE`. GPS fixes with accuracy worse than 250 m are ignored so a blip can't trigger it, and the user gets a warning toast with the countdown the first time a ping lands outside. A server sweep every minute (`utils/attendanceAutoCheckout.ts`) finishes the check-out even if the tab was closed right after they walked out. Optional *Close silent sessions after N minutes* (`heartbeatTimeoutMinutes`, default 0 = off) closes sessions whose pings stopped (app closed / phone off) at the last ping, as `AUTO_TIMEOUT`. Browsers can't report location with the app closed, so this relies on the app (or installed PWA) staying open; manual Check Out still works as before and records `checkOutSource = SELF`. Session chips show ⤴ / ⏱ for automatic check-outs.

**Live location for managers.** HR Settings → *Let managers see live locations while people are checked in* (default off) adds a **Live map** tab to Attendance for managers: an OpenStreetMap view with every office geofence drawn, a marker per checked-in employee (green = inside an office radius, amber = away, grey = no fix in the last 3 minutes), a side list with distance-to-nearest-office and check-in time, a **Locate now** button that asks that person's open app for a fresh fix over SSE (`attendance:locate`), and, on selecting someone, their trail for any day (pings joined as a line, with a date picker). Each heartbeat is stored as an `AttendanceLocationPing` only while a session is open and sharing is on; rows older than *Keep location history for N days* (default 30) are purged hourly. Employees see "your location is shared with managers while you're checked in" on their Attendance page. New endpoints: `GET /hr/attendance/live`, `GET /hr/attendance/trail/:userId?date=`, `POST /hr/attendance/locate/:userId` (managers; 403 while sharing is off). Client adds `leaflet` + `react-leaflet` (lazy-loaded, ~48 KB gz, only on the map tab).

**Closed-app behaviour (PWA).** No browser lets a web app read GPS while it is closed — not Chrome on Android, not Safari on iOS — and service workers have no Geolocation API, so a PWA cannot silently track a closed app; that needs a native shell (see below). What the PWA now does instead: (1) the heartbeat hook also runs `watchPosition`, so a backgrounded-but-open app keeps forwarding fixes where the platform allows it; (2) coming back to the foreground sends a fix immediately; (3) **push nudges** — the minute-sweep sends a push notification ("location update needed", collapsed by tag) to anyone checked in whose last fix is older than *Push a reminder when location is stale for N minutes* (default 10), repeating at most every *N minutes* (default 30), but only when they have no live app connection; (4) **Locate now** falls back to a push when the person's app isn't connected, and the service worker relays `attendance:locate` pushes to any open tab so it answers without a tap, showing a notification only if nothing is in the foreground. So a closed app produces a tap-to-update notification rather than an error, the live map marks the person grey ("no recent fix") in the meantime, and auto check-out falls back to the silent-session timeout if enabled. Needs `VAPID_*` configured and the person to have allowed notifications (Settings → Notifications). For true always-on background location, wrap the same client in Capacitor with a background-geolocation plugin posting to the same `/hr/attendance/heartbeat` endpoint — no server changes required.

**Face verification.** The same panel sets the match strictness (default 0.5; 0.6 is the model's conventional limit), whether the selfie is kept as evidence, and lists/resets enrolments. Face can be used on check-out as well as check-in. Employees enrol themselves from the Attendance page (3 webcam samples, auto-captured when a single face is held steady) — they're prompted the first time they check in — and can re-enrol or remove their Face ID there.

How it works: the browser runs the face-recognition model (`client/src/shared/face.ts`, loaded lazily so nothing else pays for it) and sends a 128-number face signature; the server (`utils/faceVerification.ts`) stores only signatures at enrolment and compares by euclidean distance at check-in, rejecting an enforced action with 403 on a mismatch, 428 `FACE_NOT_ENROLLED` / `FACE_REQUIRED` when a face is needed but missing (the client then enrols or captures and retries), and 400 for implausible data. Under an OR rule, location or network passing carries the action even without a face. Photos are never used for matching; a small JPEG is kept on the attendance record only when the policy says so. Location/network checks still run first, so an off-site attempt never touches biometric data. Verified check-ins show a "Face" badge in history. This protects against buddy punching from a colleague's phone, not against a deliberately modified client — for that, a server-side provider (e.g. AWS Rekognition) could be added behind the same endpoints.

New endpoints under `/api/hr/attendance`: `POST /heartbeat`, `GET/PATCH /policy`, `POST /face/enrol`, `DELETE /face/me`, `GET /face`, `DELETE /face/:userId`. `POST /check-in` and `POST /check-out` accept `faceDescriptor` and `selfie`. e2e: `tests/e2e/attendance-face.spec.ts`.

---

## Custom licensing, per-seat checkout, and payment-state enforcement

**Action required:** run the migration and regenerate the client — `cd server && npx prisma migrate dev && npx prisma generate`. In the Stripe dashboard, add `invoice.paid`, `invoice.payment_failed` and `customer.subscription.created` to the webhook endpoint's events. `STRIPE_PRO_PRICE_ID` / `STRIPE_ENTERPRISE_PRICE_ID` are now optional (yearly and custom licences are priced dynamically with `price_data`); if set they must be flat monthly Prices.

**Single source of truth for the plan.** `Organization.plan` is gone — every reader now goes through `Subscription` (the platform-admin console mirrored the two, and older code paths could drift). `Subscription` gains `interval`, `features[]`, `amountCents`, `graceUntil` and `lastPaymentFailedAt`.

**Payment state is honoured.** `utils/licensing.ts` now exposes `getEffectiveLicense(orgId)` and every gate (seats, `requireFeature`, hosted-storage quota) reads through it. `active`/`trialing` → full entitlements; `past_due` → full entitlements until `graceUntil` (set by `invoice.payment_failed`, default 7 days via `LICENSE_GRACE_PERIOD_DAYS`), then Free-plan entitlements; `canceled`/`unpaid` → Free immediately; an `active` row whose `currentPeriodEnd` is stale past the grace window → Free. Consistent with the grandfathering rules in the licensing spec, nothing existing is removed — the org simply can't add beyond Free limits until it pays. `GET /api/billing/entitlements` (any signed-in user) exposes this; the app shell shows a grace/lapsed strip and the Billing page shows the detail.

**Custom licence (self-serve).** New **Billing → Build your licence** page (`/billing/custom`): pick billable seats, monthly/yearly, and any of the gated modules (advanced AI, workflow automation, customer portal, advanced analytics, custom branding, hosted storage). Price = per-seat base (`LICENSE_BASE_SEAT_PRICE_CENTS`, default $8) + per-seat add-on per module, 10% off at 51+ seats / 20% at 201+, yearly = 10 months (`LICENSE_YEARLY_MONTHS_CHARGED`). Module prices live in `server/src/utils/pricing.ts`. Checkout creates a per-seat Stripe subscription (`quantity = seats`), and the webhook writes `plan = CUSTOM`, `seats`, `features`, `interval` onto the row; seat changes made in the Stripe portal sync back via `customer.subscription.updated`. A CUSTOM licence with `hosted_storage` gets `LICENSE_CUSTOM_STORAGE_GB` (default 10 GB). The platform-admin licence editor can also set plan `CUSTOM` and `features` directly for negotiated deals.

**Who sets the prices: the platform operator.** New **Platform Admin → Pricing** panel (`GET/PUT/DELETE /api/platform/pricing`, PLATFORM_ADMIN only) edits the Pro/Enterprise monthly price, the custom-licence base seat price, every module's per-seat add-on (and whether it's for sale), hosted-storage GB, yearly months charged, volume tiers, seat bounds and the grace period. Stored as JSON on `PlatformSettings.pricing`, layered over the code/env defaults in `utils/pricing.ts`, and live for every org within 30 seconds. A customer org's SUPER_ADMIN only buys at these prices.

**Yearly billing for Pro / Enterprise.** The Billing page has a monthly/yearly toggle; `POST /api/billing/checkout` accepts `interval`.

New endpoints: `GET /api/billing/pricing`, `GET /api/billing/entitlements`, `POST /api/billing/quote`, `POST /api/billing/custom-checkout`. New e2e spec: `tests/e2e/custom-license.spec.ts`.

---

## AI Command — whitelisted action execution

The AI command bar (`Ctrl/Cmd+K` or the "AI" button in the topbar) could previously only parse a request into a prefilled create/update form for five entity types — the user still had to open and submit that form themselves. It can now, for a fixed whitelist of actions, actually perform the action after the user confirms.

**How it works:** the model never runs arbitrary code or queries — it can only select one action by name from an explicit server-side registry, and every handler re-validates the caller's role and org scope itself before doing anything, regardless of what the model proposed. Nothing executes without an explicit "Confirm & Run" click.

**Actions available today** (`server/src/utils/ai-actions.ts`):
- Move a deal to a different pipeline stage
- Change a ticket's status
- Schedule a WhatsApp reminder on a ticket or deal
- Send a WhatsApp message immediately
- Add a note/comment to a ticket, deal, or contact
- Score a lead
- Toggle a workflow rule on/off

**New endpoints:** `POST /api/ai/actions/plan` (parses the command, proposes an action — no mutation) and `POST /api/ai/actions/execute` (re-checks role/org/schema, runs it, writes to the audit log tagged `viaAI: true` with the original command text).

**Existing behavior is untouched:** if the command matches one of the original 5 create/update intents (ticket/contact/lead/deal/article), the command bar behaves exactly as before. The new action registry is only tried as a fallback when that legacy parser doesn't recognize the request.

**Files:** `server/src/utils/ai-actions.ts` (new), `server/src/utils/ai.ts` (`planAiAction`), `server/src/modules/ai/ai.controller.ts` / `ai.routes.ts`, `client/src/api/ai.ts`, `client/src/shared/components/AiCommandBar.tsx`, `tests/e2e/ai-actions.spec.ts` (new).

## Fix — Workflow rule editor: action row layout

The action-type dropdown in the workflow rule editor (Workflows → New/Edit Rule → Actions) was rendering almost full-width and squeezing the action's own parameter fields (recipient dropdown, message box) down to an unusable sliver. Root cause: the shared `.ui-input` CSS class sets `width: 100%`, which — combined with `flex-shrink-0` inside the row's flex layout — let the type select claim nearly the whole row. Fixed by giving the action-type select and the two condition selects (field/operator) explicit fixed widths, so the parameter editor's `flex-1` sibling gets its fair share of space. (`client/src/modules/workflows/WorkflowsPage.tsx`)

## Schedules & WhatsApp notifications (Deals + Tickets)

Deals and tickets can now have WhatsApp reminders scheduled against them — one-time or recurring (daily/weekly) — and workflow automation rules can send a WhatsApp message as an action, in addition to the existing set of actions (assign, set priority/status, email, webhook, note).

**Recipient is configurable per reminder/rule:** the deal's linked contact, the assigned rep/agent, a custom phone number, or the org's default WhatsApp number — matching how the feature was scoped (both the recipient and whether it's schedule-driven or event-driven are configurable, not fixed).

**New data:**
- `Schedule` model — one-time or recurring reminders tied to a ticket or deal
- `User.phone` — needed to resolve the "assigned rep/agent" recipient option
- `WhatsAppConfig.notifyNumber` — the org's default outbound number

**New backend:** `server/src/utils/whatsapp.ts` (Twilio send), `server/src/utils/notification-recipient.ts` (shared recipient resolution used by both the poller and the workflow action), `server/src/modules/schedules/*` (CRUD API), `server/src/utils/scheduler.ts` (60-second poller that sends due reminders and re-schedules recurring ones), a new `SEND_WHATSAPP` case in the workflow engine.

**New frontend:** a "WhatsApp Reminders" panel on both the ticket and deal detail views (schedule, view status, cancel), a notification-number field in Inbox → WhatsApp settings, a `SEND_WHATSAPP` action option in the Workflows rule editor, and a Phone field on the Create/Edit User form.

**Tests:** `tests/e2e/schedules.spec.ts` (new) — schedule/cancel a reminder on a ticket and a deal (including the custom-number recipient path), create/verify/delete a workflow rule using `SEND_WHATSAPP`. `tests/global-setup.ts` extended to clean up `Schedule` rows and the new workflow-rule fixture between runs.

---

## Test suite stabilization (33 → 0 failing e2e tests)

A prior pass took the Playwright suite from 33 failures down to 0, mostly root-caused to test data never being cleaned up between runs rather than actual app bugs:

- **`tests/global-setup.ts`** — added a health-check poll before cleanup (dev servers weren't always up yet when the first test fired), and broadened cleanup to cover custom fields and all four template types (Record/Reply/Email/Quote), which previously had *no* cleanup at all despite unique-constraint fields — a single leftover row from any earlier failed run could break every subsequent run's create step on that name.
- **`playwright.config.ts`** — enabled 1 local retry (2 in CI) to absorb dev-stack cold-start flake without masking real bugs.
- **RBAC fix** — AI Builder and AI Studio sidebar links were visible to roles that shouldn't have access; restricted to `SUPER_ADMIN` / `IT_MANAGER` / `CRM_MANAGER`.
- **Branding save fix** — an empty `supportEmail`/`logoUrl`/`faviconUrl` string was failing `z.string().email()` validation even though the field was meant to be optional (zod's `.optional()` only skips `undefined`, not `''`); fixed with an empty-string-to-undefined preprocessor, since applied to every new form schema written since (schedules, WhatsApp notify number, user phone).
- **Retry-safety fixes** — a couple of specs used hardcoded fixture names/emails that collided with themselves on Playwright's automatic retry; switched to per-invocation unique values.
- Various heading-assertion timeout bumps and locator-scoping fixes for strict-mode violations caused by accumulated test data.

## `recordTemplate` migration

Added the `RecordTemplate` model and ran the initial Prisma migration (`add_record_template`) to fix a runtime error where `recordTemplate` wasn't recognized on the generated Prisma client.
