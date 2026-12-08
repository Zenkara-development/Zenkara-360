/**
 * Two payslip designs modelled on the layouts offices commonly send out.
 * Only the structure is taken from those samples; every value comes from the payslip.
 *
 *   GRID     "Clean grid": a large PAYSLIP + month title, the company on the
 *            left and the logo on the right. Employee details sit in a
 *            four-column grid with hairlines, then a salary-details (days)
 *            row. Earnings are on the left and deductions/contributions on
 *            the right, with a grey net-pay band and the net in words.
 *   CLASSIC  "Classic boxed": a centred serif letterhead and a "Payslip for
 *            the month of …" title. Details sit in a bordered four-column
 *            box, earnings and deductions in one ruled table, and net pay in
 *            words. Grey-banded attendance and employer-contribution tables
 *            follow, then remarks and a print date.
 *
 * As with utils/payslipStandard.ts, this module imports only the document
 * *type* from payslipRender (plus the extras helpers), so the dependency
 * stays one-way. The HTML and PDF versions draw the same blocks in the same order.
 */

import type { PayslipDoc } from './payslipRender';
import { drawLogo } from './payslipLogo';
import { sectionsHtml, sectionsCss, drawSectionsPdf, type ExtraPosition } from './payslipExtras';

// ─── Shared helpers ─────────────────────────────────────────────────────────

const esc = (s: any) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
function fmtDate(d: any): string {
  return new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}
/** Plain figures ("22,089.00"); the currency is stated once on the page. */
function num(v: number, locale: string): string {
  try { return new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v || 0); }
  catch { return Number(v || 0).toFixed(2); }
}
const dayNum = (v: number) => (Number.isInteger(v) ? String(v) : Number(v).toFixed(1));
const isRange = (doc: PayslipDoc) => doc.payslip.periodLabel.includes('–');

type KV = [string, string];
/** The employee details the template has switched on, in print order. */
function employeeDetails(doc: PayslipDoc, opts: { withName: boolean }): KV[] {
  const { fields: F, employee: E } = doc;
  const out: (KV | null | false)[] = [
    opts.withName && ['Name', E.name],
    F.employeeCode && ['Employee Number', E.code ?? ''],
    F.joiningDate && ['Date Joined', E.joiningDate ? fmtDate(E.joiningDate) : ''],
    F.department && ['Department', E.department ?? ''],
    F.designation && ['Designation', E.designation ?? ''],
    F.location && ['Location', E.location ?? ''],
    F.costCenter && ['Cost Centre', E.costCenter ?? ''],
    F.email && ['E-mail', E.email ?? ''],
    F.bankDetails && ['Payment Mode', E.bankName || E.bankAccountMasked ? 'Bank Transfer' : ''],
    F.bankDetails && ['Bank', E.bankName ?? ''],
    F.bankDetails && ['Bank IFSC', E.bankIfsc ?? ''],
    F.bankDetails && ['Bank Account', E.bankAccountMasked ?? ''],
    F.statutoryIds && ['PAN Number', E.pan ?? ''],
    F.statutoryIds && ['UAN', E.uan ?? ''],
    F.statutoryIds && ['ESI Number', E.esi ?? ''],
    F.ctc && doc.totals.ctcAnnual != null && ['Annual CTC', num(doc.totals.ctcAnnual, doc.locale)],
    ...doc.extraFields.map(x => [x.label, x.value] as KV),
  ];
  return out.filter((x): x is KV => !!x && !!x[1]);
}
function daysDetails(doc: PayslipDoc): KV[] {
  const d = doc.days;
  if (!doc.fields.daysSummary || !d) return [];
  const out: KV[] = [
    ['Actual Payable Days', dayNum(d.paid)],
    ['Total Working Days', dayNum(d.working)],
    ['Loss Of Pay Days', dayNum(d.lop)],
    ['Leave Days', dayNum(d.leave)],
  ];
  if (d.overtimeHours) out.push(['Overtime Hours', dayNum(d.overtimeHours)]);
  return out;
}
const earningLines = (doc: PayslipDoc) => doc.earnings.concat(doc.reimbursements);
const grossTotal = (doc: PayslipDoc) => doc.totals.earnings + doc.totals.reimbursements;
const defaultFooter = 'This is a computer generated payslip and does not require a signature.';
const htmlShell = (doc: PayslipDoc, css: string, body: string, embed?: boolean) => embed
  ? `<style>${css}</style>${body}`
  : `<!doctype html><html><head><meta charset="utf-8"><title>${esc(doc.payslip.number)}</title><style>body{margin:0;padding:24px;background:#f3f4f6}@media print{body{padding:0;background:#fff}}${css}</style></head><body>${body}</body></html>`;

// ═══ GRID ══════════════════════════════════════════════════════════════════

const G_INK = '#111111', G_TEXT = '#222222', G_MUTED = '#8A8F98', G_RULE = '#1F1F1F', G_HAIR = '#E3E5E8', G_BAND = '#F5F6F8';

