# CRMITdesk Evolved — API Inventory

Generated from the Express route files mounted in `server/src/index.ts` (static parse, 28 Nov 2026). Base URL: `/api`.

**569 endpoints** across 72 route modules — 🔒 528 need a staff JWT (or `X-API-Key`), 👤 6 need a customer-portal session, 🌐 35 are public (login, webhooks, share links, secret-gated cron hooks).

Plus two endpoints defined inline in `index.ts`: `GET /health` and `GET /api/docs` (both public).

**Roles** column = `requireRole(...)` guard. Role groups (from `middleware/authenticate.ts`): ADMIN = SUPER_ADMIN; MANAGERS = SUPER_ADMIN, IT_MANAGER, CRM_MANAGER; IT_STAFF = IT managers + IT_AGENT; CRM_STAFF = CRM managers + SALES_REP; ALL_STAFF = everyone except EMPLOYEE; ALL_USERS = everyone. Blank = any signed-in user (many controllers then apply finer permission checks from `utils/permissions.ts`).

## Summary

| Area | Endpoints |
|---|---|
| Auth & Security | 42 |
| Users, Org & Platform | 44 |
| HR — People & Organization | 36 |
| HR — Attendance | 38 |
| HR — Leave | 15 |
| HR — Payroll | 41 |
| Work — Tasks & Approvals | 22 |
| CRM | 66 |
| IT Desk | 43 |
| Customer Portal | 13 |
| Communication | 43 |
| AI & Knowledge | 70 |
| Automation & Customization | 60 |
| Shared Record Services | 36 |

## Auth & Security

### `/api/auth` — 20  
<sub>modules/core/auth/auth.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| POST | `/register` | 🌐 Public |  |
| POST | `/login` | 🌐 Public |  |
| POST | `/demo-login` | 🌐 Public |  |
| POST | `/refresh` | 🌐 Public |  |
| POST | `/logout` | 🌐 Public |  |
| GET | `/invite-info` | 🌐 Public |  |
| POST | `/accept-invite` | 🌐 Public |  |
| GET | `/org-signup-info` | 🌐 Public |  |
| POST | `/approve-org-signup` | 🌐 Public |  |
| POST | `/forgot-password` | 🌐 Public |  |
| POST | `/reset-password` | 🌐 Public |  |
| POST | `/google` | 🌐 Public |  |
| GET | `/google/status` | 🔒 JWT |  |
| POST | `/google/link` | 🔒 JWT |  |
| DELETE | `/google/link` | 🔒 JWT |  |
| GET | `/entra/:slug/login` | 🌐 Public |  |
| GET | `/entra/callback` | 🌐 Public |  |
| GET | `/me` | 🔒 JWT |  |
| PUT | `/me` | 🔒 JWT |  |
| PUT | `/me/password` | 🔒 JWT |  |

### `/api/2fa` — 4  
<sub>modules/totp/totp.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/status` | 🔒 JWT |  |
| POST | `/setup` | 🔒 JWT |  |
| POST | `/enable` | 🔒 JWT |  |
| POST | `/disable` | 🔒 JWT |  |

### `/api/api-keys` — 3  
<sub>modules/apikeys/apikeys.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | ADMIN |
| POST | `/` | 🔒 JWT | ADMIN |
| DELETE | `/:id` | 🔒 JWT | ADMIN |

### `/api/permissions` — 10  
<sub>modules/permissions/permissions.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/me` | 🔒 JWT | ALL_USERS |
| GET | `/catalog` | 🔒 JWT | MANAGERS |
| GET | `/roles` | 🔒 JWT | MANAGERS |
| POST | `/roles` | 🔒 JWT | ADMIN |
| PATCH | `/roles/:id` | 🔒 JWT | ADMIN |
| DELETE | `/roles/:id` | 🔒 JWT | ADMIN |
| POST | `/roles/:id/fields` | 🔒 JWT | ADMIN |
| DELETE | `/roles/:id/fields/:fieldPermissionId` | 🔒 JWT | ADMIN |
| POST | `/assign` | 🔒 JWT | ADMIN |
| POST | `/reseed` | 🔒 JWT | ADMIN |

### `/api/audit-logs` — 1  
<sub>modules/core/auditlog/auditlog.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | MANAGERS |

### `/api/gdpr` — 4  
<sub>modules/gdpr/gdpr.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/export/me` | 🔒 JWT |  |
| POST | `/delete-request/me` | 🔒 JWT |  |
| GET | `/export/org` | 🔒 JWT | 'SUPER_ADMIN' |
| POST | `/anonymize/:userId` | 🔒 JWT | 'SUPER_ADMIN' |

## Users, Org & Platform

### `/api/users` — 1  
<sub>modules/core/users/users.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT |  |

### `/api/admin/users` — 8  
<sub>modules/core/users/usersAdmin.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | 'SUPER_ADMIN', 'IT_MANAGER', 'CRM_MANAGER' |
| POST | `/` | 🔒 JWT | 'SUPER_ADMIN', 'IT_MANAGER', 'CRM_MANAGER' |
| POST | `/invite` | 🔒 JWT | 'SUPER_ADMIN', 'IT_MANAGER', 'CRM_MANAGER' |
| PATCH | `/:id` | 🔒 JWT | 'SUPER_ADMIN', 'IT_MANAGER', 'CRM_MANAGER' |
| DELETE | `/:id` | 🔒 JWT | 'SUPER_ADMIN', 'IT_MANAGER', 'CRM_MANAGER' |
| POST | `/:id/reset-password` | 🔒 JWT | 'SUPER_ADMIN', 'IT_MANAGER', 'CRM_MANAGER' |
| POST | `/reconcile-employees` | 🔒 JWT | 'SUPER_ADMIN', 'IT_MANAGER', 'CRM_MANAGER' |
| POST | `/:id/link-employee` | 🔒 JWT | 'SUPER_ADMIN', 'IT_MANAGER', 'CRM_MANAGER' |

### `/api/org` — 3  
<sub>modules/core/org/org.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT |  |
| PATCH | `/` | 🔒 JWT | 'SUPER_ADMIN' |
| GET | `/invites` | 🔒 JWT | 'SUPER_ADMIN', 'IT_MANAGER', 'CRM_MANAGER' |

### `/api/platform` — 12  
<sub>modules/platform-admin/platformAdmin.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| POST | `/bootstrap` | 🌐 Public |  |
| GET | `/orgs` | 🔒 JWT | 'PLATFORM_ADMIN' |
| GET | `/orgs/:id` | 🔒 JWT | 'PLATFORM_ADMIN' |
| PATCH | `/orgs/:id` | 🔒 JWT | 'PLATFORM_ADMIN' |
| PATCH | `/orgs/:id/subscription` | 🔒 JWT | 'PLATFORM_ADMIN' |
| PATCH | `/orgs/:id/branding` | 🔒 JWT | 'PLATFORM_ADMIN' |
| GET | `/settings` | 🔒 JWT | 'PLATFORM_ADMIN' |
| PATCH | `/settings` | 🔒 JWT | 'PLATFORM_ADMIN' |
| POST | `/settings/storage/test` | 🔒 JWT | 'PLATFORM_ADMIN' |
| GET | `/pricing` | 🔒 JWT | 'PLATFORM_ADMIN' |
| PUT | `/pricing` | 🔒 JWT | 'PLATFORM_ADMIN' |
| DELETE | `/pricing` | 🔒 JWT | 'PLATFORM_ADMIN' |

### `/api/branding` — 4  
<sub>modules/branding/branding.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/public/:orgId` | 🌐 Public |  |
| GET | `/` | 🔒 JWT | ALL_USERS |
| POST | `/` | 🔒 JWT | ADMIN · feature: custom_branding |
| PUT | `/` | 🔒 JWT | ADMIN · feature: custom_branding |

