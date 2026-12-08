import {
  LayoutDashboard, CheckSquare, CalendarDays, CheckCircle2, UserSquare2, Network, Users, Target, TrendingUp,
  FileText, Receipt, Mail, Ticket, BookOpen, Monitor, GitBranch, Globe, Clock, CalendarCheck, ClipboardList,
  Wallet, Inbox, MessageSquare, Zap, Wand2, BarChart2, Layers, PanelTop, Upload, Slack, KeyRound, Key, Shield,
  Building2, Briefcase, HardDrive, Palette,
} from 'lucide-react';
import type { Product } from '../../shared/products';

/**
 * What the platform admin sees in the left panel: every part of the app, what
 * it does, and whether it can be switched per organization.
 *  - `feature` = a key from shared/products.ts FEATURES (switchable on its own)
 *  - `product` = the product it belongs to (switched with the product)
 *  - neither   = core, always available to every organization
 */
export interface CatalogItem {
  id: string;
  label: string;
  icon: React.ElementType;
  tint: string;
  feature?: string;
  product?: Product;
  summary: string;
  functions: string[];
}
export interface CatalogGroup { id: string; label: string; product?: Product; hint: string; items: CatalogItem[] }

export const CATALOG: CatalogGroup[] = [
  {
    id: 'CRM', label: 'CRM', product: 'CRM', hint: 'Sales: from first contact to paid invoice',
    items: [
      { id: 'CRM_CONTACTS', feature: 'CRM_CONTACTS', product: 'CRM', label: 'Contacts & accounts', icon: Users, tint: 'text-blue-500',
        summary: 'The address book of people and companies the organization sells to.',
        functions: ['Create, edit, tag and search contacts and company accounts', 'Activity timeline: calls, emails, meetings, notes', 'Custom fields and record templates', 'Link contacts to deals, tickets and quotes'] },
      { id: 'CRM_LEADS', feature: 'CRM_LEADS', product: 'CRM', label: 'Leads', icon: Target, tint: 'text-orange-500',
        summary: 'Prospects that are not customers yet.',
        functions: ['Capture leads by hand, CSV import or web forms', 'AI lead scoring and status tracking', 'Assign to sales reps', 'Convert a lead into a contact, account and deal'] },
      { id: 'CRM_PIPELINE', feature: 'CRM_PIPELINE', product: 'CRM', label: 'Pipeline & deals', icon: TrendingUp, tint: 'text-emerald-500',
        summary: 'Deals moving through sales stages.',
        functions: ['Kanban board per pipeline with custom stages', 'Deal value, probability and close date', 'Forecast and win/loss reports', 'Multiple pipelines per organization'] },
      { id: 'CRM_QUOTES', feature: 'CRM_QUOTES', product: 'CRM', label: 'Quotes', icon: FileText, tint: 'text-indigo-500',
        summary: 'Price quotes sent to customers.',
        functions: ['Line items, taxes and discounts', 'Quote templates', 'Public link the customer can accept', 'Turn an accepted quote into an invoice'] },
      { id: 'CRM_INVOICES', feature: 'CRM_INVOICES', product: 'CRM', label: 'Invoices', icon: Receipt, tint: 'text-rose-500',
        summary: 'Bills for customers and their payment status.',
        functions: ['Create invoices from quotes or from scratch', 'Public invoice link and PDF', 'Track paid, due and overdue'] },
      { id: 'CRM_CAMPAIGNS', feature: 'CRM_CAMPAIGNS', product: 'CRM', label: 'Campaigns', icon: Mail, tint: 'text-pink-500',
        summary: 'Bulk email to contact lists.',
        functions: ['Build an audience from contacts and leads', 'Email templates', 'Send and track results'] },
    ],
  },
  {
    id: 'IT_DESK', label: 'IT Desk', product: 'IT_DESK', hint: 'Support and IT service management',
    items: [
      { id: 'IT_TICKETS', feature: 'IT_TICKETS', product: 'IT_DESK', label: 'Tickets & categories', icon: Ticket, tint: 'text-red-500',
        summary: 'Support requests from staff and customers.',
        functions: ['Ticket queue with priority, status and assignee', 'Categories and SLA policies with deadlines', 'Time tracking on tickets', 'AI triage and suggested replies', 'CSAT survey after resolution'] },
      { id: 'IT_KB', feature: 'IT_KB', product: 'IT_DESK', label: 'Knowledge base', icon: BookOpen, tint: 'text-sky-500',
        summary: 'Help articles for agents and customers.',
        functions: ['Write and publish articles', 'Search and AI answers with citations', 'Show articles in the customer portal'] },
      { id: 'IT_ASSETS', feature: 'IT_ASSETS', product: 'IT_DESK', label: 'Assets', icon: Monitor, tint: 'text-purple-500',
        summary: 'Hardware and software the organization owns.',
        functions: ['Asset register with owner and status', 'Link assets to tickets', 'Warranty and lifecycle tracking'] },
      { id: 'IT_CHANGES', feature: 'IT_CHANGES', product: 'IT_DESK', label: 'Change requests', icon: GitBranch, tint: 'text-orange-500',
        summary: 'Planned changes that need approval before they happen.',
        functions: ['Raise a change with risk and plan', 'Approval workflow', 'Schedule and close changes'] },
      { id: 'IT_PORTAL', feature: 'IT_PORTAL', product: 'IT_DESK', label: 'Customer portal', icon: Globe, tint: 'text-cyan-500',
        summary: 'A self-service site for the organization\'s customers.',
        functions: ['Customers sign in with an email link', 'Raise and follow their tickets', 'Read knowledge base articles'] },
    ],
  },
  {
    id: 'HR', label: 'HR', product: 'HR', hint: 'People operations',
    items: [
      { id: 'HR_ATTENDANCE', feature: 'HR_ATTENDANCE', product: 'HR', label: 'Attendance', icon: Clock, tint: 'text-amber-500',
        summary: 'Check-in, check-out and the monthly register.',
        functions: ['Check in with location, office network or face verification', 'Shifts, night shifts and policy groups', 'Missed punch, WFH and on-duty requests', 'Team views and the attendance register', 'Live map and auto check-out (optional)'] },
      { id: 'HR_LEAVE', feature: 'HR_LEAVE', product: 'HR', label: 'Leave', icon: CalendarCheck, tint: 'text-green-500',
        summary: 'Leave types, balances and approvals.',
        functions: ['Leave types with quota, accrual, carry-forward and rules', 'Approval by reporting manager, then HR', 'Cancellation requests and documents', 'Comp-off and encashment', 'Balances per employee and year'] },
      { id: 'HR_WORK_REPORTS', feature: 'HR_WORK_REPORTS', product: 'HR', label: 'Work reports', icon: ClipboardList, tint: 'text-sky-500',
        summary: 'Daily and weekly reports that go up the reporting line.',
        functions: ['Submit daily or weekly reports', 'Managers review their team\'s reports'] },
      { id: 'HR_SETTINGS', product: 'HR', label: 'HR settings', icon: Building2, tint: 'text-slate-400',
        summary: 'Office locations, attendance policies, holidays and leave types.',
        functions: ['Offices and geofences', 'Attendance policies and verification rules', 'Leave type setup'] },
    ],
  },
  {
    id: 'PAYROLL', label: 'Payroll', product: 'PAYROLL', hint: 'Needs HR',
    items: [
      { id: 'PAYROLL', product: 'PAYROLL', label: 'Payroll & payslips', icon: Wallet, tint: 'text-emerald-500',
        summary: 'Salary structures, monthly runs and payslips.',
        functions: ['Salary structures and components', 'Pay cycles and payroll runs using attendance and leave', 'Payslips with printable templates', 'Employees see their own payslips'] },
    ],
  },
  {
    id: 'WORKSPACE', label: 'Workspace tools', hint: 'Work with any product; each can be switched off',
    items: [
      { id: 'INBOX', feature: 'INBOX', label: 'Inbox', icon: Inbox, tint: 'text-sky-500',
        summary: 'Shared email and WhatsApp inbox.',
        functions: ['Connect the organization\'s email account', 'WhatsApp messages', 'Reply and link conversations to records'] },
      { id: 'CHAT', feature: 'CHAT', label: 'Team chat', icon: MessageSquare, tint: 'text-violet-500',
        summary: 'Messaging between colleagues.',
        functions: ['Direct and group threads', 'Discuss a record (ticket, deal) in its own thread'] },
      { id: 'AUTOMATION', feature: 'AUTOMATION', label: 'Automation & schedules', icon: Zap, tint: 'text-amber-500',
        summary: 'Rules that act on their own.',
        functions: ['When-this-then-that workflows on records', 'Scheduled jobs and reminders'] },
      { id: 'AI_TOOLS', feature: 'AI_TOOLS', label: 'AI Builder, Studio & Solution Builder', icon: Wand2, tint: 'text-fuchsia-500',
        summary: 'Build with AI.',
        functions: ['Describe the business and get a ready workspace', 'Custom AI functions and rules', 'Relabel and reshape the app'] },
      { id: 'ANALYTICS', feature: 'ANALYTICS', label: 'Analytics & reports', icon: BarChart2, tint: 'text-indigo-500',
        summary: 'Charts and reports across the organization.',
        functions: ['Sales, support and HR reports', 'Ask questions in plain language'] },
      { id: 'CUSTOM_MODULES', feature: 'CUSTOM_MODULES', label: 'Custom modules', icon: Layers, tint: 'text-indigo-400',
        summary: 'The organization\'s own record types.',
        functions: ['Define fields', 'Their own sidebar entry and list'] },
      { id: 'WEB_FORMS', feature: 'WEB_FORMS', label: 'Web forms', icon: PanelTop, tint: 'text-teal-500',
        summary: 'Public forms that create leads or tickets.',
        functions: ['Build a form', 'Embed it on a website or share the link'] },
      { id: 'IMPORT', feature: 'IMPORT', label: 'CSV import', icon: Upload, tint: 'text-slate-400',
        summary: 'Bring data in from spreadsheets.',
        functions: ['Import contacts, leads and more from CSV', 'Map columns to fields'] },
      { id: 'SLACK', feature: 'SLACK', label: 'Slack', icon: Slack, tint: 'text-pink-500',
        summary: 'Notifications and actions in Slack.', functions: ['Post ticket and deal updates to channels'] },
      { id: 'TEAMS', feature: 'TEAMS', label: 'Microsoft Teams', icon: MessageSquare, tint: 'text-indigo-500',
        summary: 'Notifications in Microsoft Teams.', functions: ['Post updates to Teams channels'] },
      { id: 'SSO', feature: 'SSO', label: 'Single sign-on & directory', icon: KeyRound, tint: 'text-amber-500',
        summary: 'Sign in with Microsoft Entra ID and sync users.', functions: ['Per-organization SSO link', 'Directory sync'] },
      { id: 'API_KEYS', feature: 'API_KEYS', label: 'API keys', icon: Key, tint: 'text-slate-400',
        summary: 'Programmatic access to the organization\'s data.', functions: ['Create and revoke keys with read/write scopes'] },
    ],
  },
  {
    id: 'CORE', label: 'Core (always on)', hint: 'Every organization has these',
    items: [
      { id: 'DASHBOARD', label: 'Dashboard', icon: LayoutDashboard, tint: 'text-indigo-500', summary: 'Home page with key numbers and shortcuts.', functions: ['KPIs for the products the organization uses', 'Quick actions and AI insights'] },
      { id: 'MY_WORK', label: 'My Work & tasks', icon: CheckSquare, tint: 'text-emerald-500', summary: 'One queue of everything assigned to a person.', functions: ['Tasks, approvals and assigned records in one list'] },
      { id: 'CALENDAR', label: 'Calendar', icon: CalendarDays, tint: 'text-rose-500', summary: 'Holidays, company events, who\'s away and anniversaries.', functions: ['Organization calendar', 'Leave and birthdays at a glance'] },
      { id: 'APPROVALS', label: 'Approvals', icon: CheckCircle2, tint: 'text-teal-500', summary: 'Everything waiting for a person\'s decision.', functions: ['Leave, attendance and change approvals in one place'] },
      { id: 'PEOPLE', label: 'People, org chart & structure', icon: UserSquare2, tint: 'text-violet-500', summary: 'Everyone in the organization and who reports to whom.', functions: ['Employees with and without logins', 'Departments, designations and reporting lines'] },
      { id: 'ROLES', label: 'Users, roles & permissions', icon: Shield, tint: 'text-slate-400', summary: 'Who can sign in and what they can do.', functions: ['Invite users', 'Built-in and custom roles with field-level permissions', 'Two-factor sign-in', 'Audit log'] },
      { id: 'SETTINGS', label: 'Branding, workspace & storage', icon: Palette, tint: 'text-slate-400', summary: 'How the organization\'s app looks and where files go.', functions: ['Logo, colours and names', 'Google Drive or hosted file storage', 'Billing and licence'] },
      { id: 'ORG', label: 'Org settings', icon: Briefcase, tint: 'text-slate-400', summary: 'Time zone, currency and organization details.', functions: ['Time zone and currency used everywhere'] },
      { id: 'FILES', label: 'Attachments', icon: HardDrive, tint: 'text-slate-400', summary: 'Files on any record.', functions: ['Upload and preview files on records'] },
      { id: 'NETWORK', label: 'Search & AI assistant', icon: Network, tint: 'text-sky-500', summary: 'Find anything and ask AI.', functions: ['Global search', 'AI command bar and chat'] },
    ],
  },
];

export const CATALOG_ITEMS = CATALOG.flatMap(g => g.items.map(i => ({ ...i, group: g })));
export const SWITCHABLE_COUNT = CATALOG_ITEMS.filter(i => i.feature).length;
