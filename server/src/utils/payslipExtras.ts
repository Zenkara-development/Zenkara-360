/**
 * An organisation's own payslip fields and sections.
 *
 * The built-in fields (employee code, PAN, bank…) are fixed. Each office
 * usually wants a few more: a grade, the shift, the reporting manager, a
 * note about the leave policy, a "Leave balance" box filled in by HR. Those
 * are defined per template and stored in the template's existing
 * `showFields` JSON under the reserved key `_extras`, so no schema change is
 * needed.
 *
 *  - Custom fields print in the employee details column.
 *  - Custom sections are titled boxes with optional text and label/value
 *    rows, placed below the details, below the earnings/deductions, or just
 *    above the signature.
 *
 * Every value comes from one of three places:
 *   TEXT          the same text on everyone's payslip
 *   EMPLOYEE      a value already held for the employee or the payslip
 *   PER_EMPLOYEE  typed in by HR for each employee on the template
 *
 * This module has no imports, so both renderers can use it without a cycle.
 */

export const EXTRAS_KEY = '_extras';

export type ExtraSource = 'TEXT' | 'EMPLOYEE' | 'PER_EMPLOYEE';
export type ExtraPosition = 'AFTER_DETAILS' | 'AFTER_TABLES' | 'BEFORE_SIGNATURE';

export interface ExtraItem {
  id: string;
  label: string;
  source: ExtraSource;
  /** TEXT: the text printed for everyone. */
  value?: string | null;
  /** EMPLOYEE: one of EXTRA_ATTRIBUTES' keys. */
  attr?: string | null;
  /** PER_EMPLOYEE: userId → text. */
  values?: Record<string, string> | null;
}
export interface ExtraSection {
  id: string;
  title: string;
  position: ExtraPosition;
  text?: string | null;
  items: ExtraItem[];
}
export interface TemplateExtras { fields: ExtraItem[]; sections: ExtraSection[] }

export const EXTRA_LIMITS = { fields: 20, sections: 8, itemsPerSection: 20, label: 60, value: 300, text: 2000, title: 80 };

export const EXTRA_POSITIONS: { key: ExtraPosition; label: string }[] = [
  { key: 'AFTER_DETAILS', label: 'Below the employee details' },
  { key: 'AFTER_TABLES', label: 'Below earnings and deductions' },
  { key: 'BEFORE_SIGNATURE', label: 'Above the signature' },
];

/** The values a field can be filled from. */
export const EXTRA_ATTRIBUTES: { key: string; label: string; group: 'Employee' | 'Payslip' }[] = [
  { key: 'firstName', label: 'First name', group: 'Employee' },
  { key: 'phone', label: 'Phone', group: 'Employee' },
  { key: 'personalEmail', label: 'Personal e-mail', group: 'Employee' },
  { key: 'dateOfBirth', label: 'Date of birth', group: 'Employee' },
  { key: 'gender', label: 'Gender', group: 'Employee' },
  { key: 'bloodGroup', label: 'Blood group', group: 'Employee' },
  { key: 'maritalStatus', label: 'Marital status', group: 'Employee' },
  { key: 'employmentType', label: 'Employment type', group: 'Employee' },
  { key: 'workMode', label: 'Work mode', group: 'Employee' },
  { key: 'manager', label: 'Reporting manager', group: 'Employee' },
  { key: 'probationEndDate', label: 'Probation end date', group: 'Employee' },
  { key: 'confirmationDate', label: 'Confirmation date', group: 'Employee' },
  { key: 'address', label: 'Home address', group: 'Employee' },
  { key: 'bankAccountName', label: 'Bank account name', group: 'Employee' },
  { key: 'periodStart', label: 'Period start', group: 'Payslip' },
  { key: 'periodEnd', label: 'Period end', group: 'Payslip' },
  { key: 'paidOn', label: 'Paid on', group: 'Payslip' },
  { key: 'workingDays', label: 'Working days', group: 'Payslip' },
  { key: 'paidDays', label: 'Paid days', group: 'Payslip' },
  { key: 'presentDays', label: 'Present days', group: 'Payslip' },
  { key: 'leaveDays', label: 'Leave days', group: 'Payslip' },
  { key: 'lopDays', label: 'Loss-of-pay days', group: 'Payslip' },
  { key: 'overtimeHours', label: 'Overtime hours', group: 'Payslip' },
];

/** A field or row ready to print. */
export interface ResolvedExtra { label: string; value: string }
export interface ResolvedSection { title: string; position: ExtraPosition; text: string | null; items: ResolvedExtra[] }