### `/api/workspace` — 2  
<sub>modules/workspace/workspace.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/config` | 🔒 JWT | ALL_USERS |
| PUT | `/config` | 🔒 JWT | MANAGERS |

### `/api/billing` — 8  
<sub>modules/billing/billing.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| POST | `/webhook` | 🌐 Public |  |
| GET | `/pricing` | 🔒 JWT | ALL_USERS |
| GET | `/entitlements` | 🔒 JWT | ALL_USERS |
| GET | `/subscription` | 🔒 JWT | ADMIN |
| POST | `/quote` | 🔒 JWT | ADMIN |
| POST | `/checkout` | 🔒 JWT | ADMIN |
| POST | `/custom-checkout` | 🔒 JWT | ADMIN |
| POST | `/portal` | 🔒 JWT | ADMIN |

### `/api/demo` — 4  
<sub>modules/demo/demo.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| POST | `/reset` | 🌐 Public |  |
| GET | `/verticals` | 🌐 Public |  |
| GET | `/status` | 🌐 Public |  |
| POST | `/seed-missing` | 🌐 Public |  |

### `/api/jobs` — 2  
<sub>modules/jobs/jobs.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | MANAGERS |
| POST | `/:id/retry` | 🔒 JWT | MANAGERS |

## HR — People & Organization

### `/api/people` — 7  
<sub>modules/people/people.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | ALL_USERS |
| GET | `/stats` | 🔒 JWT | ALL_USERS |
| POST | `/` | 🔒 JWT | MANAGERS |
| POST | `/:id/grant-login` | 🔒 JWT | MANAGERS |
| POST | `/:id/revoke-login` | 🔒 JWT | MANAGERS |
| POST | `/:id/role` | 🔒 JWT | MANAGERS |
| POST | `/repair-unlinked` | 🔒 JWT | MANAGERS |

### `/api/hr/employees` — 14  
<sub>modules/hr/employees/employees.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/me` | 🔒 JWT | ALL_USERS |
| GET | `/org-chart` | 🔒 JWT | ALL_USERS |
| GET | `/stats` | 🔒 JWT | ALL_USERS |
| GET | `/expiring` | 🔒 JWT | ALL_USERS |
| GET | `/` | 🔒 JWT | ALL_USERS |
| GET | `/:id` | 🔒 JWT | ALL_USERS |
| GET | `/:id/reports` | 🔒 JWT | ALL_USERS |
| POST | `/` | 🔒 JWT | MANAGERS |
| PATCH | `/:id` | 🔒 JWT | ALL_USERS |
| POST | `/:id/exit` | 🔒 JWT | MANAGERS |
| DELETE | `/:id` | 🔒 JWT | MANAGERS |
| POST | `/:id/contacts` | 🔒 JWT | ALL_USERS |
| POST | `/:id/skills` | 🔒 JWT | ALL_USERS |
| POST | `/:id/certifications` | 🔒 JWT | ALL_USERS |