export function renderGridPayslipHtml(doc: PayslipDoc, opts: { embed?: boolean } = {}): string {
  const { fields: F, brand: B, company: C } = doc;
  const fm = (v: number) => num(v, doc.locale);
  const lineRows = (lines: { name: string; amount: number; basis?: string | null }[]) => lines.map(l =>
    `<tr><td>${esc(l.name)}${F.lineBasis && l.basis ? `<div class="basis">${esc(l.basis)}</div>` : ''}</td><td class="a">${fm(l.amount)}</td></tr>`).join('');
  const block = (title: string, lines: { name: string; amount: number; basis?: string | null }[], totalLabel: string, total: number, note?: string) =>
    `<table class="ln"><tr><th colspan="2">${esc(title)}</th></tr>${lines.length ? lineRows(lines) : '<tr><td class="none">None</td><td></td></tr>'}<tr class="t"><td>${esc(totalLabel)}</td><td class="a">${fm(total)}</td></tr></table>${note ? `<div class="sub">${esc(note)}</div>` : ''}`;
  const xs = (pos: ExtraPosition) => sectionsHtml(doc.extraSections, pos);
  const details = employeeDetails(doc, { withName: false });
  const days = daysDetails(doc);
  const showEmployer = F.employerContributions && doc.employerContributions.length > 0;
  const paid = doc.payslip.status === 'PAID';
  const period = isRange(doc) ? doc.payslip.periodLabel : doc.payslip.periodLabel.toUpperCase();

  const css = `
    .pg{font-family:Arial,Helvetica,sans-serif;color:${G_TEXT};background:#fff;max-width:760px;margin:0 auto;padding:36px 40px 32px;font-size:12px;line-height:1.4}
    .pg *{box-sizing:border-box}
    .top{display:flex;justify-content:space-between;align-items:flex-start;gap:24px}
    .ttl{font-size:26px;color:${G_INK};letter-spacing:-.01em}.ttl b{font-weight:800}.ttl span{font-weight:400;color:#555}
    .co{margin-top:14px;font-size:11.5px;text-transform:uppercase;color:${G_INK}}
    .addr{margin-top:6px;font-size:11px;white-space:pre-line;text-transform:uppercase;color:#333}
    .logo{max-height:56px;max-width:220px;object-fit:contain}
    .hnote{margin-top:8px;font-size:11px;color:#555}
    .emp{margin-top:34px;font-weight:700;font-size:13px;text-transform:uppercase;color:${G_INK};padding-bottom:8px;border-bottom:1px solid ${G_RULE}}
    .g4{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));column-gap:16px}
    .g4 .c{padding:12px 0 10px;border-bottom:1px solid ${G_HAIR};min-width:0}
    .g4 .k{font-size:10.5px;color:${G_MUTED}}
    .g4 .v{font-size:13px;color:${G_INK};margin-top:2px;overflow-wrap:anywhere}
    .g4.end{border-bottom:1px solid ${G_RULE}}
    .g4.end .c{border-bottom:0}
    .g4 .c.rowend{border-bottom:1px solid ${G_HAIR}}
    .sd{margin-top:34px;font-size:13px;color:${G_INK};padding-bottom:8px;border-bottom:1px solid ${G_RULE}}
    .two{display:flex;margin-top:22px;align-items:center}
    .two .l{flex:1 1 0;padding-right:16px;min-width:0}
    .two .r{flex:1 1 0;padding-left:22px;border-left:1px solid ${G_HAIR};min-width:0}
    table.ln{width:100%;border-collapse:collapse;margin:4px 0 10px}
    .ln th{text-align:left;font-size:12.5px;font-weight:700;color:${G_INK};padding:6px 0 6px;text-transform:uppercase}
    .ln td{padding:3px 0;font-size:13px;color:${G_INK};vertical-align:top}
    .ln td.a{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;padding-left:10px}
    .ln tr.t td{font-weight:700;padding-top:4px}
    .ln .none{color:${G_MUTED}}
    .ln .basis{font-size:10px;color:${G_MUTED}}
    .sub{font-size:10.5px;color:${G_MUTED};margin:-6px 0 10px}
    .net{background:${G_BAND};margin-top:24px;padding:14px 16px}
    .net .row{display:flex;justify-content:space-between;align-items:center;gap:24px;padding:6px 0}
    .net .row .k{font-size:13px;color:${G_INK}}
    .net .row .v{font-size:13px;color:${G_INK};text-align:right;font-variant-numeric:tabular-nums}
    .net .row .w{font-weight:700;max-width:58%;text-align:right}
    .note{margin-top:12px;font-size:12px}.note b{font-weight:700}.note i b{font-weight:700}
    .foot{margin-top:28px;font-size:10.5px;font-style:italic;white-space:pre-line}
    .sig{display:flex;justify-content:space-between;align-items:flex-end;margin-top:30px}
    .sig .box{text-align:center;min-width:180px;margin-left:auto}
    .sig img{height:36px;display:block;margin:0 auto 4px}
    .sig .ln2{border-top:1px solid #999;margin-bottom:5px}
    .stamp{border:2px solid #16A34A;color:#16A34A;border-radius:6px;padding:4px 14px;font-weight:800;letter-spacing:.14em;transform:rotate(-8deg)}
    @media (max-width:620px){.pg{padding:22px 16px}.g4{grid-template-columns:repeat(2,minmax(0,1fr))}.two{flex-direction:column;align-items:stretch}.two .r{border-left:0;padding-left:0;border-top:1px solid ${G_HAIR};padding-top:10px}.two .l{padding-right:0}.top{flex-direction:column-reverse}}
    @media print{.pg{max-width:none;padding:0} @page{margin:14mm}}
    ${sectionsCss({ title: G_INK, border: G_HAIR, label: G_MUTED, value: G_INK, fontSize: 12, pad: '18px 0 0' })}`;

  // The final row of the grid gets the strong closing rule; the rows above it hairlines.
  const grid = (items: KV[]) => {
    if (!items.length) return '';
    const lastRowStart = Math.floor((items.length - 1) / 4) * 4;
    return `<div class="g4 end">${items.map(([k, v], i) => `<div class="c${i < lastRowStart ? ' rowend' : ''}"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div></div>`).join('')}</div>`;
  };

  const right = block('Deductions', doc.deductions, 'Total Deductions (B)', doc.totals.deductions)
    + (showEmployer ? block('Employer Contributions', doc.employerContributions, 'Total Contributions', doc.totals.employer, 'Paid by the employer — not deducted from your salary.') : '');
  const stamp = F.paidStamp && paid ? '<div class="stamp">PAID</div>' : '<span></span>';
  const sig = B.showSignature
    ? `<div class="sig">${stamp}<div class="box">${B.signatureUrl ? `<img src="${esc(B.signatureUrl)}" alt="">` : ''}<div class="ln2"></div>${B.signatoryName ? `<b>${esc(B.signatoryName)}</b><br>` : ''}${esc(B.signatureLabel)}</div></div>`
    : (F.paidStamp && paid ? `<div class="sig">${stamp}</div>` : '');
  const foot = B.footerNote || (B.showSignature ? '' : `* ${defaultFooter}`);

  const body = `<div class="pg">
    <div class="top">
      <div>
        <div class="ttl"><b>${esc(B.title.toUpperCase())}</b> <span>${esc(period)}</span></div>
        <div class="co">${esc(C.name)}</div>
        ${C.address ? `<div class="addr">${esc(C.address)}</div>` : ''}
        ${B.headerNote ? `<div class="hnote">${esc(B.headerNote)}</div>` : ''}
      </div>
      ${C.logoUrl ? `<img class="logo" src="${esc(C.logoUrl)}" alt="">` : ''}
    </div>
    <div class="emp">${esc(doc.employee.name)}</div>
    ${grid(details)}
    ${xs('AFTER_DETAILS')}
    ${days.length ? `<div class="sd">SALARY DETAILS</div>${grid(days)}` : ''}
    <div class="two">
      <div class="l">${block('Earnings', earningLines(doc), 'Total Earnings (A)', grossTotal(doc))}</div>
      <div class="r">${right}</div>
    </div>
    ${xs('AFTER_TABLES')}
    <div class="net">
      <div class="row"><span class="k">Net Salary Payable ( A - B )</span><span class="v">${fm(doc.totals.net)}</span></div>
      ${F.amountInWords ? `<div class="row"><span class="k">Net Salary in words</span><span class="v w">${esc(doc.netInWords)}</span></div>` : ''}
    </div>
    <div class="note"><b>**Note :</b> &nbsp;<i>All amounts displayed in this payslip are in <b>${esc(doc.currency)}</b></i></div>
    ${xs('BEFORE_SIGNATURE')}
    ${sig}
    ${foot ? `<div class="foot">${esc(foot)}</div>` : ''}
  </div>`;
  return htmlShell(doc, css, body, opts.embed);
}