/** The stored extras of a template, tolerant of anything malformed. */
export function extrasOf(template: any): TemplateExtras {
  const raw = template?.showFields?.[EXTRAS_KEY];
  const fields = Array.isArray(raw?.fields) ? raw.fields : [];
  const sections = Array.isArray(raw?.sections) ? raw.sections : [];
  return { fields, sections };
}

const date = (d: any) => {
  if (!d) return null;
  const x = new Date(d);
  return Number.isNaN(x.getTime()) ? null : x.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
};
const human = (s: any) => (s ? String(s).replace(/_/g, ' ').toLowerCase().replace(/^\w/, c => c.toUpperCase()) : null);
const num = (v: any) => (v == null ? null : String(Number(v)));

function attribute(key: string, e: any, p: any): string | null {
  switch (key) {
    case 'firstName': return e?.firstName ?? (p?.user?.name ? String(p.user.name).split(' ')[0] : null);
    case 'phone': return e?.phone ?? null;
    case 'personalEmail': return e?.personalEmail ?? null;
    case 'dateOfBirth': return date(e?.dateOfBirth);
    case 'gender': return human(e?.gender);
    case 'bloodGroup': return e?.bloodGroup ?? null;
    case 'maritalStatus': return human(e?.maritalStatus);
    case 'employmentType': return human(e?.employmentType);
    case 'workMode': return human(e?.workMode);
    case 'manager': return e?.manager?.displayName ?? null;
    case 'probationEndDate': return date(e?.probationEndDate);
    case 'confirmationDate': return date(e?.confirmationDate);
    case 'address': return e ? [e.addressLine1, e.addressLine2, e.city, e.state, e.postalCode, e.country].filter(Boolean).join(', ') || null : null;
    case 'bankAccountName': return e?.bankAccountName ?? null;
    case 'periodStart': return date(p?.periodStart);
    case 'periodEnd': return date(p?.periodEnd);
    case 'paidOn': return p?.status === 'PAID' ? date(p?.paidAt) : null;
    case 'workingDays': return p?.paidDays != null ? num(p.workingDays) : null;
    case 'paidDays': return num(p?.paidDays);
    case 'presentDays': return p?.paidDays != null ? num(p.presentDays) : null;
    case 'leaveDays': return p?.paidDays != null ? num(p.leaveDays) : null;
    case 'lopDays': return p?.paidDays != null ? num(p.lopDays) : null;
    case 'overtimeHours': return p?.paidDays != null ? num(p.overtimeHours) : null;
    default: return null;
  }
}

/**
 * Fills in each field for one payslip. Empty values are dropped, the same way
 * a built-in field with nothing to show does not print. On a sample preview
 * (no real employee) a per-employee field shows a placeholder instead, so
 * HR can see where it will go.
 */
function resolveItem(item: ExtraItem, e: any, p: any, sample: boolean): ResolvedExtra | null {
  const label = String(item?.label ?? '').trim();
  if (!label) return null;
  let value: string | null = null;
  if (item.source === 'TEXT') value = item.value ?? null;
  else if (item.source === 'EMPLOYEE') value = item.attr ? attribute(item.attr, e, p) : null;
  else if (item.source === 'PER_EMPLOYEE') {
    value = p?.userId ? item.values?.[p.userId] ?? null : null;
    if (!value && sample) value = '(filled in per employee)';
  }
  value = value == null ? null : String(value).trim();
  return value ? { label, value } : null;
}

export function resolveExtras(template: any, employee: any, payslip: any, sample = false): { fields: ResolvedExtra[]; sections: ResolvedSection[] } {
  const { fields, sections } = extrasOf(template);
  const r = (i: ExtraItem) => resolveItem(i, employee, payslip, sample);
  return {
    fields: fields.map(r).filter((x): x is ResolvedExtra => !!x),
    sections: sections
      .map(s => ({
        title: String(s?.title ?? '').trim(),
        position: (['AFTER_DETAILS', 'AFTER_TABLES', 'BEFORE_SIGNATURE'].includes(s?.position) ? s.position : 'BEFORE_SIGNATURE') as ExtraPosition,
        text: s?.text ? String(s.text).trim() || null : null,
        items: (Array.isArray(s?.items) ? s.items : []).map(r).filter((x: ResolvedExtra | null): x is ResolvedExtra => !!x),
      }))
      .filter(s => s.title && (s.text || s.items.length)),
  };
}