### `/api/hr/org` — 15  
<sub>modules/hr/org/orgStructure.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/departments` | 🔒 JWT | ALL_USERS |
| GET | `/departments/tree` | 🔒 JWT | ALL_USERS |
| POST | `/departments` | 🔒 JWT | MANAGERS |
| PATCH | `/departments/:id` | 🔒 JWT | MANAGERS |
| DELETE | `/departments/:id` | 🔒 JWT | MANAGERS |
| GET | `/teams` | 🔒 JWT | ALL_USERS |
| POST | `/teams` | 🔒 JWT | MANAGERS |
| PATCH | `/teams/:id` | 🔒 JWT | MANAGERS |
| DELETE | `/teams/:id` | 🔒 JWT | MANAGERS |
| POST | `/teams/:id/members` | 🔒 JWT | MANAGERS |
| DELETE | `/teams/:id/members/:employeeId` | 🔒 JWT | MANAGERS |
| GET | `/locations` | 🔒 JWT | ALL_USERS |
| POST | `/locations` | 🔒 JWT | MANAGERS |
| PATCH | `/locations/:id` | 🔒 JWT | MANAGERS |
| DELETE | `/locations/:id` | 🔒 JWT | MANAGERS |

## HR — Attendance

### `/api/hr/attendance` — 38  
<sub>modules/hr/attendance/attendance.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| POST | `/check-in` | 🔒 JWT | ALL_USERS |
| POST | `/check-out` | 🔒 JWT | ALL_USERS |
| GET | `/me` | 🔒 JWT | ALL_USERS |
| POST | `/heartbeat` | 🔒 JWT | ALL_USERS |
| GET | `/policy` | 🔒 JWT | ALL_USERS |
| PATCH | `/policy` | 🔒 JWT | MANAGERS |
| POST | `/face/enrol` | 🔒 JWT | ALL_USERS |
| DELETE | `/face/me` | 🔒 JWT | ALL_USERS |
| GET | `/face` | 🔒 JWT | MANAGERS |
| DELETE | `/face/:userId` | 🔒 JWT | MANAGERS |
| GET | `/policy-groups` | 🔒 JWT | MANAGERS |
| POST | `/policy-groups` | 🔒 JWT | MANAGERS |
| PUT | `/policy-groups/:id` | 🔒 JWT | MANAGERS |
| DELETE | `/policy-groups/:id` | 🔒 JWT | MANAGERS |
| GET | `/my-policy` | 🔒 JWT | ALL_USERS |
| GET | `/holidays` | 🔒 JWT | ALL_USERS |
| POST | `/holidays` | 🔒 JWT | MANAGERS |
| POST | `/holidays/bulk` | 🔒 JWT | MANAGERS |
| PUT | `/holidays/:id` | 🔒 JWT | MANAGERS |
| DELETE | `/holidays/:id` | 🔒 JWT | MANAGERS |
| GET | `/register` | 🔒 JWT | ALL_USERS |
| GET | `/summary` | 🔒 JWT | ALL_USERS |
| POST | `/days` | 🔒 JWT | MANAGERS |
| DELETE | `/days/:userId/:date` | 🔒 JWT | MANAGERS |
| GET | `/audit` | 🔒 JWT | ALL_USERS |
| GET | `/today` | 🔒 JWT | MANAGERS |
| GET | `/live` | 🔒 JWT | MANAGERS |
| GET | `/trail/:userId` | 🔒 JWT | MANAGERS |
| POST | `/locate/:userId` | 🔒 JWT | MANAGERS |
| GET | `/` | 🔒 JWT | MANAGERS |
| POST | `/manual` | 🔒 JWT | MANAGERS |
| GET | `/my-ip` | 🔒 JWT | MANAGERS |
| GET | `/my-host` | 🔒 JWT | MANAGERS |
| GET | `/check-host` | 🔒 JWT | MANAGERS |
| GET | `/office-locations` | 🔒 JWT | MANAGERS |
| POST | `/office-locations` | 🔒 JWT | MANAGERS |
| PATCH | `/office-locations/:id` | 🔒 JWT | MANAGERS |
| DELETE | `/office-locations/:id` | 🔒 JWT | MANAGERS |

## HR — Leave

### `/api/hr/leave` — 15  
<sub>modules/hr/leave/leave.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/types` | 🔒 JWT | ALL_USERS |
| POST | `/types` | 🔒 JWT | MANAGERS |
| PATCH | `/types/:id` | 🔒 JWT | MANAGERS |
| DELETE | `/types/:id` | 🔒 JWT | MANAGERS |
| GET | `/balance` | 🔒 JWT | ALL_USERS |
| POST | `/balances/adjust` | 🔒 JWT | MANAGERS |
| POST | `/requests/on-behalf` | 🔒 JWT | MANAGERS |
| PATCH | `/requests/:id` | 🔒 JWT | MANAGERS |
| POST | `/requests/:id/admin-cancel` | 🔒 JWT | MANAGERS |
| POST | `/convert` | 🔒 JWT | MANAGERS |
| GET | `/requests` | 🔒 JWT | ALL_USERS |
| POST | `/requests` | 🔒 JWT | ALL_USERS |
| POST | `/requests/:id/cancel` | 🔒 JWT | ALL_USERS |
| PATCH | `/requests/:id/approve` | 🔒 JWT | MANAGERS |
| PATCH | `/requests/:id/reject` | 🔒 JWT | MANAGERS |

## HR — Payroll

### `/api/hr/payroll` — 41  
<sub>modules/hr/payroll/payroll.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/structures` | 🔒 JWT | MANAGERS |
| POST | `/structures` | 🔒 JWT | MANAGERS |
| DELETE | `/structures/:id` | 🔒 JWT | MANAGERS |
| GET | `/components` | 🔒 JWT | MANAGERS |
| POST | `/components` | 🔒 JWT | MANAGERS |
| PATCH | `/components/reorder` | 🔒 JWT | MANAGERS |
| PATCH | `/components/:id` | 🔒 JWT | MANAGERS |
| DELETE | `/components/:id` | 🔒 JWT | MANAGERS |
| GET | `/cycles` | 🔒 JWT | MANAGERS |
| POST | `/cycles` | 🔒 JWT | MANAGERS |
| PUT | `/cycles/:id` | 🔒 JWT | MANAGERS |
| GET | `/employee-salaries` | 🔒 JWT | MANAGERS |
| GET | `/employee-salaries/:userId` | 🔒 JWT | MANAGERS |
| POST | `/employee-salaries` | 🔒 JWT | MANAGERS |
| DELETE | `/employee-salaries/:id` | 🔒 JWT | MANAGERS |
| POST | `/preview` | 🔒 JWT | MANAGERS |
| GET | `/runs` | 🔒 JWT | MANAGERS |
| POST | `/runs` | 🔒 JWT | MANAGERS |
| GET | `/runs/:id` | 🔒 JWT | MANAGERS |
| POST | `/runs/:id/recalculate` | 🔒 JWT | MANAGERS |
| PATCH | `/runs/:id/payslips/:payslipId` | 🔒 JWT | MANAGERS |
| POST | `/runs/:id/finalize` | 🔒 JWT | MANAGERS |
| DELETE | `/runs/:id` | 🔒 JWT | MANAGERS |
| PATCH | `/runs/:id/mark-paid` | 🔒 JWT | MANAGERS |
| GET | `/payslips` | 🔒 JWT | ALL_USERS |
| GET | `/payslips/:id` | 🔒 JWT | ALL_USERS |
| PATCH | `/payslips/:id/mark-paid` | 🔒 JWT | MANAGERS |
| GET | `/template` | 🔒 JWT | ALL_USERS |
| PUT | `/template` | 🔒 JWT | MANAGERS |
| GET | `/templates` | 🔒 JWT | MANAGERS |
| POST | `/templates` | 🔒 JWT | MANAGERS |
| POST | `/templates/preview` | 🔒 JWT | MANAGERS |
| GET | `/templates/:id/preview` | 🔒 JWT | MANAGERS |
| POST | `/templates/:id/duplicate` | 🔒 JWT | MANAGERS |
| PUT | `/templates/:id` | 🔒 JWT | MANAGERS |
| DELETE | `/templates/:id` | 🔒 JWT | MANAGERS |
| GET | `/payslips/:id/html` | 🔒 JWT | ALL_USERS |
| GET | `/payslips/:id/pdf` | 🔒 JWT | ALL_USERS |
| POST | `/payslips/:id/email` | 🔒 JWT | MANAGERS |
| GET | `/runs/:id/pdf` | 🔒 JWT | MANAGERS |
| POST | `/runs/:id/email` | 🔒 JWT | MANAGERS |

## Work — Tasks & Approvals

### `/api/tasks` — 9  
<sub>modules/tasks/tasks.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/my-work` | 🔒 JWT | ALL_USERS |
| GET | `/stats` | 🔒 JWT | ALL_USERS |
| GET | `/` | 🔒 JWT | ALL_USERS |
| GET | `/:id` | 🔒 JWT | ALL_USERS |
| POST | `/` | 🔒 JWT | ALL_USERS |
| POST | `/bulk` | 🔒 JWT | ALL_USERS |
| PATCH | `/:id` | 🔒 JWT | ALL_USERS |
| PATCH | `/:id/checklist` | 🔒 JWT | ALL_USERS |
| DELETE | `/:id` | 🔒 JWT | ALL_USERS |