export function drawGridPayslip(pdf: PDFKit.PDFDocument, doc: PayslipDoc) {
  const { fields: F, brand: B, company: C } = doc;
  const fm = (v: number) => num(v, doc.locale);
  const left = pdf.page.margins.left, right = pdf.page.width - pdf.page.margins.right, width = right - left;
  const bottom = pdf.page.height - pdf.page.margins.bottom;
  const reg = 'Helvetica', bold = 'Helvetica-Bold', ital = 'Helvetica-Oblique', boldItal = 'Helvetica-BoldOblique';
  let y = pdf.page.margins.top;
  const need = (h: number) => { if (y + h > bottom) { pdf.addPage(); y = pdf.page.margins.top; return true; } return false; };
  const rule = (color: string, w: number) => pdf.save().lineWidth(w).strokeColor(color).moveTo(left, y).lineTo(right, y).stroke().restore();

  // ── Title, company, address; the logo top right ──
  drawLogo(pdf, C.logoImage, right - 170, y - 2, 170, 46, 'right');
  const title = B.title.toUpperCase();
  pdf.font(bold).fontSize(20).fillColor(G_INK).text(title, left, y, { lineBreak: false });
  const tw = pdf.widthOfString(title);
  const period = isRange(doc) ? doc.payslip.periodLabel : doc.payslip.periodLabel.toUpperCase();
  pdf.font(reg).fontSize(20).fillColor('#555555').text(period, left + tw + 6, y, { width: width * 0.62 - tw, lineBreak: false });
  y += 32;
  pdf.font(reg).fontSize(8.5).fillColor(G_INK).text(C.name.toUpperCase(), left, y, { width: width * 0.62 });
  y = pdf.y + 4;
  if (C.address) { pdf.font(reg).fontSize(8).fillColor('#333333').text(C.address.toUpperCase(), left, y, { width: width * 0.62, lineGap: 1.5 }); y = pdf.y; }
  if (B.headerNote) { pdf.font(reg).fontSize(8).fillColor('#555555').text(B.headerNote, left, y + 4, { width: width * 0.62 }); y = pdf.y; }
  y += 20;

  // ── Employee name + four-column grid ──
  pdf.font(bold).fontSize(9.5).fillColor(G_INK).text(doc.employee.name.toUpperCase(), left, y, { width });
  y = pdf.y + 6;
  rule(G_RULE, 0.8);
  const grid = (items: KV[]) => {
    if (!items.length) return;
    const colW = width / 4;
    for (let r = 0; r * 4 < items.length; r++) {
      const row = items.slice(r * 4, r * 4 + 4);
      // Each row is as tall as its tallest value.
      const hs = row.map(([, v]) => pdf.font(reg).fontSize(9.5).heightOfString(v, { width: colW - 10 }));
      const h = 29 + Math.max(0, Math.max(...hs) - 11);
      need(h + 2);
      row.forEach(([k, v], i) => {
        const x = left + i * colW;
        pdf.font(reg).fontSize(7.5).fillColor(G_MUTED).text(k, x, y + 8, { width: colW - 10, lineBreak: false, ellipsis: true });
        pdf.font(reg).fontSize(9.5).fillColor(G_INK).text(v, x, y + 18, { width: colW - 10 });
      });
      y += h;
      const last = (r + 1) * 4 >= items.length;
      rule(last ? G_RULE : G_HAIR, last ? 0.8 : 0.5);
    }
  };
  grid(employeeDetails(doc, { withName: false }));
  y += 10;
  const sectionStyle = { left, width, fontSize: 8.5, title: G_INK, border: G_HAIR, label: G_MUTED, value: G_INK, reg, bold, after: 12 };
  y = drawSectionsPdf(pdf, doc.extraSections, 'AFTER_DETAILS', { ...sectionStyle, y });

  // ── Salary details (days) ──
  const days = daysDetails(doc);
  if (days.length) {
    need(60);
    y += 4;
    pdf.font(reg).fontSize(9.5).fillColor(G_INK).text('SALARY DETAILS', left, y);
    y = pdf.y + 5;
    rule(G_RULE, 0.8);
    grid(days);
    y += 4;
  }

  // ── Earnings (left, centred against the right) | deductions + contributions (right) ──
  type Row = { kind: 'head' | 'line' | 'total' | 'note' | 'gap'; text?: string; amount?: string; basis?: string | null };
  const section = (head: string, lines: { name: string; amount: number; basis?: string | null }[], totalLabel: string, total: number): Row[] => [
    { kind: 'head', text: head.toUpperCase() },
    ...(lines.length ? lines.map(l => ({ kind: 'line' as const, text: l.name, amount: fm(l.amount), basis: l.basis })) : [{ kind: 'line' as const, text: 'None', amount: '' }]),
    { kind: 'total', text: totalLabel, amount: fm(total) },
  ];
  const L = section('Earnings', earningLines(doc), 'Total Earnings (A)', grossTotal(doc));
  const R: Row[] = section('Deductions', doc.deductions, 'Total Deductions (B)', doc.totals.deductions);
  if (F.employerContributions && doc.employerContributions.length) {
    R.push({ kind: 'gap' }, ...section('Employer Contributions', doc.employerContributions, 'Total Contributions', doc.totals.employer),
      { kind: 'note', text: 'Paid by the employer - not deducted from your salary.' });
  }
  const pad = Math.max(0, Math.floor((R.length - L.length) / 2));
  const Lp: (Row | null)[] = [...Array(pad).fill(null), ...L];
  const half = width / 2;
  const cols = [{ x: left + 2, w: half - 20, rows: Lp }, { x: left + half + 14, w: half - 18, rows: R as (Row | null)[] }];
  const rowH = (r: Row | null) => !r ? 15 : r.kind === 'head' ? 20 : r.kind === 'gap' ? 8 : r.kind === 'note' ? 12 : (F.lineBasis && r.basis ? 22 : 15);
  y += 14;
  let blockTop = y;
  const n = Math.max(Lp.length, R.length);
  for (let i = 0; i < n; i++) {
    const h = Math.max(rowH(Lp[i] ?? null), rowH(R[i] ?? null));
    if (need(h)) blockTop = y;
    cols.forEach(c => {
      const r = c.rows[i];
      if (!r || r.kind === 'gap') return;
      if (r.kind === 'head') { pdf.font(bold).fontSize(9).fillColor(G_INK).text(r.text!, c.x, y + 7, { width: c.w }); return; }
      if (r.kind === 'note') { pdf.font(reg).fontSize(7).fillColor(G_MUTED).text(r.text!, c.x, y + 1, { width: c.w }); return; }
      const f = r.kind === 'total' ? bold : reg;
      pdf.font(f).fontSize(9).fillColor(G_INK).text(r.text!, c.x, y + 3, { width: c.w * 0.66 });
      if (F.lineBasis && r.basis) pdf.font(reg).fontSize(6.5).fillColor(G_MUTED).text(r.basis, c.x, y + 13, { width: c.w * 0.66 });
      if (r.amount) pdf.font(f).fontSize(9).fillColor(G_INK).text(r.amount, c.x, y + 3, { width: c.w, align: 'right' });
    });
    y += h;
  }
  pdf.save().lineWidth(0.5).strokeColor(G_HAIR).moveTo(left + half, blockTop).lineTo(left + half, y + 4).stroke().restore();
  y += 14;
  y = drawSectionsPdf(pdf, doc.extraSections, 'AFTER_TABLES', { ...sectionStyle, y });

  // ── Net band ──
  const wordsW = width * 0.55;
  const wordsH = F.amountInWords ? pdf.font(bold).fontSize(8.5).heightOfString(doc.netInWords, { width: wordsW }) : 0;
  const bandH = 34 + (F.amountInWords ? Math.max(14, wordsH) + 10 : 0);
  need(bandH + 30);
  pdf.save().fillColor(G_BAND).rect(left, y, width, bandH).fill().restore();
  pdf.font(reg).fontSize(9).fillColor(G_INK).text('Net Salary Payable ( A - B )', left + 12, y + 13);
  pdf.font(reg).fontSize(9).fillColor(G_INK).text(fm(doc.totals.net), left, y + 13, { width: width - 12, align: 'right' });
  if (F.amountInWords) {
    pdf.font(reg).fontSize(9).fillColor(G_INK).text('Net Salary in words', left + 12, y + 40);
    pdf.font(bold).fontSize(8.5).fillColor(G_INK).text(doc.netInWords, right - 12 - wordsW, y + 40, { width: wordsW, align: 'right' });
  }
  y += bandH + 10;
  pdf.font(bold).fontSize(8.5).fillColor(G_INK).text('**Note :  ', left + 2, y, { continued: true })
    .font(ital).text('All amounts displayed in this payslip are in ', { continued: true })
    .font(boldItal).text(doc.currency);
  y = pdf.y + 14;
  y = drawSectionsPdf(pdf, doc.extraSections, 'BEFORE_SIGNATURE', { ...sectionStyle, y });

  // ── Stamp / signature / footer ──
  const paid = doc.payslip.status === 'PAID';
  if (B.showSignature || (F.paidStamp && paid)) {
    need(48);
    if (F.paidStamp && paid) {
      const sw = 70, sh = 22;
      pdf.save().rotate(-8, { origin: [left + sw / 2, y + 12 + sh / 2] }).lineWidth(1.6).strokeColor('#16A34A').roundedRect(left, y + 12, sw, sh, 4).stroke()
        .font(bold).fontSize(11).fillColor('#16A34A').text('PAID', left, y + 18, { width: sw, align: 'center', characterSpacing: 2.5 }).restore();
    }
    if (B.showSignature) {
      const sw = 150, sx = right - sw, sy = y + 24;
      pdf.save().lineWidth(0.6).strokeColor('#999999').moveTo(sx, sy).lineTo(right, sy).stroke().restore();
      if (B.signatoryName) pdf.font(bold).fontSize(8.5).fillColor(G_INK).text(B.signatoryName, sx, sy + 4, { width: sw, align: 'center' });
      pdf.font(reg).fontSize(8).fillColor('#444444').text(B.signatureLabel, sx, B.signatoryName ? pdf.y + 1 : sy + 4, { width: sw, align: 'center' });
    }
    y += 50;
  }
  const foot = B.footerNote || (B.showSignature ? '' : `* ${defaultFooter}`);
  if (foot) { need(20); pdf.font(ital).fontSize(7.5).fillColor(G_INK).text(foot, left + 2, y + 6, { width }); }
}

