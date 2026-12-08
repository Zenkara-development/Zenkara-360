import { Router } from 'express';
import { authenticate, requireRole, ALL_USERS } from '../../../middleware/authenticate';
import { requireRoleOr } from '../../../middleware/requireAccess';
import * as c from './payroll.controller';
import * as cfg from './payrollConfig.controller';
import * as tpl from './payslipTemplates.controller';

const router = Router();
// Salaries and payroll: the Super Admin, plus any role granted the hr.salary /
// hr.payslip permissions (HR Manager, Finance). Not every manager.
const PAYROLL_ADMINS = ['SUPER_ADMIN'] as const;
router.use(authenticate);

// Salary structures — managers only (sensitive compensation data).
router.get('/structures',        requireRoleOr(PAYROLL_ADMINS, 'hr.salary.read'), c.listStructures);
router.post('/structures',       requireRoleOr(PAYROLL_ADMINS, 'hr.salary.create'), c.upsertStructure);
router.delete('/structures/:id', requireRoleOr(PAYROLL_ADMINS, 'hr.salary.delete'), c.deactivateStructure);

// Salary components, cycles, employee salaries, preview — managers only.
router.get('/components',            requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.read'), cfg.listComponents);
router.post('/components',           requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.update'), cfg.createComponent);
router.patch('/components/reorder',  requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.update'), cfg.reorderComponents);
router.patch('/components/:id',      requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.update'), cfg.updateComponent);
router.delete('/components/:id',     requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.delete'), cfg.deleteComponent);
router.get('/cycles',                requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.read'), cfg.listCycles);
router.post('/cycles',               requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.update'), cfg.saveCycle);
router.put('/cycles/:id',            requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.update'), cfg.saveCycle);
router.get('/employee-salaries',     requireRoleOr(PAYROLL_ADMINS, 'hr.salary.read'), cfg.listEmployeeSalaries);
router.get('/employee-salaries/:userId', requireRoleOr(PAYROLL_ADMINS, 'hr.salary.read'), cfg.getEmployeeSalary);
router.post('/employee-salaries',    requireRoleOr(PAYROLL_ADMINS, 'hr.salary.create'), cfg.upsertEmployeeSalary);
router.delete('/employee-salaries/:id', requireRoleOr(PAYROLL_ADMINS, 'hr.salary.delete'), cfg.deactivateEmployeeSalary);
router.post('/preview',              requireRoleOr(PAYROLL_ADMINS, 'hr.salary.read'), cfg.previewPayslip);

// Payroll runs — managers only. Draft → review/adjust → finalise → paid.
router.get('/runs',                  requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.read'), c.listRuns);
router.post('/runs',                 requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.create'), c.runPayroll);
router.get('/runs/:id',              requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.read'), c.getRun);
router.post('/runs/:id/recalculate', requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.update'), c.recalculateRun);
router.patch('/runs/:id/payslips/:payslipId', requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.update'), c.adjustDraftPayslip);
router.post('/runs/:id/finalize',    requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.update'), c.finalizeRun);
router.delete('/runs/:id',           requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.delete'), c.discardRun);
router.patch('/runs/:id/mark-paid',  requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.update'), c.markRunPaid);

// Payslips — an employee can see their own; managers can see everyone's.
router.get('/payslips',                requireRole(...ALL_USERS), c.listPayslips);
router.get('/payslips/:id',            requireRole(...ALL_USERS), c.getPayslip);
router.patch('/payslips/:id/mark-paid', requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.update'), c.markPayslipPaid);

// Payslip letterhead template — everyone can read (needed to render their
// own payslip print view), only managers can design/edit it.
router.get('/template', requireRole(...ALL_USERS), c.getTemplate);
router.put('/template',  requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.update'), c.saveTemplate);

// Payslip templates (phase 4): many per org, layouts, field visibility, assignment.
router.get('/templates',                 requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.read'), tpl.listTemplates);
router.get('/templates/custom-starter',  requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.read'), tpl.customStarter);
router.post('/templates',                requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.update'), tpl.createTemplate);
router.post('/templates/preview',        requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.read'), tpl.previewDraftTemplate);
router.get('/templates/:id/preview',     requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.read'), tpl.previewTemplate);
router.post('/templates/:id/duplicate',  requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.update'), tpl.duplicateTemplate);
router.put('/templates/:id',             requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.update'), tpl.updateTemplate);
router.delete('/templates/:id',          requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.delete'), tpl.deleteTemplate);

// Rendered payslips: HTML for the in-app print view, server-side PDF, bulk PDF per run, e-mail with PDF attached.
router.get('/payslips/:id/html',   requireRole(...ALL_USERS), tpl.payslipHtml);
router.get('/payslips/:id/pdf',    requireRole(...ALL_USERS), tpl.payslipPdf);
router.post('/payslips/:id/email', requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.update'), tpl.emailPayslip);
router.get('/runs/:id/pdf',        requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.read'), tpl.runPdf);
router.post('/runs/:id/email',     requireRoleOr(PAYROLL_ADMINS, 'hr.payslip.update'), tpl.emailRun);

export { router as payrollRouter };