### `/api/approvals` — 13  
<sub>modules/approvals/approvals.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/policies` | 🔒 JWT | MANAGERS |
| POST | `/policies` | 🔒 JWT | MANAGERS |
| PATCH | `/policies/:id` | 🔒 JWT | MANAGERS |
| DELETE | `/policies/:id` | 🔒 JWT | MANAGERS |
| GET | `/requests` | 🔒 JWT | ALL_USERS |
| GET | `/requests/my-pending` | 🔒 JWT | ALL_USERS |
| GET | `/requests/:id` | 🔒 JWT | ALL_USERS |
| POST | `/requests` | 🔒 JWT | ALL_USERS |
| POST | `/requests/:id/decide` | 🔒 JWT | ALL_USERS |
| POST | `/requests/:id/cancel` | 🔒 JWT | ALL_USERS |
| GET | `/delegations` | 🔒 JWT | ALL_USERS |
| POST | `/delegations` | 🔒 JWT | ALL_USERS |
| DELETE | `/delegations/:id` | 🔒 JWT | ALL_USERS |

## CRM

### `/api/crm/contacts` — 5  
<sub>modules/crm/contacts/contacts.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | CRM_STAFF |
| POST | `/` | 🔒 JWT | CRM_STAFF |
| GET | `/:id` | 🔒 JWT | CRM_STAFF |
| PATCH | `/:id` | 🔒 JWT | CRM_STAFF |
| DELETE | `/:id` | 🔒 JWT | CRM_MANAGERS |

### `/api/crm/accounts` — 5  
<sub>modules/crm/accounts/accounts.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | CRM_STAFF |
| POST | `/` | 🔒 JWT | CRM_STAFF |
| GET | `/:id` | 🔒 JWT | CRM_STAFF |
| PATCH | `/:id` | 🔒 JWT | CRM_STAFF |
| DELETE | `/:id` | 🔒 JWT | CRM_MANAGERS |

### `/api/crm/leads` — 6  
<sub>modules/crm/leads/leads.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | CRM_STAFF |
| POST | `/` | 🔒 JWT | CRM_STAFF |
| GET | `/:id` | 🔒 JWT | CRM_STAFF |
| PATCH | `/:id` | 🔒 JWT | CRM_STAFF |
| PATCH | `/:id/convert` | 🔒 JWT | CRM_STAFF |
| DELETE | `/:id` | 🔒 JWT | CRM_MANAGERS |

### `/api/crm/deals` — 8  
<sub>modules/crm/deals/deals.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | CRM_STAFF |
| POST | `/` | 🔒 JWT | CRM_STAFF |
| GET | `/pipeline` | 🔒 JWT | CRM_STAFF |
| GET | `/reports` | 🔒 JWT | CRM_MANAGERS |
| GET | `/:id` | 🔒 JWT | CRM_STAFF |
| PATCH | `/:id` | 🔒 JWT | CRM_STAFF |
| PATCH | `/:id/stage` | 🔒 JWT | CRM_STAFF |
| DELETE | `/:id` | 🔒 JWT | CRM_MANAGERS |

### `/api/crm/pipelines` — 7  
<sub>modules/crm/pipelines/pipelines.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | CRM_STAFF |
| GET | `/:id` | 🔒 JWT | CRM_STAFF |
| PATCH | `/:id` | 🔒 JWT | CRM_MANAGERS |
| POST | `/:id/stages` | 🔒 JWT | CRM_MANAGERS |
| PATCH | `/:id/stages/:label` | 🔒 JWT | CRM_MANAGERS |
| DELETE | `/:id/stages/:label` | 🔒 JWT | CRM_MANAGERS |
| POST | `/:id/stages/reorder` | 🔒 JWT | CRM_MANAGERS |

### `/api/crm/activities` — 4  
<sub>modules/crm/activities/activities.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | CRM_STAFF |
| POST | `/` | 🔒 JWT | CRM_STAFF |
| PATCH | `/:id` | 🔒 JWT | CRM_STAFF |
| DELETE | `/:id` | 🔒 JWT | CRM_MANAGERS |

### `/api/campaigns` — 5  
<sub>modules/campaigns/campaigns.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | CRM_STAFF |
| POST | `/` | 🔒 JWT | CRM_MANAGERS |
| PATCH | `/:id` | 🔒 JWT | CRM_MANAGERS |
| DELETE | `/:id` | 🔒 JWT | CRM_MANAGERS |
| POST | `/:id/send` | 🔒 JWT | CRM_MANAGERS |

### `/api/quotes` — 9  
<sub>modules/quotes/quotes.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/public/:id` | 🌐 Public |  |
| POST | `/public/:id/accept` | 🌐 Public |  |
| GET | `/` | 🔒 JWT | CRM_STAFF |
| POST | `/` | 🔒 JWT | CRM_STAFF |
| GET | `/:id` | 🔒 JWT | CRM_STAFF |
| GET | `/:id/share-link` | 🔒 JWT | CRM_STAFF |
| PATCH | `/:id` | 🔒 JWT | CRM_STAFF |
| PATCH | `/:id/status` | 🔒 JWT | CRM_STAFF |
| DELETE | `/:id` | 🔒 JWT | CRM_STAFF |