// ═══ CLASSIC ═══════════════════════════════════════════════════════════════

const K_INK = '#000000', K_LINE = '#666666', K_SOFT = '#999999', K_BAND = '#C8C8C8', K_MUTED = '#808080';

function classicSplit(doc: PayslipDoc): { l: KV[]; r: KV[] } {
  const { fields: F, employee: E } = doc;
  const d = doc.days;
  const l: (KV | false)[] = [
    ['Name:', E.name],
    F.joiningDate && ['Joining Date:', E.joiningDate ? fmtDate(E.joiningDate) : ''],
    F.designation && ['Designation:', E.designation ?? ''],
    F.department && ['Department:', E.department ?? ''],
    F.location && ['Location:', E.location ?? ''],
    F.costCenter && ['Cost Centre:', E.costCenter ?? ''],
    F.daysSummary && !!d && ['Effective Work Days:', dayNum(d.paid)],
    F.daysSummary && !!d && ['LOP:', dayNum(d.lop)],
  ];
  const r: (KV | false)[] = [
    F.employeeCode && ['Employee No:', E.code ?? ''],
    F.bankDetails && ['Bank Name:', E.bankName ?? ''],
    F.bankDetails && ['Bank Account No:', E.bankAccountMasked ?? ''],
    F.bankDetails && ['IFSC:', E.bankIfsc ?? ''],
    F.statutoryIds && ['PAN Number:', E.pan ?? ''],
    F.statutoryIds && ['PF UAN:', E.uan ?? ''],
    F.statutoryIds && ['ESI No:', E.esi ?? ''],
    F.email && ['E-mail:', E.email ?? ''],
    F.ctc && doc.totals.ctcAnnual != null && ['Annual CTC:', num(doc.totals.ctcAnnual, doc.locale)],
    ...doc.extraFields.map(x => [`${x.label}:`, x.value] as KV),
  ];
  return { l: l.filter((x): x is KV => !!x && !!x[1]), r: r.filter((x): x is KV => !!x && !!x[1]) };
}
const classicTitle = (doc: PayslipDoc) => `${doc.brand.title} for the ${isRange(doc) ? 'period' : 'month of'} ${isRange(doc) ? doc.payslip.periodLabel : doc.payslip.periodLabel.replace(/ (\d{4})$/, ' - $1')}`;
function classicAttendance(doc: PayslipDoc): KV[] {
  const d = doc.days;
  if (!doc.fields.daysSummary || !d) return [];
  return [['Working Days', dayNum(d.working)], ['Paid Days', dayNum(d.paid)], ['Present', dayNum(d.present)], ['Leave', dayNum(d.leave)], ['LOP', dayNum(d.lop)], ['Overtime (h)', dayNum(d.overtimeHours)]];
}