// ─── Drawing, shared by the layouts ─────────────────────────────────────────

const esc = (s: any) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

/** HTML for the sections at one position. */
export function sectionsHtml(sections: ResolvedSection[], position: ExtraPosition): string {
  const list = sections.filter(s => s.position === position);
  if (!list.length) return '';
  return list.map(s => `<div class="xsec">
      <div class="xsec-t">${esc(s.title)}</div>
      ${s.text ? `<div class="xsec-text">${esc(s.text)}</div>` : ''}
      ${s.items.length ? `<div class="xsec-items">${s.items.map(i => `<div class="xsec-row"><span class="xsec-k">${esc(i.label)}</span><span class="xsec-v">${esc(i.value)}</span></div>`).join('')}</div>` : ''}
    </div>`).join('');
}

/** The CSS for sectionsHtml(), given the layout's colours. */
export function sectionsCss(o: { title: string; border: string; label: string; value: string; fontSize: number; pad: string }): string {
  return `
    .xsec{margin:${o.pad};border:1px solid ${o.border};border-radius:8px;padding:10px 14px;page-break-inside:avoid}
    .xsec-t{font-size:${o.fontSize - 1.5}px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:${o.title};margin-bottom:6px}
    .xsec-text{white-space:pre-line;color:${o.label};font-size:${o.fontSize - 0.5}px;margin-bottom:4px}
    .xsec-items{display:grid;grid-template-columns:1fr 1fr;gap:2px 24px}
    .xsec-row{display:flex;gap:10px;align-items:baseline;padding:3px 0}
    .xsec-k{flex:0 0 112px;color:${o.label}}
    .xsec-v{font-weight:700;color:${o.value};overflow-wrap:anywhere}
    @media (max-width:620px){.xsec-items{grid-template-columns:1fr}}`;
}

/**
 * Draws the sections at one position into a PDFKit page, starting at `y`,
 * and returns the y below them. Starts a new page when a section would not
 * fit.
 */
export function drawSectionsPdf(pdf: PDFKit.PDFDocument, sections: ResolvedSection[], position: ExtraPosition, at: {
  y: number; left: number; width: number; fontSize: number; title: string; border: string; label: string; value: string;
  reg: string; bold: string; after?: number;
}): number {
  const list = sections.filter(s => s.position === position);
  let y = at.y;
  const bottom = pdf.page.height - pdf.page.margins.bottom;
  const fs = at.fontSize;
  const inner = at.width - 24;
  const colW = (inner - 18) / 2;
  for (const s of list) {
    // Height first, so the box can be drawn behind the text.
    let h = 10 + fs + 6;
    if (s.text) h += pdf.font(at.reg).fontSize(fs).heightOfString(s.text, { width: inner }) + 4;
    const rowH = (i: ResolvedExtra) => Math.max(
      pdf.font(at.reg).fontSize(fs).heightOfString(i.label, { width: 88 }),
      pdf.font(at.bold).fontSize(fs).heightOfString(i.value, { width: colW - 94 }),
    ) + 4;
    const pairs: ResolvedExtra[][] = [];
    for (let i = 0; i < s.items.length; i += 2) pairs.push(s.items.slice(i, i + 2));
    for (const pr of pairs) h += Math.max(...pr.map(rowH));
    h += 8;
    if (y + h > bottom) { pdf.addPage(); y = pdf.page.margins.top; }
    pdf.save().lineWidth(0.6).strokeColor(at.border).roundedRect(at.left, y, at.width, h, 5).stroke().restore();
    let cy = y + 10;
    pdf.font(at.bold).fontSize(fs - 1).fillColor(at.title).text(s.title.toUpperCase(), at.left + 12, cy, { width: inner, characterSpacing: 0.4 });
    cy += fs + 6;
    if (s.text) {
      pdf.font(at.reg).fontSize(fs).fillColor(at.label).text(s.text, at.left + 12, cy, { width: inner });
      cy = pdf.y + 4;
    }
    for (const pr of pairs) {
      const rh = Math.max(...pr.map(rowH));
      pr.forEach((it, k) => {
        const x = at.left + 12 + k * (colW + 18);
        pdf.font(at.reg).fontSize(fs).fillColor(at.label).text(it.label, x, cy, { width: 88 });
        pdf.font(at.bold).fontSize(fs).fillColor(at.value).text(it.value, x + 94, cy, { width: colW - 94 });
      });
      cy += rh;
    }
    y += h + (at.after ?? 10);
  }
  return y;
}