### `/api/invoices` — 8  
<sub>modules/invoices/invoices.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/public/:id` | 🌐 Public |  |
| GET | `/` | 🔒 JWT | CRM_STAFF |
| POST | `/` | 🔒 JWT | CRM_STAFF |
| GET | `/:id` | 🔒 JWT | CRM_STAFF |
| GET | `/:id/share-link` | 🔒 JWT | CRM_STAFF |
| PATCH | `/:id` | 🔒 JWT | CRM_STAFF |
| PATCH | `/:id/status` | 🔒 JWT | CRM_STAFF |
| DELETE | `/:id` | 🔒 JWT | CRM_MANAGERS |

### `/api/import` — 2  
<sub>modules/import/import.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| POST | `/contacts` | 🔒 JWT | CRM_MANAGERS |
| POST | `/leads` | 🔒 JWT | CRM_MANAGERS |

### `/api/web-forms` — 5  
<sub>modules/webforms/webforms.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | MANAGERS |
| POST | `/` | 🔒 JWT | MANAGERS |
| PATCH | `/:id` | 🔒 JWT | MANAGERS |
| POST | `/:id/rotate-token` | 🔒 JWT | MANAGERS |
| DELETE | `/:id` | 🔒 JWT | MANAGERS |

### `/api/public/forms` — 2  
<sub>modules/webforms/webforms.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/:id` | 🌐 Public |  |
| POST | `/:id/submit` | 🌐 Public |  |

## IT Desk

### `/api/itdesk/tickets` — 8  
<sub>modules/itdesk/tickets/tickets.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | ALL_USERS |
| POST | `/` | 🔒 JWT | ALL_USERS |
| GET | `/reports` | 🔒 JWT | IT_MANAGERS |
| GET | `/:id` | 🔒 JWT | ALL_USERS |
| PATCH | `/:id` | 🔒 JWT | IT_STAFF |
| PATCH | `/:id/status` | 🔒 JWT | IT_STAFF |
| PATCH | `/:id/assign` | 🔒 JWT | IT_MANAGERS |
| DELETE | `/:id` | 🔒 JWT | IT_MANAGERS |

### `/api/itdesk/categories` — 4  
<sub>modules/itdesk/categories/categories.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | ALL_USERS |
| POST | `/` | 🔒 JWT | IT_MANAGERS |
| PATCH | `/:id` | 🔒 JWT | IT_MANAGERS |
| DELETE | `/:id` | 🔒 JWT | IT_MANAGERS |

### `/api/itdesk/sla-policies` — 4  
<sub>modules/itdesk/sla/sla.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | IT_STAFF |
| POST | `/` | 🔒 JWT | IT_MANAGERS |
| PATCH | `/:id` | 🔒 JWT | IT_MANAGERS |
| DELETE | `/:id` | 🔒 JWT | IT_MANAGERS |

### `/api/itdesk/articles` — 6  
<sub>modules/itdesk/articles/articles.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | ALL_USERS |
| GET | `/suggest` | 🔒 JWT | ALL_USERS |
| GET | `/:id` | 🔒 JWT | ALL_USERS |
| POST | `/` | 🔒 JWT | IT_STAFF |
| PATCH | `/:id` | 🔒 JWT | IT_STAFF |
| DELETE | `/:id` | 🔒 JWT | IT_STAFF |

### `/api/itdesk/assets` — 6  
<sub>modules/itdesk/assets/assets.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | IT_STAFF |
| GET | `/stats` | 🔒 JWT | IT_STAFF |
| GET | `/:id` | 🔒 JWT | IT_STAFF |
| POST | `/` | 🔒 JWT | IT_MANAGERS |
| PATCH | `/:id` | 🔒 JWT | IT_MANAGERS |
| DELETE | `/:id` | 🔒 JWT | IT_MANAGERS |

### `/api/itdesk/time-tracking` — 3  
<sub>modules/timetracking/timetracking.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/:ticketId` | 🔒 JWT | IT_STAFF |
| POST | `/:ticketId` | 🔒 JWT | IT_STAFF |
| DELETE | `/:ticketId/:entryId` | 🔒 JWT | IT_STAFF |

### `/api/change-requests` — 8  
<sub>modules/changemanagement/changeRequests.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | IT_STAFF |
| POST | `/` | 🔒 JWT | IT_STAFF |
| GET | `/:id` | 🔒 JWT | IT_STAFF |
| PATCH | `/:id` | 🔒 JWT | IT_STAFF |
| PATCH | `/:id/status` | 🔒 JWT | IT_STAFF |
| POST | `/:id/approve` | 🔒 JWT | IT_MANAGERS |
| POST | `/:id/reject` | 🔒 JWT | IT_MANAGERS |
| DELETE | `/:id` | 🔒 JWT | IT_MANAGERS |

### `/api/csat` — 4  
<sub>modules/csat/csat.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/submit/:ticketId` | 🌐 Public |  |
| POST | `/submit/:ticketId` | 🌐 Public |  |
| GET | `/` | 🔒 JWT | IT_MANAGERS |
| GET | `/stats` | 🔒 JWT | IT_MANAGERS |

## Customer Portal

### `/api/portal` — 8  
<sub>modules/portal/portal.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| POST | `/request-access` | 🌐 Public |  |
| GET | `/verify` | 🌐 Public |  |
| GET | `/me` | 👤 Portal |  |
| GET | `/tickets` | 👤 Portal |  |
| POST | `/tickets` | 👤 Portal |  |
| GET | `/tickets/:id` | 👤 Portal |  |
| GET | `/chat` | 👤 Portal |  |
| POST | `/chat` | 👤 Portal |  |

### `/api/portal-users` — 5  
<sub>modules/portal/portalUsers.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | IT_MANAGERS |
| POST | `/` | 🔒 JWT | IT_MANAGERS · feature: customer_portal |
| PATCH | `/:id/toggle` | 🔒 JWT | IT_MANAGERS |
| POST | `/:id/resend-invite` | 🔒 JWT | IT_MANAGERS |
| DELETE | `/:id` | 🔒 JWT | IT_MANAGERS |

## Communication