export function renderClassicPayslipHtml(doc: PayslipDoc, opts: { embed?: boolean } = {}): string {
  const { fields: F, brand: B, company: C } = doc;
  const fm = (v: number) => num(v, doc.locale);
  const { l, r } = classicSplit(doc);
  const xs = (pos: ExtraPosition) => sectionsHtml(doc.extraSections, pos);
  const rows = Math.max(l.length, r.length);
  const detailRows = Array.from({ length: rows }, (_, i) =>
    `<tr><td class="k">${esc(l[i]?.[0] ?? '')}</td><td>${esc(l[i]?.[1] ?? '')}</td><td class="k">${esc(r[i]?.[0] ?? '')}</td><td>${esc(r[i]?.[1] ?? '')}</td></tr>`).join('');
  const earn = earningLines(doc), ded = doc.deductions;
  const n = Math.max(earn.length, ded.length, 1);
  const basis = (b?: string | null) => (F.lineBasis && b ? `<div class="basis">${esc(b)}</div>` : '');
  const lineRows = Array.from({ length: n }, (_, i) => {
    const e = earn[i], d = ded[i];
    return `<tr><td>${e ? esc(e.name) + basis(e.basis) : ''}</td><td class="a sep">${e ? fm(e.amount) : ''}</td><td>${d ? esc(d.name) + basis(d.basis) : ''}</td><td class="a">${d ? fm(d.amount) : ''}</td></tr>`;
  }).join('');
  const att = classicAttendance(doc);
  const showEmployer = F.employerContributions && doc.employerContributions.length > 0;
  const paid = doc.payslip.status === 'PAID';
  const remarks = B.footerNote || defaultFooter;

  const css = `
    .ck{font-family:'Times New Roman',Times,Georgia,serif;color:${K_INK};background:#fff;max-width:760px;margin:0 auto;padding:30px 28px 26px;font-size:12.5px;line-height:1.3}
    .ck *{box-sizing:border-box}
    .hd{display:grid;grid-template-columns:110px 1fr 110px;align-items:center}
    .hd img{max-width:100px;max-height:70px;object-fit:contain}
    .hd .mid{text-align:center}
    .hd .co{font-size:19px;font-weight:700}
    .hd .ad{font-size:10.5px;white-space:pre-line;margin-top:2px}
    .ttl{text-align:center;font-weight:700;font-size:16px;margin:16px 0 14px}
    .hnote{text-align:center;font-size:11px;margin:-8px 0 12px}
    table{border-collapse:collapse;width:100%}
    .det{border:1px solid ${K_LINE}}
    .det td{padding:2px 6px;vertical-align:top;overflow-wrap:anywhere}
    .det td.k{width:22%}
    .det td:nth-child(2){width:28%}
    .lines{border:1px solid ${K_LINE};border-bottom:0;margin-top:12px;table-layout:fixed}
    .lines th{text-align:left;padding:6px;border-bottom:1px solid ${K_LINE}}
    .lines th.a,.lines td.a{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
    .lines td{padding:5px 6px;vertical-align:top}
    .lines .sep{border-right:1px solid ${K_LINE}}
    .lines tr.t td{font-weight:700;border-top:1px solid ${K_LINE};border-bottom:1px solid ${K_LINE}}
    .lines .basis{font-size:10px;color:${K_MUTED}}
    .netb{border:1px solid ${K_LINE};border-top:0;padding:8px 8px 6px}
    .netb .np b{margin-left:14px}
    .netb .w{margin-top:8px}
    .band{background:${K_BAND};text-align:center;font-weight:700;padding:3px;border:1px solid ${K_LINE};border-top:0}
    .grid{border:1px solid ${K_LINE};border-top:0;table-layout:fixed}
    .grid th,.grid td{border:1px solid ${K_LINE};padding:3px 6px;text-align:center}
    .grid td.l{text-align:left}.grid td.a{text-align:right}
    .rem{margin-top:34px;font-weight:700;padding-bottom:3px;border-bottom:1px solid ${K_SOFT}}
    .remt{text-align:center;color:${K_MUTED};font-size:11.5px;margin-top:3px;white-space:pre-line}
    .sig{display:flex;justify-content:space-between;align-items:flex-end;margin-top:30px}
    .sig .box{text-align:center;min-width:180px;margin-left:auto}
    .sig img{height:36px;display:block;margin:0 auto 4px}
    .sig .ln2{border-top:1px solid #555;margin-bottom:4px}
    .stamp{border:2px solid #16A34A;color:#16A34A;border-radius:6px;padding:4px 14px;font-weight:800;letter-spacing:.14em;transform:rotate(-8deg);font-family:Arial,sans-serif}
    .pd{margin-top:36px;font-size:12px}
    @media (max-width:620px){.ck{padding:18px 10px;font-size:11.5px}.hd{grid-template-columns:60px 1fr 0}.hd img{max-width:56px}.det tr{display:grid;grid-template-columns:42% 58%}.det td{display:block;width:auto!important}.det td:empty{display:none}.lines{font-size:11px}}
    @media print{.ck{max-width:none;padding:0} @page{margin:12mm}}
    ${sectionsCss({ title: K_INK, border: K_LINE, label: '#333333', value: K_INK, fontSize: 12, pad: '14px 0 0' })}`;

  const attTable = att.length ? `<div class="band" style="margin-top:14px;border-top:1px solid ${K_LINE}">Attendance Details</div>
    <table class="grid"><tr>${att.map(([k]) => `<th>${esc(k)}</th>`).join('')}</tr><tr>${att.map(([, v]) => `<td>${esc(v)}</td>`).join('')}</tr></table>` : '';
  const empTable = showEmployer ? `<div class="band" style="margin-top:14px;border-top:1px solid ${K_LINE}">Employer Contributions</div>
    <table class="grid"><tr><th style="text-align:left">Description</th><th style="text-align:right;width:30%">Amount</th></tr>
    ${doc.employerContributions.map(c => `<tr><td class="l">${esc(c.name)}</td><td class="a">${fm(c.amount)}</td></tr>`).join('')}
    <tr><td class="l"><b>Total</b></td><td class="a"><b>${fm(doc.totals.employer)}</b></td></tr></table>` : '';
  const stamp = F.paidStamp && paid ? '<div class="stamp">PAID</div>' : '<span></span>';
  const sig = B.showSignature
    ? `<div class="sig">${stamp}<div class="box">${B.signatureUrl ? `<img src="${esc(B.signatureUrl)}" alt="">` : ''}<div class="ln2"></div>${B.signatoryName ? `<b>${esc(B.signatoryName)}</b><br>` : ''}${esc(B.signatureLabel)}</div></div>`
    : (F.paidStamp && paid ? `<div class="sig">${stamp}</div>` : '');

  const body = `<div class="ck">
    <div class="hd">
      <div>${C.logoUrl ? `<img src="${esc(C.logoUrl)}" alt="">` : ''}</div>
      <div class="mid"><div class="co">${esc(C.name)}</div>${C.address ? `<div class="ad">${esc(C.address)}</div>` : ''}</div>
      <div></div>
    </div>
    <div class="ttl">${esc(classicTitle(doc))}</div>
    ${B.headerNote ? `<div class="hnote">${esc(B.headerNote)}</div>` : ''}
    <table class="det">${detailRows}</table>
    ${xs('AFTER_DETAILS')}
    <table class="lines">
      <colgroup><col style="width:32%"><col style="width:18%"><col style="width:32%"><col style="width:18%"></colgroup>
      <tr><th>Earnings</th><th class="a sep">Amount</th><th>Deductions</th><th class="a">Amount</th></tr>
      ${lineRows}
      <tr class="t"><td>Total Earnings</td><td class="a sep">${fm(grossTotal(doc))}</td><td>Total Deduction</td><td class="a">${fm(doc.totals.deductions)}</td></tr>
    </table>
    <div class="netb">
      <div class="np">Net Pay for the month : <b>${fm(doc.totals.net)}</b></div>
      ${F.amountInWords ? `<div class="w">(${esc(doc.netInWords)})</div>` : ''}
    </div>
    ${attTable}
    ${empTable}
    ${xs('AFTER_TABLES')}
    ${xs('BEFORE_SIGNATURE')}
    ${sig}
    <div class="rem">Remarks:</div>
    <div class="remt">${esc(remarks)}</div>
    <div class="pd">Print Date: ${esc(fmtDate(doc.payslip.generatedAt || new Date()))} &nbsp;·&nbsp; Amounts in ${esc(doc.currency)}</div>
  </div>`;
  return htmlShell(doc, css, body, opts.embed);
}