### `/api/inbox` — 11  
<sub>modules/inbox/inbox.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| POST | `/whatsapp/webhook` | 🌐 Public |  |
| GET | `/conversations` | 🔒 JWT | ALL_STAFF |
| GET | `/conversations/:id` | 🔒 JWT | ALL_STAFF |
| PATCH | `/conversations/:id` | 🔒 JWT | ALL_STAFF |
| POST | `/conversations/:id/reply` | 🔒 JWT | ALL_STAFF |
| GET | `/settings` | 🔒 JWT | IT_MANAGERS |
| POST | `/settings/email` | 🔒 JWT | IT_MANAGERS |
| DELETE | `/settings/email` | 🔒 JWT | IT_MANAGERS |
| POST | `/settings/whatsapp` | 🔒 JWT | IT_MANAGERS |
| DELETE | `/settings/whatsapp` | 🔒 JWT | IT_MANAGERS |
| POST | `/sync` | 🔒 JWT | IT_MANAGERS |

### `/api/chat` — 6  
<sub>modules/chat/chat.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/threads` | 🔒 JWT | ALL_USERS |
| GET | `/people` | 🔒 JWT | ALL_USERS |
| POST | `/dm` | 🔒 JWT | ALL_USERS |
| GET | `/record/:entityType/:entityId` | 🔒 JWT | ALL_USERS |
| GET | `/threads/:id/messages` | 🔒 JWT | ALL_USERS |
| POST | `/threads/:id/messages` | 🔒 JWT | ALL_USERS |

### `/api/notifications` — 3  
<sub>modules/notifications/notifications.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT |  |
| PATCH | `/:id/read` | 🔒 JWT |  |
| POST | `/read-all` | 🔒 JWT |  |

### `/api/push` — 3  
<sub>modules/push/push.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/vapid-public-key` | 🔒 JWT |  |
| POST | `/subscribe` | 🔒 JWT |  |
| POST | `/unsubscribe` | 🔒 JWT |  |

### `/api/events` — 1  
<sub>modules/events/events.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/stream` | 🌐 Public |  |

### `/api/schedules` — 4  
<sub>modules/schedules/schedules.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/upcoming` | 🔒 JWT | ALL_STAFF |
| GET | `/` | 🔒 JWT | ALL_STAFF |
| POST | `/` | 🔒 JWT | ALL_STAFF |
| DELETE | `/:id` | 🔒 JWT | ALL_STAFF |

### `/api/slack` — 4  
<sub>modules/slack/slack.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/config` | 🔒 JWT | IT_MANAGERS |
| PUT | `/config` | 🔒 JWT | IT_MANAGERS |
| DELETE | `/config` | 🔒 JWT | IT_MANAGERS |
| POST | `/test` | 🔒 JWT | IT_MANAGERS |

### `/api/teams` — 5  
<sub>modules/teams/teams.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | IT_MANAGERS |
| POST | `/` | 🔒 JWT | IT_MANAGERS |
| PUT | `/` | 🔒 JWT | IT_MANAGERS |
| DELETE | `/` | 🔒 JWT | IT_MANAGERS |
| POST | `/test` | 🔒 JWT | IT_MANAGERS |

### `/api/calendar` — 6  
<sub>modules/calendar/calendar.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/callback` | 🌐 Public |  |
| GET | `/status` | 🔒 JWT |  |
| GET | `/oauth-url` | 🔒 JWT |  |
| PATCH | `/settings` | 🔒 JWT |  |
| DELETE | `/connection` | 🔒 JWT |  |
| POST | `/sync` | 🔒 JWT |  |

## AI & Knowledge

### `/api/ai` — 55  
<sub>modules/ai/ai.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| POST | `/lead/:id/score` | 🔒 JWT | CRM_STAFF |
| POST | `/lead/:id/follow-up` | 🔒 JWT | CRM_STAFF |
| POST | `/lead/:id/nurture-sequence` | 🔒 JWT | CRM_STAFF |
| POST | `/deal/:id/follow-up` | 🔒 JWT | CRM_STAFF |
| POST | `/deal/:id/win-probability` | 🔒 JWT | CRM_STAFF |
| POST | `/deal/:id/close-date` | 🔒 JWT | CRM_STAFF |
| POST | `/pipeline/health` | 🔒 JWT | CRM_MANAGERS |
| POST | `/contact/:id/churn-risk` | 🔒 JWT | CRM_STAFF |
| POST | `/contact/:id/health` | 🔒 JWT | CRM_STAFF |
| POST | `/detect-competitors` | 🔒 JWT | CRM_STAFF |
| POST | `/leads/bulk-score` | 🔒 JWT | CRM_MANAGERS |
| POST | `/ticket/:id/sentiment` | 🔒 JWT | IT_STAFF |
| POST | `/ticket/:id/reply` | 🔒 JWT | IT_STAFF |
| POST | `/ticket/:id/auto-route` | 🔒 JWT | IT_STAFF |
| POST | `/ticket/check-duplicate` | 🔒 JWT | IT_STAFF |
| POST | `/ticket/:id/kb-article` | 🔒 JWT | IT_STAFF |
| POST | `/invoice/:id/reminder` | 🔒 JWT | CRM_STAFF |
| POST | `/ticket/:id/summarize` | 🔒 JWT | IT_STAFF |
| POST | `/ticket/:id/estimate` | 🔒 JWT | IT_STAFF |
| POST | `/ticket/:id/sla-risk` | 🔒 JWT | IT_STAFF |
| POST | `/ticket/:id/auto-tag` | 🔒 JWT | IT_STAFF |
| POST | `/query` | 🔒 JWT | MANAGERS |
| POST | `/insights` | 🔒 JWT | MANAGERS |
| POST | `/meeting-notes` | 🔒 JWT | ALL_STAFF |
| POST | `/tone-check` | 🔒 JWT | ALL_STAFF |
| POST | `/command` | 🔒 JWT | ALL_STAFF |
| GET | `/actions` | 🔒 JWT | ALL_STAFF |
| POST | `/actions/plan` | 🔒 JWT | ALL_STAFF |
| POST | `/actions/execute` | 🔒 JWT | ALL_STAFF |
| POST | `/chat` | 🔒 JWT | ALL_STAFF |
| POST | `/conversation/:id/plan` | 🔒 JWT | ALL_STAFF |
| GET | `/rules` | 🔒 JWT | MANAGERS |
| POST | `/rules` | 🔒 JWT | MANAGERS |
| PATCH | `/rules/:id` | 🔒 JWT | MANAGERS |
| DELETE | `/rules/:id` | 🔒 JWT | MANAGERS |
| POST | `/rules/:id/run` | 🔒 JWT | ALL_STAFF |
| GET | `/studio/context` | 🔒 JWT | MANAGERS |
| PUT | `/studio/context` | 🔒 JWT | MANAGERS |
| GET | `/studio/labels` | 🔒 JWT | ALL_USERS |
| GET | `/studio/functions` | 🔒 JWT | MANAGERS |
| POST | `/studio/functions` | 🔒 JWT | MANAGERS |
| PATCH | `/studio/functions/:id` | 🔒 JWT | MANAGERS |
| DELETE | `/studio/functions/:id` | 🔒 JWT | MANAGERS |
| POST | `/studio/functions/:id/run` | 🔒 JWT | ALL_STAFF |
| GET | `/studio/scripts` | 🔒 JWT | MANAGERS |
| POST | `/studio/scripts` | 🔒 JWT | MANAGERS |
| PATCH | `/studio/scripts/:id` | 🔒 JWT | MANAGERS |
| DELETE | `/studio/scripts/:id` | 🔒 JWT | MANAGERS |
| POST | `/studio/scripts/validate` | 🔒 JWT | MANAGERS |
| POST | `/solution/generate` | 🔒 JWT | MANAGERS |
| POST | `/solution/apply` | 🔒 JWT | MANAGERS |
| GET | `/solution/templates` | 🔒 JWT | MANAGERS |
| POST | `/solution/templates` | 🔒 JWT | MANAGERS |
| GET | `/solution/templates/:id` | 🔒 JWT | MANAGERS |
| DELETE | `/solution/templates/:id` | 🔒 JWT | MANAGERS |

### `/api/knowledge` — 15  
<sub>modules/knowledge/knowledge.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| POST | `/search` | 🔒 JWT | ALL_USERS |
| POST | `/ask` | 🔒 JWT | ALL_USERS |
| POST | `/feedback/:id` | 🔒 JWT | ALL_USERS |
| GET | `/documents` | 🔒 JWT | MANAGERS |
| POST | `/documents` | 🔒 JWT | MANAGERS |
| DELETE | `/documents/:id` | 🔒 JWT | MANAGERS |
| POST | `/reindex` | 🔒 JWT | MANAGERS |
| GET | `/stats` | 🔒 JWT | MANAGERS |
| GET | `/ai/observability` | 🔒 JWT | MANAGERS |
| GET | `/ai/logs` | 🔒 JWT | MANAGERS |
| GET | `/ai/budget` | 🔒 JWT | MANAGERS |
| PUT | `/ai/budget` | 🔒 JWT | MANAGERS |
| GET | `/ai/providers` | 🔒 JWT | MANAGERS |
| POST | `/ai/providers` | 🔒 JWT | MANAGERS |
| DELETE | `/ai/providers/:id` | 🔒 JWT | MANAGERS |

## Automation & Customization

### `/api/workflows` — 7  
<sub>modules/workflows/workflows.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | MANAGERS |
| POST | `/` | 🔒 JWT | MANAGERS · feature: workflow_automation |
| PUT | `/:id` | 🔒 JWT | MANAGERS |
| DELETE | `/:id` | 🔒 JWT | MANAGERS |
| GET | `/:id/logs` | 🔒 JWT | MANAGERS |
| PATCH | `/:id/toggle` | 🔒 JWT | MANAGERS |
| POST | `/:id/run-now` | 🔒 JWT | MANAGERS |

### `/api/custom-modules` — 21  
<sub>modules/custom-modules/customModules.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | ALL_STAFF |
| GET | `/templates` | 🔒 JWT | CRM_MANAGERS |
| POST | `/` | 🔒 JWT | CRM_MANAGERS |
| GET | `/:id` | 🔒 JWT | ALL_STAFF |
| PATCH | `/:id` | 🔒 JWT | CRM_MANAGERS |
| DELETE | `/:id` | 🔒 JWT | CRM_MANAGERS |
| POST | `/:id/fields` | 🔒 JWT | CRM_MANAGERS |
| PATCH | `/:id/fields/:fieldId` | 🔒 JWT | CRM_MANAGERS |
| DELETE | `/:id/fields/:fieldId` | 🔒 JWT | CRM_MANAGERS |
| GET | `/:id/stats` | 🔒 JWT | ALL_STAFF |
| GET | `/:id/records` | 🔒 JWT | ALL_STAFF |
| POST | `/:id/records` | 🔒 JWT | ALL_STAFF |
| GET | `/:id/records/:recordId` | 🔒 JWT | ALL_STAFF |
| GET | `/:id/records/:recordId/related` | 🔒 JWT | ALL_STAFF |
| PATCH | `/:id/records/:recordId` | 🔒 JWT | ALL_STAFF |
| PATCH | `/:id/records/:recordId/stage` | 🔒 JWT | ALL_STAFF |
| DELETE | `/:id/records/:recordId` | 🔒 JWT | CRM_MANAGERS |
| GET | `/:id/sync` | 🔒 JWT | CRM_MANAGERS |
| PUT | `/:id/sync` | 🔒 JWT | CRM_MANAGERS |
| DELETE | `/:id/sync` | 🔒 JWT | CRM_MANAGERS |
| POST | `/:id/sync/run` | 🔒 JWT | CRM_MANAGERS |

### `/api/custom-fields` — 6  
<sub>modules/customfields/customfields.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | ALL_USERS |
| POST | `/` | 🔒 JWT | MANAGERS |
| PATCH | `/:id` | 🔒 JWT | MANAGERS |
| DELETE | `/:id` | 🔒 JWT | MANAGERS |
| GET | `/values/:entityId` | 🔒 JWT | ALL_STAFF |
| POST | `/values/:entityId` | 🔒 JWT | ALL_STAFF |

### `/api/templates/records` — 5  
<sub>modules/templates/recordTemplates.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | ALL_STAFF |
| GET | `/:id` | 🔒 JWT | ALL_STAFF |
| POST | `/` | 🔒 JWT | MANAGERS |
| PATCH | `/:id` | 🔒 JWT | MANAGERS |
| DELETE | `/:id` | 🔒 JWT | MANAGERS |

### `/api/templates/replies` — 4  
<sub>modules/templates/replyTemplates.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | ALL_STAFF |
| POST | `/` | 🔒 JWT | MANAGERS |
| PATCH | `/:id` | 🔒 JWT | MANAGERS |
| DELETE | `/:id` | 🔒 JWT | MANAGERS |

### `/api/templates/emails` — 4  
<sub>modules/templates/emailTemplates.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | CRM_STAFF |
| POST | `/` | 🔒 JWT | CRM_MANAGERS |
| PATCH | `/:id` | 🔒 JWT | CRM_MANAGERS |
| DELETE | `/:id` | 🔒 JWT | CRM_MANAGERS |