export function drawClassicPayslip(pdf: PDFKit.PDFDocument, doc: PayslipDoc) {
  const { fields: F, brand: B, company: C } = doc;
  const fm = (v: number) => num(v, doc.locale);
  const left = pdf.page.margins.left, right = pdf.page.width - pdf.page.margins.right, width = right - left;
  const bottom = pdf.page.height - pdf.page.margins.bottom;
  const reg = 'Times-Roman', bold = 'Times-Bold';
  let y = pdf.page.margins.top;
  const need = (h: number) => { if (y + h > bottom - 16) { pdf.addPage(); y = pdf.page.margins.top; return true; } return false; };
  const box = (x: number, yy: number, w: number, h: number, fill?: string) => {
    pdf.save().lineWidth(0.6).strokeColor(K_LINE);
    if (fill) pdf.fillColor(fill).rect(x, yy, w, h).fillAndStroke(); else pdf.rect(x, yy, w, h).stroke();
    pdf.restore();
  };
  const vline = (x: number, y1: number, y2: number) => pdf.save().lineWidth(0.6).strokeColor(K_LINE).moveTo(x, y1).lineTo(x, y2).stroke().restore();
  const hline = (yy: number, x1 = left, x2 = right) => pdf.save().lineWidth(0.6).strokeColor(K_LINE).moveTo(x1, yy).lineTo(x2, yy).stroke().restore();

  // ── Letterhead: logo on the left, the company centred ──
  const headTop = y;
  const logoW = drawLogo(pdf, C.logoImage, left, y - 4, 72, 52);
  pdf.font(bold).fontSize(13).fillColor(K_INK).text(C.name, left + 80, y, { width: width - 160, align: 'center' });
  y = pdf.y + 1;
  if (C.address) { pdf.font(reg).fontSize(7.5).text(C.address, left + 80, y, { width: width - 160, align: 'center' }); y = pdf.y; }
  if (logoW) y = Math.max(y, headTop + 50);
  y += 12;
  pdf.font(bold).fontSize(11).text(classicTitle(doc), left, y, { width, align: 'center' });
  y = pdf.y + 8;
  if (B.headerNote) { pdf.font(reg).fontSize(8).text(B.headerNote, left, y - 4, { width, align: 'center' }); y = pdf.y + 6; }

  // ── Details box ──
  const { l, r } = classicSplit(doc);
  const rows = Math.max(l.length, r.length);
  const cw = [width * 0.22, width * 0.28, width * 0.22, width * 0.28];
  const cx = [left, left + cw[0], left + cw[0] + cw[1], left + cw[0] + cw[1] + cw[2]];
  const top = y;
  y += 3;
  for (let i = 0; i < rows; i++) {
    const cells = [l[i]?.[0], l[i]?.[1], r[i]?.[0], r[i]?.[1]];
    const h = Math.max(11, ...cells.map((c, k) => (c ? pdf.font(reg).fontSize(8.5).heightOfString(c, { width: cw[k] - 8 }) : 0)));
    cells.forEach((c, k) => { if (c) pdf.font(reg).fontSize(8.5).fillColor(K_INK).text(c, cx[k] + 4, y, { width: cw[k] - 8 }); });
    y += h + 1;
  }
  y += 3;
  box(left, top, width, y - top);
  y += 10;
  const sectionStyle = { left, width, fontSize: 8.5, title: K_INK, border: K_LINE, label: '#333333', value: K_INK, reg, bold, after: 10 };
  y = drawSectionsPdf(pdf, doc.extraSections, 'AFTER_DETAILS', { ...sectionStyle, y });

  // ── Earnings | deductions table ──
  const tw = [width * 0.32, width * 0.18, width * 0.32, width * 0.18];
  const tx = [left, left + tw[0], left + tw[0] + tw[1], left + tw[0] + tw[1] + tw[2]];
  const earn = earningLines(doc), ded = doc.deductions;
  const n = Math.max(earn.length, ded.length, 1);
  const rowH = (i: number) => 14 + (F.lineBasis && (earn[i]?.basis || ded[i]?.basis) ? 8 : 0);
  let tTop = y;
  const head = () => {
    pdf.font(bold).fontSize(8.5).fillColor(K_INK);
    pdf.text('Earnings', tx[0] + 4, y + 4, { width: tw[0] - 8 });
    pdf.text('Amount', tx[1], y + 4, { width: tw[1] - 4, align: 'right' });
    pdf.text('Deductions', tx[2] + 4, y + 4, { width: tw[2] - 8 });
    pdf.text('Amount', tx[3], y + 4, { width: tw[3] - 4, align: 'right' });
    y += 16; hline(y);
  };
  const closeTable = () => { box(left, tTop, width, y - tTop); vline(tx[2], tTop, y); };
  need(16 + 14 * 2);
  head();
  for (let i = 0; i < n; i++) {
    const h = rowH(i);
    if (y + h > bottom - 16) { closeTable(); pdf.addPage(); y = pdf.page.margins.top; tTop = y; head(); }
    const e = earn[i], d = ded[i];
    pdf.font(reg).fontSize(8.5).fillColor(K_INK);
    if (e) {
      pdf.text(e.name, tx[0] + 4, y + 3, { width: tw[0] - 8 });
      pdf.text(fm(e.amount), tx[1], y + 3, { width: tw[1] - 4, align: 'right' });
      if (F.lineBasis && e.basis) pdf.font(reg).fontSize(6.5).fillColor(K_MUTED).text(e.basis, tx[0] + 4, y + 12, { width: tw[0] - 8 }).font(reg).fontSize(8.5).fillColor(K_INK);
    }
    if (d) {
      pdf.text(d.name, tx[2] + 4, y + 3, { width: tw[2] - 8 });
      pdf.text(fm(d.amount), tx[3], y + 3, { width: tw[3] - 4, align: 'right' });
      if (F.lineBasis && d.basis) pdf.font(reg).fontSize(6.5).fillColor(K_MUTED).text(d.basis, tx[2] + 4, y + 12, { width: tw[2] - 8 }).font(reg).fontSize(8.5).fillColor(K_INK);
    }
    y += h;
  }
  hline(y);
  pdf.font(bold).fontSize(8.5).fillColor(K_INK);
  pdf.text('Total Earnings', tx[0] + 4, y + 4, { width: tw[0] - 8 });
  pdf.text(fm(grossTotal(doc)), tx[1], y + 4, { width: tw[1] - 4, align: 'right' });
  pdf.text('Total Deduction', tx[2] + 4, y + 4, { width: tw[2] - 8 });
  pdf.text(fm(doc.totals.deductions), tx[3], y + 4, { width: tw[3] - 4, align: 'right' });
  y += 16;
  closeTable();

  // ── Net pay, inside the same frame ──
  const netTop = y;
  const words = F.amountInWords ? `(${doc.netInWords})` : '';
  const wordsH = words ? pdf.font(reg).fontSize(8.5).heightOfString(words, { width: width - 12 }) : 0;
  need(24 + wordsH);
  pdf.font(reg).fontSize(8.5).fillColor(K_INK).text('Net Pay for the month :', left + 6, y + 6, { continued: true }).font(bold).text(`    ${fm(doc.totals.net)}`);
  y += 20;
  if (words) { pdf.font(reg).fontSize(8.5).text(words, left + 6, y, { width: width - 12 }); y += wordsH + 4; }
  y += 2;
  pdf.save().lineWidth(0.6).strokeColor(K_LINE).moveTo(left, netTop).lineTo(left, y).lineTo(right, y).lineTo(right, netTop).stroke().restore();
  y += 12;

  // ── Grey-banded tables ──
  const band = (label: string) => { box(left, y, width, 13, K_BAND); pdf.font(bold).fontSize(8.5).fillColor(K_INK).text(label, left, y + 3, { width, align: 'center' }); y += 13; };
  const att = classicAttendance(doc);
  if (att.length) {
    need(13 + 28 + 10);
    band('Attendance Details');
    const w = width / att.length;
    att.forEach(([k, v], i) => {
      box(left + i * w, y, w, 14); box(left + i * w, y + 14, w, 14);
      pdf.font(bold).fontSize(8).fillColor(K_INK).text(k, left + i * w, y + 4, { width: w, align: 'center' });
      pdf.font(reg).fontSize(8).text(v, left + i * w, y + 18, { width: w, align: 'center' });
    });
    y += 28 + 12;
  }
  if (F.employerContributions && doc.employerContributions.length) {
    const list = [...doc.employerContributions.map(c => [c.name, fm(c.amount)] as KV), ['Total', fm(doc.totals.employer)] as KV];
    need(13 + 14 * (list.length + 1));
    band('Employer Contributions');
    const aw = width * 0.3;
    const rowsAll: [string, string, boolean][] = [['Description', 'Amount', true], ...list.map(([a, b], i) => [a, b, i === list.length - 1] as [string, string, boolean])];
    rowsAll.forEach(([a, b, strong]) => {
      box(left, y, width - aw, 14); box(right - aw, y, aw, 14);
      pdf.font(strong ? bold : reg).fontSize(8).fillColor(K_INK).text(a, left + 4, y + 4, { width: width - aw - 8 });
      pdf.text(b, right - aw, y + 4, { width: aw - 4, align: 'right' });
      y += 14;
    });
    y += 12;
  }
  y = drawSectionsPdf(pdf, doc.extraSections, 'AFTER_TABLES', { ...sectionStyle, y });
  y = drawSectionsPdf(pdf, doc.extraSections, 'BEFORE_SIGNATURE', { ...sectionStyle, y });

  // ── Stamp / signature ──
  const paid = doc.payslip.status === 'PAID';
  if (B.showSignature || (F.paidStamp && paid)) {
    need(56);
    if (F.paidStamp && paid) {
      const sw = 70, sh = 22;
      pdf.save().rotate(-8, { origin: [left + sw / 2, y + 12 + sh / 2] }).lineWidth(1.6).strokeColor('#16A34A').roundedRect(left, y + 12, sw, sh, 4).stroke()
        .font('Helvetica-Bold').fontSize(11).fillColor('#16A34A').text('PAID', left, y + 18, { width: sw, align: 'center', characterSpacing: 2.5 }).restore();
    }
    if (B.showSignature) {
      const sw = 150, sx = right - sw, sy = y + 24;
      pdf.save().lineWidth(0.6).strokeColor('#555555').moveTo(sx, sy).lineTo(right, sy).stroke().restore();
      if (B.signatoryName) pdf.font(bold).fontSize(8.5).fillColor(K_INK).text(B.signatoryName, sx, sy + 4, { width: sw, align: 'center' });
      pdf.font(reg).fontSize(8.5).fillColor(K_INK).text(B.signatureLabel, sx, B.signatoryName ? pdf.y + 1 : sy + 4, { width: sw, align: 'center' });
    }
    y += 50;
  }

  // ── Remarks ──
  const remarks = B.footerNote || defaultFooter;
  need(40);
  y += 14;
  pdf.font(bold).fontSize(8.5).fillColor(K_INK).text('Remarks:', left, y);
  y = pdf.y + 2;
  pdf.save().lineWidth(0.6).strokeColor(K_SOFT).moveTo(left, y).lineTo(right, y).stroke().restore();
  pdf.font(reg).fontSize(7.5).fillColor(K_MUTED).text(remarks, left, y + 3, { width, align: 'center' });

  // ── Print date, at the foot of the page ──
  pdf.font(reg).fontSize(8.5).fillColor(K_INK).text(`Print Date: ${fmtDate(doc.payslip.generatedAt || new Date())}   ·   Amounts in ${doc.currency}`, left, bottom - 10, { width, lineBreak: false });
}