### `/api/templates/quotes` — 4  
<sub>modules/templates/quoteTemplates.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | CRM_STAFF |
| POST | `/` | 🔒 JWT | CRM_MANAGERS |
| PATCH | `/:id` | 🔒 JWT | CRM_MANAGERS |
| DELETE | `/:id` | 🔒 JWT | CRM_MANAGERS |

### `/api/tags` — 9  
<sub>modules/tags/tags.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | ALL_STAFF |
| POST | `/` | 🔒 JWT | MANAGERS |
| POST | `/merge` | 🔒 JWT | MANAGERS |
| PATCH | `/:id` | 🔒 JWT | MANAGERS |
| DELETE | `/:id` | 🔒 JWT | MANAGERS |
| GET | `/:id/records` | 🔒 JWT | ALL_STAFF |
| GET | `/record/:entityType/:entityId` | 🔒 JWT | ALL_STAFF |
| POST | `/record/:entityType/:entityId` | 🔒 JWT | ALL_STAFF |
| DELETE | `/record/:entityType/:entityId/:tagId` | 🔒 JWT | ALL_STAFF |

## Shared Record Services

### `/api/comments` — 4  
<sub>modules/core/comments/comments.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/:entityType/:entityId` | 🔒 JWT | ALL_STAFF |
| POST | `/:entityType/:entityId` | 🔒 JWT | ALL_STAFF |
| PATCH | `/:id` | 🔒 JWT | ALL_STAFF |
| DELETE | `/:id` | 🔒 JWT | ALL_STAFF |

### `/api/attachments` — 5  
<sub>modules/attachments/attachments.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/policy` | 🔒 JWT | ALL_STAFF |
| GET | `/:id/download` | 🔒 JWT | ALL_STAFF |
| DELETE | `/:id` | 🔒 JWT | ALL_STAFF |
| GET | `/:entityType/:entityId` | 🔒 JWT | ALL_STAFF |
| POST | `/:entityType/:entityId` | 🔒 JWT | ALL_STAFF |

### `/api/related` — 1  
<sub>modules/core/related/related.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/:entityType/:id` | 🔒 JWT | ALL_STAFF |

### `/api/search` — 1  
<sub>modules/core/search/search.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/` | 🔒 JWT | ALL_STAFF |

### `/api/reports` — 2  
<sub>modules/core/reports/reports.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/tickets` | 🔒 JWT | IT_MANAGERS |
| GET | `/crm` | 🔒 JWT | CRM_MANAGERS |

### `/api/analytics` — 3  
<sub>modules/analytics/analytics.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/overview` | 🔒 JWT | MANAGERS |
| GET | `/tickets` | 🔒 JWT | IT_MANAGERS |
| GET | `/crm` | 🔒 JWT | CRM_MANAGERS |

### `/api/storage` — 9  
<sub>modules/storage/storage.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| GET | `/google/callback` | 🌐 Public |  |
| GET | `/status` | 🔒 JWT | MANAGERS |
| GET | `/usage` | 🔒 JWT | MANAGERS |
| GET | `/google/connect` | 🔒 JWT | ADMIN |
| POST | `/hosted/connect` | 🔒 JWT | ADMIN |
| GET | `/s3/presets` | 🔒 JWT | MANAGERS |
| POST | `/s3/test` | 🔒 JWT | ADMIN |
| POST | `/s3/connect` | 🔒 JWT | ADMIN |
| DELETE | `/` | 🔒 JWT | ADMIN |

### `/api/directory` — 11  
<sub>modules/directory/directory.routes.ts</sub>

| Method | Path | Auth | Roles |
|---|---|---|---|
| POST | `/sync-all` | 🌐 Public |  |
| GET | `/config` | 🔒 JWT | IT_MANAGERS |
| PUT | `/config` | 🔒 JWT | IT_MANAGERS |
| DELETE | `/config` | 🔒 JWT | IT_MANAGERS |
| POST | `/test` | 🔒 JWT | IT_MANAGERS |
| GET | `/mappings` | 🔒 JWT | IT_MANAGERS |
| POST | `/mappings` | 🔒 JWT | IT_MANAGERS |
| PATCH | `/mappings/:id` | 🔒 JWT | IT_MANAGERS |
| DELETE | `/mappings/:id` | 🔒 JWT | IT_MANAGERS |
| POST | `/sync` | 🔒 JWT | IT_MANAGERS |
| GET | `/sync-logs` | 🔒 JWT | IT_MANAGERS |

## Public endpoints (no login)

Some of these check their own credential (webhook signature, shared secret, signed share-link token, or `?_t=` JWT for the SSE stream) instead of a session.

| Method | Path |
|---|---|
| POST | `/api/auth/register` |
| POST | `/api/auth/login` |
| POST | `/api/auth/demo-login` |
| POST | `/api/auth/refresh` |
| POST | `/api/auth/logout` |
| GET | `/api/auth/invite-info` |
| POST | `/api/auth/accept-invite` |
| GET | `/api/auth/org-signup-info` |
| POST | `/api/auth/approve-org-signup` |
| POST | `/api/auth/forgot-password` |
| POST | `/api/auth/reset-password` |
| POST | `/api/auth/google` |
| GET | `/api/auth/entra/:slug/login` |
| GET | `/api/auth/entra/callback` |
| POST | `/api/inbox/whatsapp/webhook` |
| GET | `/api/public/forms/:id` |
| POST | `/api/public/forms/:id/submit` |
| POST | `/api/portal/request-access` |
| GET | `/api/portal/verify` |
| POST | `/api/billing/webhook` |
| GET | `/api/events/stream` |
| POST | `/api/directory/sync-all` |
| GET | `/api/csat/submit/:ticketId` |
| POST | `/api/csat/submit/:ticketId` |
| GET | `/api/branding/public/:orgId` |
| GET | `/api/quotes/public/:id` |
| POST | `/api/quotes/public/:id/accept` |
| GET | `/api/storage/google/callback` |
| POST | `/api/demo/reset` |
| GET | `/api/demo/verticals` |
| GET | `/api/demo/status` |
| POST | `/api/demo/seed-missing` |
| POST | `/api/platform/bootstrap` |
| GET | `/api/calendar/callback` |
| GET | `/api/invoices/public/:id` |
