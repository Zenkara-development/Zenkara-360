import { useState } from 'react';
import { useOrgWide, useMyPermissions } from '../../api/work';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import {
  PageHeader, PageBody, Card, CardHeader, PastelStatCard, type PastelTone, Tabs, Button, Modal, StatusBadge,
  EmptyState, SearchableSelect, Field, Input, Textarea, Select, Checkbox, Alert, SkeletonStats, SkeletonTable,
  approvalStatusVariant, Badge, Avatar,
} from '../../shared/components';
import { CalendarCheck, Plus, X, Check, Clock3, CheckCircle2, Pencil, Ban, SlidersHorizontal, UserPlus, Paperclip, Undo2, Banknote, Palmtree, XCircle, CalendarDays } from 'lucide-react';
import { useFormat } from '../../hooks/useFormat';
import { useUsers } from '../../api/users';


interface LeaveType { id: string; name: string; annualQuota: number; isPaid: boolean; color: string; allowHalfDay?: boolean; isUnlimited?: boolean; accrual?: 'ANNUAL' | 'MONTHLY'; isCompOff?: boolean; encashable?: boolean; documentRequiredAfterDays?: number; minNoticeDays?: number; maxConsecutiveDays?: number }
interface Balance { leaveType: LeaveType; quota: number; fullQuota?: number; carriedForward: number; adjustments: number; compOff?: number; encashed?: number; used: number; remaining: number | null; entitlement: number }
interface LeaveRequest {
  id: string; startDate: string; endDate: string; days: number; reason?: string;
  halfDay?: boolean; halfDayPeriod?: 'AM' | 'PM' | null; cancelReason?: string | null;
  status: string; rejectionReason?: string; createdAt: string;
  leaveType: LeaveType; user: { id: string; name: string; avatarUrl?: string };
  decider?: { name: string } | null;
  /** Server says whether the caller may approve/reject this one (reporting line or HR; never self). */
  canDecide?: boolean;
  approvalLevel?: number; approvalSteps?: number; waitingOn?: string | null;
  approvals?: { id: string; level: number; decision: string; approverName: string | null; label: string; note?: string | null }[];
  cancelRequestStatus?: 'PENDING' | 'APPROVED' | 'REJECTED' | null; cancelRequestReason?: string | null; cancelDecisionNote?: string | null;
  canDecideCancel?: boolean;
  documents?: number; documentRequired?: boolean;
  /** The approver the employee chose when applying (null = reporting manager). */
  sentTo?: { id: string; name: string | null } | null;
}

function useBalances(userId?: string, year?: number) {
  return useQuery<Balance[]>({
    queryKey: ['leave-balance', userId ?? 'me', year ?? 'current'],
    queryFn: () => api.get('/hr/leave/balance', { params: { userId, year } }).then(r => r.data),
  });
}

function BalanceCards({ userId, year }: { userId?: string; year?: number }) {
  const { data, isLoading } = useBalances(userId, year);
  if (isLoading) return <SkeletonStats count={4} />;
  return (
    <div className="grid grid-cols-1 min-[480px]:grid-cols-2 xl:grid-cols-3 gap-3 sm:gap-4">
      {(data || []).map((b, i) => (
        <PastelStatCard
          key={b.leaveType.id}
          variant="soft"
          icon={Palmtree}
          tone={BALANCE_TONES[i % BALANCE_TONES.length]}
          label={
            <span className="flex items-center gap-1.5 min-w-0">
              <span className="w-2 h-2 rounded-full shrink-0" style={{ background: b.leaveType.color }} />
              <span className="truncate">{b.leaveType.name}</span>
            </span>
          }
          value={b.leaveType.isUnlimited
            ? <span className="tabular-nums">{b.used}<span className="text-xs font-normal text-fg-subtle"> used · unlimited</span></span>
            : <span className="tabular-nums">{b.remaining}<span className="text-xs font-normal text-fg-subtle"> / {b.entitlement} left{b.carriedForward ? ` (+${b.carriedForward} c/f)` : ''}</span></span>}
          hint={[
            b.fullQuota != null && b.quota < b.fullQuota ? `${b.quota} of ${b.fullQuota} earned so far` : '',
            b.compOff ? `${b.compOff} comp-off` : '',
            b.encashed ? `${b.encashed} encashed` : '',
          ].filter(Boolean).join(' · ') || undefined}
        />
      ))}
    </div>
  );
}

const BALANCE_TONES: PastelTone[] = ['blue', 'green', 'orange', 'purple', 'teal', 'pink'];

const fmtDays = (n: number) => `${n} day${n === 1 ? '' : 's'}`;

const EMPTY_APPLY = { leaveTypeId: '', startDate: '', endDate: '', reason: '', halfDay: false, halfDayPeriod: 'AM' as 'AM' | 'PM', sendToId: '' };

/** Someone the employee may send a leave request to (from GET /hr/leave/approvers). */
interface ApproverOption { userId: string; name: string; designation: string | null; relation: string }

function ApplyModal({ open, onClose, onBehalfOf }: { open: boolean; onClose: () => void; onBehalfOf?: { id: string; name: string } }) {
  const qc = useQueryClient();
  const { data: types } = useQuery<LeaveType[]>({ queryKey: ['leave-types'], queryFn: () => api.get('/hr/leave/types').then(r => r.data) });
  const [form, setForm] = useState(EMPTY_APPLY);
  const [autoApprove, setAutoApprove] = useState(true);
  const [error, setError] = useState('');
  const selectedType = types?.find(t => t.id === form.leaveTypeId);
  // Who this request can go to: manager (default), team lead, department head, HR…
  const { data: approvers, isLoading: approversLoading } = useQuery<ApproverOption[]>({
    queryKey: ['leave-approvers'], queryFn: () => api.get('/hr/leave/approvers').then(r => r.data),
    enabled: open && !onBehalfOf,
  });
  const sendToId = form.sendToId || approvers?.[0]?.userId || '';
  const sendTo = approvers?.find(a => a.userId === sendToId);

  const submit = useMutation({
    mutationFn: () => {
      const { sendToId: _ignored, ...rest } = form;
      const body = { ...rest, endDate: form.halfDay ? form.startDate : form.endDate, halfDayPeriod: form.halfDay ? form.halfDayPeriod : undefined };
      return onBehalfOf
        ? api.post('/hr/leave/requests/on-behalf', { ...body, userId: onBehalfOf.id, autoApprove }).then(r => r.data)
        : api.post('/hr/leave/requests', { ...body, sendToId: sendToId || undefined }).then(r => r.data);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['leave-requests'] });
      qc.invalidateQueries({ queryKey: ['leave-balance'] });
      qc.invalidateQueries({ queryKey: ['attendance-register'] });
      setForm(EMPTY_APPLY);
      onClose();
    },
    onError: (err: any) => setError(err?.response?.data?.error || 'Could not submit request.'),
  });

  return (
    <Modal open={open} onClose={onClose} title={onBehalfOf ? `Apply leave for ${onBehalfOf.name}` : 'Apply for leave'} icon={<CalendarCheck size={16} />}
      footer={<>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button onClick={() => { setError(''); submit.mutate(); }} loading={submit.isPending} disabled={!form.leaveTypeId || !form.startDate || (!form.halfDay && !form.endDate)}>
          {onBehalfOf ? (autoApprove ? 'Apply & approve' : 'Submit for approval') : 'Submit Request'}
        </Button>
      </>}>
      <div className="space-y-4">
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Leave type">
          <SearchableSelect
            value={form.leaveTypeId}
            onChange={val => setForm(f => ({ ...f, leaveTypeId: val }))}
            options={(types || []).map(t => ({ value: t.id, label: t.name }))}
            required
          />
        </Field>
        {selectedType?.allowHalfDay !== false && (
          <div className="flex items-center gap-4">
            <Checkbox label="Half day" checked={form.halfDay} onChange={e => setForm(f => ({ ...f, halfDay: e.target.checked }))} />
            {form.halfDay && (
              <Select value={form.halfDayPeriod} onChange={e => setForm(f => ({ ...f, halfDayPeriod: e.target.value as 'AM' | 'PM' }))} className="w-40">
                <option value="AM">First half</option><option value="PM">Second half</option>
              </Select>
            )}
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label={form.halfDay ? 'Date' : 'Start date'}>
            <Input type="date" value={form.startDate} onChange={e => setForm(f => ({ ...f, startDate: e.target.value }))} required />
          </Field>
          {!form.halfDay && (
            <Field label="End date">
              <Input type="date" value={form.endDate} min={form.startDate} onChange={e => setForm(f => ({ ...f, endDate: e.target.value }))} required />
            </Field>
          )}
        </div>
        {!onBehalfOf && (
          <Field label="Send request to">
            {approversLoading ? (
              <div className="h-10 rounded-card border border-line-subtle animate-pulse" />
            ) : approvers && approvers.length > 0 ? (
              <>
                <SearchableSelect
                  value={sendToId}
                  onChange={val => setForm(f => ({ ...f, sendToId: val }))}
                  options={approvers.map(a => ({ value: a.userId, label: `${a.name} (${a.relation})` }))}
                />
                {sendTo && (
                  <p className="text-xs text-fg-muted mt-1.5">
                    {sendTo.name}{sendTo.designation ? `, ${sendTo.designation}` : ''} will be notified and can approve or reject it.
                  </p>
                )}
              </>
            ) : (
              <p className="text-xs text-fg-muted">There's no manager, team lead or HR person to send this to yet. It will wait for an admin.</p>
            )}
          </Field>
        )}
        <Field label="Reason (optional)">
          <Textarea rows={3} value={form.reason} onChange={e => setForm(f => ({ ...f, reason: e.target.value }))} />
        </Field>
        {onBehalfOf && <Checkbox label="Approve immediately (skips the manager approval step)" checked={autoApprove} onChange={e => setAutoApprove(e.target.checked)} />}
      </div>
    </Modal>
  );
}

function ModifyModal({ req, onClose }: { req: LeaveRequest; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: types } = useQuery<LeaveType[]>({ queryKey: ['leave-types'], queryFn: () => api.get('/hr/leave/types').then(r => r.data) });
  const [form, setForm] = useState({ leaveTypeId: req.leaveType.id, startDate: req.startDate.slice(0, 10), endDate: req.endDate.slice(0, 10), halfDay: !!req.halfDay, halfDayPeriod: (req.halfDayPeriod || 'AM') as 'AM' | 'PM', reason: req.reason || '', changeReason: '' });
  const [error, setError] = useState('');
  const save = useMutation({
    mutationFn: () => api.patch(`/hr/leave/requests/${req.id}`, { ...form, endDate: form.halfDay ? form.startDate : form.endDate }).then(r => r.data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['leave-requests'] }); qc.invalidateQueries({ queryKey: ['leave-balance'] }); qc.invalidateQueries({ queryKey: ['attendance-register'] }); onClose(); },
    onError: (err: any) => setError(err?.response?.data?.error || 'Could not update request.'),
  });
  return (
    <Modal open onClose={onClose} title={`Modify leave · ${req.user.name}`} icon={<Pencil size={16} />}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending} disabled={!form.changeReason.trim()} onClick={() => { setError(''); save.mutate(); }}>Save changes</Button></>}>
      <div className="space-y-4">
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Leave type">
          <SearchableSelect value={form.leaveTypeId} onChange={val => setForm(f => ({ ...f, leaveTypeId: val }))} options={(types || []).map(t => ({ value: t.id, label: t.name }))} />
        </Field>
        <div className="flex items-center gap-4">
          <Checkbox label="Half day" checked={form.halfDay} onChange={e => setForm(f => ({ ...f, halfDay: e.target.checked }))} />
          {form.halfDay && <Select value={form.halfDayPeriod} onChange={e => setForm(f => ({ ...f, halfDayPeriod: e.target.value as 'AM' | 'PM' }))} className="w-40"><option value="AM">First half</option><option value="PM">Second half</option></Select>}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label={form.halfDay ? 'Date' : 'Start date'}><Input type="date" value={form.startDate} onChange={e => setForm(f => ({ ...f, startDate: e.target.value }))} /></Field>
          {!form.halfDay && <Field label="End date"><Input type="date" value={form.endDate} min={form.startDate} onChange={e => setForm(f => ({ ...f, endDate: e.target.value }))} /></Field>}
        </div>
        <Field label="Employee's reason"><Input value={form.reason} onChange={e => setForm(f => ({ ...f, reason: e.target.value }))} /></Field>
        <Field label="Why are you changing this?" required><Textarea rows={2} value={form.changeReason} onChange={e => setForm(f => ({ ...f, changeReason: e.target.value }))} placeholder="Recorded in the audit log" /></Field>
      </div>
    </Modal>
  );
}

function AdminCancelModal({ req, onClose }: { req: LeaveRequest; onClose: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const cancel = useMutation({
    mutationFn: () => api.post(`/hr/leave/requests/${req.id}/admin-cancel`, { reason }).then(r => r.data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['leave-requests'] }); qc.invalidateQueries({ queryKey: ['leave-balance'] }); qc.invalidateQueries({ queryKey: ['attendance-register'] }); onClose(); },
    onError: (err: any) => setError(err?.response?.data?.error || 'Could not cancel request.'),
  });
  return (
    <Modal open onClose={onClose} title="Cancel approved leave" size="sm" icon={<Ban size={16} />}
      footer={<><Button variant="secondary" onClick={onClose}>Keep</Button><Button variant="danger" loading={cancel.isPending} disabled={!reason.trim()} onClick={() => { setError(''); cancel.mutate(); }}>Cancel leave</Button></>}>
      <div className="space-y-3">
        {error && <Alert tone="danger">{error}</Alert>}
        <p className="text-sm text-fg-muted">{req.user.name} · {req.leaveType.name} · {fmtDays(req.days)}. The balance is restored and attendance for those days is recomputed.</p>
        <Field label="Reason" required><Textarea rows={3} value={reason} onChange={e => setReason(e.target.value)} autoFocus /></Field>
      </div>
    </Modal>
  );
}

function AdjustBalanceModal({ user, year, onClose }: { user: { id: string; name: string }; year: number; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: types } = useQuery<LeaveType[]>({ queryKey: ['leave-types'], queryFn: () => api.get('/hr/leave/types').then(r => r.data) });
  const [form, setForm] = useState({ leaveTypeId: '', days: 1, reason: '' });
  const [error, setError] = useState('');
  const adjust = useMutation({
    mutationFn: () => api.post('/hr/leave/balances/adjust', { userId: user.id, year, ...form }).then(r => r.data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['leave-balance'] }); onClose(); },
    onError: (err: any) => setError(err?.response?.data?.error || 'Could not adjust balance.'),
  });
  return (
    <Modal open onClose={onClose} title={`Adjust balance · ${user.name}`} size="sm" icon={<SlidersHorizontal size={16} />}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={adjust.isPending} disabled={!form.leaveTypeId || !form.days || !form.reason.trim()} onClick={() => { setError(''); adjust.mutate(); }}>Apply adjustment</Button></>}>
      <div className="space-y-3">
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Leave type"><SearchableSelect value={form.leaveTypeId} onChange={val => setForm(f => ({ ...f, leaveTypeId: val }))} options={(types || []).filter(t => !t.isUnlimited).map(t => ({ value: t.id, label: t.name }))} /></Field>
        <Field label="Days (negative to deduct)" hint={`Applies to ${year}`}><Input type="number" step="0.5" value={form.days} onChange={e => setForm(f => ({ ...f, days: Number(e.target.value) }))} /></Field>
        <Field label="Reason" required><Textarea rows={2} value={form.reason} onChange={e => setForm(f => ({ ...f, reason: e.target.value }))} placeholder="e.g. Compensatory off for weekend release" /></Field>
      </div>
    </Modal>
  );
}

function RequestRow({ req, showEmployee, onCancel, onApprove, onReject, onModify, onAdminCancel, onRequestCancel, onDocs, onCancelDecision }: {
  req: LeaveRequest; showEmployee?: boolean;
  onCancel?: () => void; onApprove?: () => void; onReject?: () => void; onModify?: () => void; onAdminCancel?: () => void;
  onRequestCancel?: () => void; onDocs?: () => void; onCancelDecision?: (approve: boolean) => void;
}) {
  const { date } = useFormat();
  const steps = req.approvalSteps ?? 1;
  const approvedSteps = (req.approvals || []).filter(a => a.decision === 'APPROVED');
  return (
    <div className="flex items-center justify-between gap-3 py-3 border-b border-line-subtle last:border-0 flex-wrap">
      <div className="min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          {showEmployee && <span className="font-medium text-fg text-sm truncate" title={req.user.name}>{req.user.name}</span>}
          <span className="text-xs px-2 py-0.5 rounded-badge" style={{ background: `${req.leaveType.color}20`, color: req.leaveType.color }}>
            {req.leaveType.name}
          </span>
          <StatusBadge value={req.status} map={approvalStatusVariant} dot />
          {req.status === 'PENDING' && steps > 1 && <Badge variant="gray">Step {req.approvalLevel ?? 1} of {steps}: {req.waitingOn}</Badge>}
          {req.cancelRequestStatus === 'PENDING' && req.status === 'APPROVED' && <Badge variant="yellow">Cancellation requested</Badge>}
          {req.documentRequired && !req.documents && ['PENDING', 'APPROVED'].includes(req.status) && <Badge variant="yellow">Document needed</Badge>}
        </div>
        <p className="text-xs text-fg-muted mt-1 tabular-nums">
          {req.halfDay ? `${date(req.startDate)} · ${req.halfDayPeriod === 'PM' ? 'second' : 'first'} half` : `${date(req.startDate)} → ${date(req.endDate)}`} · {fmtDays(Number(req.days))}
        </p>
        {req.sentTo?.name && <p className="text-xs text-fg-subtle mt-0.5">Sent to {req.sentTo.name}</p>}
        {req.reason && <p className="text-xs text-fg-subtle mt-0.5">{req.reason}</p>}
        {approvedSteps.length > 0 && req.status === 'PENDING' && (
          <p className="text-xs text-fg-subtle mt-0.5">{approvedSteps.map(a => `${a.label}: approved by ${a.approverName ?? 'someone'}`).join(' · ')}</p>
        )}
        {req.status === 'REJECTED' && req.rejectionReason && (
          <p className="text-xs text-danger mt-0.5">Reason: {req.rejectionReason}</p>
        )}
        {req.status === 'CANCELLED' && req.cancelReason && (
          <p className="text-xs text-fg-subtle mt-0.5">Cancelled: {req.cancelReason}</p>
        )}
        {req.cancelRequestStatus === 'PENDING' && req.status === 'APPROVED' && req.cancelRequestReason && (
          <p className="text-xs text-fg-subtle mt-0.5">Wants to cancel: {req.cancelRequestReason}</p>
        )}
        {req.cancelRequestStatus === 'REJECTED' && req.status === 'APPROVED' && (
          <p className="text-xs text-danger mt-0.5">Cancellation refused{req.cancelDecisionNote ? `: ${req.cancelDecisionNote}` : ''}</p>
        )}
      </div>
      <div className="flex items-center gap-2 shrink-0 flex-wrap">
        {onDocs && (req.documents || req.documentRequired) ? (
          <Button size="xs" variant="ghost" icon={<Paperclip size={12} />} onClick={onDocs}>{req.documents ? `Documents (${req.documents})` : 'Attach document'}</Button>
        ) : null}
        {onCancel && req.status === 'PENDING' && (
          <Button size="xs" variant="ghost" onClick={onCancel}>Cancel</Button>
        )}
        {onRequestCancel && req.status === 'APPROVED' && req.cancelRequestStatus !== 'PENDING' && (
          <Button size="xs" variant="ghost" icon={<Undo2 size={12} />} onClick={onRequestCancel}>Ask to cancel</Button>
        )}
        {onApprove && req.status === 'PENDING' && (
          <>
            <Button size="xs" icon={<Check size={12} />} onClick={onApprove}>{steps > 1 && (req.approvalLevel ?? 1) < steps ? 'Approve step' : 'Approve'}</Button>
            <Button size="xs" variant="danger" icon={<X size={12} />} onClick={onReject}>Reject</Button>
          </>
        )}
        {onCancelDecision && (
          <>
            <Button size="xs" icon={<Check size={12} />} onClick={() => onCancelDecision(true)}>Allow cancellation</Button>
            <Button size="xs" variant="danger" icon={<X size={12} />} onClick={() => onCancelDecision(false)}>Refuse</Button>
          </>
        )}
        {onModify && (req.status === 'PENDING' || req.status === 'APPROVED') && (
          <Button size="xs" variant="ghost" icon={<Pencil size={12} />} onClick={onModify}>Modify</Button>
        )}
        {onAdminCancel && req.status === 'APPROVED' && (
          <Button size="xs" variant="ghost" icon={<Ban size={12} />} onClick={onAdminCancel}>Cancel leave</Button>
        )}
      </div>
    </div>
  );
}

/** Supporting documents (medical certificate…) — the requester or HR can attach; the reporting line can view. */
function DocumentsModal({ req, canUpload, onClose }: { req: LeaveRequest; canUpload: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [error, setError] = useState('');
  const { data, isLoading } = useQuery<{ id: string; fileName: string; fileSize: number; createdAt: string; uploader: { name: string } }[]>({
    queryKey: ['leave-docs', req.id],
    queryFn: () => api.get(`/hr/leave/requests/${req.id}/documents`).then(r => r.data),
  });
  const upload = useMutation({
    mutationFn: (file: File) => { const fd = new FormData(); fd.append('file', file); return api.post(`/hr/leave/requests/${req.id}/documents`, fd).then(r => r.data); },
    onSuccess: () => { setError(''); qc.invalidateQueries({ queryKey: ['leave-docs', req.id] }); qc.invalidateQueries({ queryKey: ['leave-requests'] }); },
    onError: (err: any) => setError(err?.response?.data?.error || 'Could not upload that file.'),
  });
  async function download(id: string, name: string) {
    try {
      const r = await api.get(`/hr/leave/requests/${req.id}/documents/${id}/download`, { responseType: 'blob' });
      const url = URL.createObjectURL(r.data as Blob);
      const a = document.createElement('a'); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
    } catch { setError('Could not download that file.'); }
  }
  return (
    <Modal open onClose={onClose} title={`Documents · ${req.leaveType.name}`} size="sm" icon={<Paperclip size={16} />}
      footer={<Button variant="secondary" onClick={onClose}>Close</Button>}>
      <div className="space-y-3">
        {error && <Alert tone="danger">{error}</Alert>}
        {req.documentRequired && <p className="text-xs text-fg-muted">A supporting document is needed before this leave can be approved.</p>}
        {isLoading ? <SkeletonTable rows={2} /> : (data || []).length === 0 ? (
          <p className="text-sm text-fg-subtle">No documents yet.</p>
        ) : (
          <ul className="space-y-1">{(data || []).map(d => (
            <li key={d.id} className="flex items-center justify-between gap-2 text-sm">
              <button type="button" className="text-accent hover:underline truncate text-left" onClick={() => download(d.id, d.fileName)}>{d.fileName}</button>
              <span className="text-xs text-fg-subtle shrink-0">{Math.max(1, Math.round(d.fileSize / 1024))} KB · {d.uploader.name}</span>
            </li>
          ))}</ul>
        )}
        {canUpload && ['PENDING', 'APPROVED'].includes(req.status) && (
          <label className="inline-flex items-center gap-2 text-sm text-accent cursor-pointer">
            <Plus size={14} /> {upload.isPending ? 'Uploading…' : 'Attach a file'}
            <input type="file" className="hidden" disabled={upload.isPending} onChange={e => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = ''; }} />
          </label>
        )}
      </div>
    </Modal>
  );
}

function RequestCancelModal({ req, onClose }: { req: LeaveRequest; onClose: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const ask = useMutation({
    mutationFn: () => api.post(`/hr/leave/requests/${req.id}/request-cancel`, { reason }).then(r => r.data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['leave-requests'] }); onClose(); },
    onError: (err: any) => setError(err?.response?.data?.error || 'Could not send that.'),
  });
  return (
    <Modal open onClose={onClose} title="Ask to cancel approved leave" size="sm" icon={<Undo2 size={16} />}
      footer={<><Button variant="secondary" onClick={onClose}>Back</Button><Button loading={ask.isPending} disabled={reason.trim().length < 3} onClick={() => { setError(''); ask.mutate(); }}>Send to manager</Button></>}>
      <div className="space-y-3">
        {error && <Alert tone="danger">{error}</Alert>}
        <p className="text-sm text-fg-muted">Your manager decides. If they agree, the days go back into your balance.</p>
        <Field label="Why"><Textarea rows={3} value={reason} onChange={e => setReason(e.target.value)} autoFocus /></Field>
      </div>
    </Modal>
  );
}

function EncashModal({ user, year, onClose }: { user: { id: string; name: string }; year: number; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: balances } = useBalances(user.id, year);
  const options = (balances || []).filter(b => b.leaveType.encashable && !b.leaveType.isUnlimited && (b.remaining ?? 0) > 0);
  const [form, setForm] = useState({ leaveTypeId: '', days: 1, note: '' });
  const [error, setError] = useState('');
  const sel = options.find(b => b.leaveType.id === form.leaveTypeId);
  const encash = useMutation({
    mutationFn: () => api.post('/hr/leave/encash', { userId: user.id, year, ...form }).then(r => r.data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['leave-balance'] }); onClose(); },
    onError: (err: any) => setError(err?.response?.data?.error || 'Could not record that.'),
  });
  return (
    <Modal open onClose={onClose} title={`Encash leave · ${user.name}`} size="sm" icon={<Banknote size={16} />}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={encash.isPending} disabled={!form.leaveTypeId || !form.days || !form.note.trim()} onClick={() => { setError(''); encash.mutate(); }}>Record encashment</Button></>}>
      <div className="space-y-3">
        {error && <Alert tone="danger">{error}</Alert>}
        {options.length === 0 ? <p className="text-sm text-fg-muted">No encashable leave with days left in {year}. Mark a leave type as encashable in HR Settings → Leave types.</p> : <>
          <Field label="Leave type"><SearchableSelect value={form.leaveTypeId} onChange={val => setForm(f => ({ ...f, leaveTypeId: val }))} options={options.map(b => ({ value: b.leaveType.id, label: `${b.leaveType.name} (${b.remaining} left)` }))} /></Field>
          <Field label="Days" hint={sel ? `Up to ${sel.remaining}; they leave the ${year} balance` : undefined}><Input type="number" step="0.5" min={0.5} value={form.days} onChange={e => setForm(f => ({ ...f, days: Number(e.target.value) }))} /></Field>
          <Field label="Note" required hint="The pay-out itself is handled in payroll"><Textarea rows={2} value={form.note} onChange={e => setForm(f => ({ ...f, note: e.target.value }))} placeholder="e.g. Year-end encashment" /></Field>
        </>}
      </div>
    </Modal>
  );
}

function MyLeave() {
  const qc = useQueryClient();
  const [applyOpen, setApplyOpen] = useState(false);
  const [docsFor, setDocsFor] = useState<LeaveRequest | null>(null);
  const [cancelFor, setCancelFor] = useState<LeaveRequest | null>(null);
  const { data, isLoading } = useQuery<LeaveRequest[]>({
    queryKey: ['leave-requests', 'mine'],
    queryFn: () => api.get('/hr/leave/requests').then(r => r.data),
  });
  const cancel = useMutation({
    mutationFn: (id: string) => api.post(`/hr/leave/requests/${id}/cancel`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['leave-requests'] }),
  });

  const mine = data || [];
  const thisYear = new Date().getFullYear();
  const countOf = (status: string) => mine.filter(r => r.status === status).length;
  const daysTaken = mine
    .filter(r => r.status === 'APPROVED' && new Date(r.startDate).getFullYear() === thisYear)
    .reduce((sum, r) => sum + Number(r.days), 0);

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <PastelStatCard variant="soft" tone="orange" icon={Clock3}       label="Pending"  value={isLoading ? '…' : countOf('PENDING')} />
        <PastelStatCard variant="soft" tone="green"  icon={CheckCircle2} label="Approved" value={isLoading ? '…' : countOf('APPROVED')} />
        <PastelStatCard variant="soft" tone="red"    icon={XCircle}      label="Rejected" value={isLoading ? '…' : countOf('REJECTED')} />
        <PastelStatCard variant="soft" tone="blue"   icon={CalendarDays} label={`Days taken ${thisYear}`} value={isLoading ? '…' : daysTaken} />
      </div>
      <BalanceCards />
      <Card>
        <CardHeader
          title="My Requests"
          className="mb-3"
          actions={<Button icon={<Plus size={14} />} onClick={() => setApplyOpen(true)}>Apply for Leave</Button>}
        />
        {isLoading ? <SkeletonTable rows={3} /> : (data || []).length === 0 ? (
          <EmptyState
            compact
            icon={<CalendarCheck />}
            title="No leave requests yet"
            description="When you need time off, apply here — your reporting manager is notified and decides."
            action={{ label: 'Apply for leave', onClick: () => setApplyOpen(true) }}
          />
        ) : (
          <div>{(data || []).map(r => <RequestRow key={r.id} req={r} onCancel={() => cancel.mutate(r.id)} onRequestCancel={() => setCancelFor(r)} onDocs={() => setDocsFor(r)} />)}</div>
        )}
      </Card>
      <ApplyModal open={applyOpen} onClose={() => setApplyOpen(false)} />
      {docsFor && <DocumentsModal req={docsFor} canUpload onClose={() => setDocsFor(null)} />}
      {cancelFor && <RequestCancelModal req={cancelFor} onClose={() => setCancelFor(null)} />}
    </div>
  );
}

function Approvals({ orgWide }: { orgWide: boolean }) {
  const qc = useQueryClient();
  const [error, setError] = useState('');
  const scope = orgWide ? 'org' : 'team';
  const [rejecting, setRejecting] = useState<LeaveRequest | null>(null);
  const [modifying, setModifying] = useState<LeaveRequest | null>(null);
  const [cancelling, setCancelling] = useState<LeaveRequest | null>(null);
  const [reason, setReason] = useState('');
  const [docsFor, setDocsFor] = useState<LeaveRequest | null>(null);
  const [refusing, setRefusing] = useState<LeaveRequest | null>(null);
  const [refuseNote, setRefuseNote] = useState('');

  const { data, isLoading } = useQuery<LeaveRequest[]>({
    queryKey: ['leave-requests', scope],
    queryFn: () => api.get('/hr/leave/requests', { params: { scope } }).then(r => r.data),
  });
  const onError = (err: any) => setError(err?.response?.data?.error || 'Could not save that decision.');
  const approve = useMutation({
    mutationFn: (id: string) => api.patch(`/hr/leave/requests/${id}/approve`),
    onSuccess: () => { setError(''); qc.invalidateQueries({ queryKey: ['leave-requests'] }); qc.invalidateQueries({ queryKey: ['leave-balance'] }); },
    onError,
  });
  const reject = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.patch(`/hr/leave/requests/${id}/reject`, { reason }),
    onSuccess: () => { setError(''); qc.invalidateQueries({ queryKey: ['leave-requests'] }); setRejecting(null); setReason(''); },
    onError: (err: any) => { setRejecting(null); onError(err); },
  });

  const cancelDecision = useMutation({
    mutationFn: ({ id, approve, note }: { id: string; approve: boolean; note?: string }) => api.post(`/hr/leave/requests/${id}/cancel-decision`, { approve, note }),
    onSuccess: () => { setError(''); setRefusing(null); setRefuseNote(''); qc.invalidateQueries({ queryKey: ['leave-requests'] }); qc.invalidateQueries({ queryKey: ['leave-balance'] }); },
    onError: (err: any) => { setRefusing(null); onError(err); },
  });

  const pending = (data || []).filter(r => r.status === 'PENDING');
  const cancelAsks = (data || []).filter(r => r.status === 'APPROVED' && r.cancelRequestStatus === 'PENDING');
  const decided = (data || []).filter(r => r.status !== 'PENDING');

  return (
    <div className="space-y-5">
      {error && <Alert tone="danger">{error}</Alert>}
      {!orgWide && <p className="text-xs text-fg-muted">Requests from the people who report to you, directly or through your team leads.</p>}
      <Card>
        <CardHeader title={`Pending Approval (${pending.length})`} icon={<Clock3 size={14} />} className="mb-3" />
        {isLoading ? <SkeletonTable rows={3} /> : pending.length === 0 ? (
          <EmptyState
            compact
            icon={<CheckCircle2 />}
            title="All caught up"
            description="Nothing is waiting on your approval right now."
          />
        ) : (
          <div>{pending.map(r => (
            <RequestRow key={r.id} req={r} showEmployee
              onApprove={r.canDecide ? () => approve.mutate(r.id) : undefined}
              onReject={r.canDecide ? () => setRejecting(r) : undefined}
              onModify={orgWide ? () => setModifying(r) : undefined}
              onDocs={() => setDocsFor(r)}
            />
          ))}</div>
        )}
      </Card>
      {cancelAsks.length > 0 && (
        <Card>
          <CardHeader title={`Cancellation requests (${cancelAsks.length})`} icon={<Undo2 size={14} />} subtitle="Approved leave the employee wants to give back" className="mb-3" />
          <div>{cancelAsks.map(r => (
            <RequestRow key={r.id} req={r} showEmployee onDocs={() => setDocsFor(r)}
              onCancelDecision={r.canDecideCancel ? (approve => approve ? cancelDecision.mutate({ id: r.id, approve }) : (setRefuseNote(''), setRefusing(r))) : undefined} />
          ))}</div>
        </Card>
      )}
      {decided.length > 0 && (
        <Card>
          <CardHeader title="History" className="mb-3" />
          <div>{decided.map(r => <RequestRow key={r.id} req={r} showEmployee onDocs={() => setDocsFor(r)} onModify={orgWide ? () => setModifying(r) : undefined} onAdminCancel={orgWide ? () => setCancelling(r) : undefined} />)}</div>
        </Card>
      )}

      <Modal open={!!rejecting} onClose={() => setRejecting(null)} title="Reject leave request" size="sm"
        footer={<>
          <Button variant="secondary" onClick={() => setRejecting(null)}>Cancel</Button>
          <Button variant="danger" onClick={() => rejecting && reject.mutate({ id: rejecting.id, reason })} loading={reject.isPending} disabled={!reason.trim()}>
            Reject
          </Button>
        </>}>
        <Field label="Reason">
          <Textarea rows={3} value={reason} onChange={e => setReason(e.target.value)} placeholder="Let them know why" autoFocus />
        </Field>
      </Modal>
      <Modal open={!!refusing} onClose={() => setRefusing(null)} title="Refuse cancellation" size="sm"
        footer={<>
          <Button variant="secondary" onClick={() => setRefusing(null)}>Back</Button>
          <Button variant="danger" disabled={!refuseNote.trim()} loading={cancelDecision.isPending} onClick={() => refusing && cancelDecision.mutate({ id: refusing.id, approve: false, note: refuseNote })}>Refuse</Button>
        </>}>
        <Field label="Reason"><Textarea rows={3} value={refuseNote} onChange={e => setRefuseNote(e.target.value)} placeholder="The leave stays approved" autoFocus /></Field>
      </Modal>
      {modifying && <ModifyModal req={modifying} onClose={() => setModifying(null)} />}
      {cancelling && <AdminCancelModal req={cancelling} onClose={() => setCancelling(null)} />}
      {docsFor && <DocumentsModal req={docsFor} canUpload={orgWide} onClose={() => setDocsFor(null)} />}
    </div>
  );
}

function EmployeeLeave() {
  const { data: users } = useUsers();
  const [userId, setUserId] = useState('');
  const [year, setYear] = useState(new Date().getFullYear());
  const [applyOpen, setApplyOpen] = useState(false);
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [encashOpen, setEncashOpen] = useState(false);
  const [modifying, setModifying] = useState<LeaveRequest | null>(null);
  const [cancelling, setCancelling] = useState<LeaveRequest | null>(null);
  const selected = users?.find(u => u.id === userId);
  const { data: requests, isLoading } = useQuery<LeaveRequest[]>({
    queryKey: ['leave-requests', 'org', userId],
    queryFn: () => api.get('/hr/leave/requests', { params: { scope: 'org', userId } }).then(r => r.data),
    enabled: !!userId,
  });
  const { data: balances } = useBalances(userId || undefined, year);
  const rows = (requests || []).filter(r => r.user.id === userId && new Date(r.startDate).getFullYear() === year);

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader title="Employee leave" subtitle="View balances, apply on someone's behalf, and adjust entitlements" className="mb-3" />
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Employee" className="min-w-[16rem] flex-1">
            <SearchableSelect value={userId} onChange={setUserId} options={(users || []).map(u => ({ value: u.id, label: u.department ? `${u.name} · ${u.department}` : u.name }))} placeholder="Pick an employee…" />
          </Field>
          <Field label="Year"><Select value={year} onChange={e => setYear(Number(e.target.value))}>{[year - 1, year, year + 1].sort().map(y => <option key={y} value={y}>{y}</option>)}</Select></Field>
          <Button icon={<UserPlus size={14} />} disabled={!userId} onClick={() => setApplyOpen(true)}>Apply on behalf</Button>
          <Button variant="secondary" icon={<SlidersHorizontal size={14} />} disabled={!userId} onClick={() => setAdjustOpen(true)}>Adjust balance</Button>
          <Button variant="secondary" icon={<Banknote size={14} />} disabled={!userId} onClick={() => setEncashOpen(true)}>Encash</Button>
        </div>
      </Card>

      {selected && (
        <>
          <div className="flex items-center gap-2"><Avatar name={selected.name} src={selected.avatarUrl ?? undefined} size="sm" /><div><div className="text-sm font-medium text-fg">{selected.name}</div><div className="text-xs text-fg-subtle">{selected.department || selected.email}</div></div></div>
          <BalanceCards userId={userId} year={year} />
          {!!balances?.some(b => b.adjustments) && (
            <div className="flex flex-wrap gap-2">
              {balances!.filter(b => b.adjustments).map(b => <Badge key={b.leaveType.id} variant={b.adjustments > 0 ? 'green' : 'yellow'}>{b.leaveType.name}: {b.adjustments > 0 ? '+' : ''}{b.adjustments} adjusted</Badge>)}
            </div>
          )}
          <Card>
            <CardHeader title={`Requests in ${year}`} className="mb-3" />
            {isLoading ? <SkeletonTable rows={3} /> : rows.length === 0 ? (
              <EmptyState compact icon={<CalendarCheck />} title="No leave this year" description="Nothing has been applied for this employee yet." />
            ) : (
              <div>{rows.map(r => <RequestRow key={r.id} req={r} onModify={() => setModifying(r)} onAdminCancel={() => setCancelling(r)} />)}</div>
            )}
          </Card>
          <ApplyModal open={applyOpen} onClose={() => setApplyOpen(false)} onBehalfOf={{ id: selected.id, name: selected.name }} />
          {adjustOpen && <AdjustBalanceModal user={{ id: selected.id, name: selected.name }} year={year} onClose={() => setAdjustOpen(false)} />}
          {encashOpen && <EncashModal user={{ id: selected.id, name: selected.name }} year={year} onClose={() => setEncashOpen(false)} />}
          {modifying && <ModifyModal req={modifying} onClose={() => setModifying(null)} />}
          {cancelling && <AdminCancelModal req={cancelling} onClose={() => setCancelling(null)} />}
        </>
      )}
    </div>
  );
}

export default function LeavePage() {
  const { user } = useAuth();
  // Same test the server uses for deciding and managing anyone's leave (update,
  // not read): a role that can only read org-wide would get buttons that 403.
  const orgWide = useOrgWide(user?.role, 'hr.leave.update');
  const { data: perms } = useMyPermissions();
  // Team leads and managers approve their own reports' leave; HR / admins approve anyone's.
  const hasTeam = (perms?.directReports ?? 0) > 0;
  // A team lead, department head or HR person with no direct reports still approves requests sent to them by name.
  const { data: sentToMe } = useQuery<LeaveRequest[]>({
    queryKey: ['leave-requests', 'team'],
    queryFn: () => api.get('/hr/leave/requests', { params: { scope: 'team' } }).then(r => r.data),
    enabled: !!perms && !orgWide && !hasTeam,
  });
  const showApprovals = orgWide || hasTeam || (sentToMe?.length ?? 0) > 0;
  const [tab, setTab] = useState<'me' | 'approvals' | 'employees'>('me');
  const items: { key: 'me' | 'approvals' | 'employees'; label: string }[] = [
    { key: 'me', label: 'My Leave' },
    ...(showApprovals ? [{ key: 'approvals' as const, label: orgWide ? 'Approvals' : 'Team approvals' }] : []),
    ...(orgWide ? [{ key: 'employees' as const, label: 'Employees' }] : []),
  ];

  return (
    <div>
      <PageHeader
        title="Leave"
        subtitle="Apply for and track time off"
        below={items.length > 1 ? (
          <Tabs<'me' | 'approvals' | 'employees'>
            aria-label="Leave views"
            variant="segmented"
            value={tab}
            onChange={setTab}
            items={items}
          />
        ) : undefined}
      />

      <PageBody width="full" className="max-w-4xl mx-auto">
        {tab === 'approvals' && showApprovals ? <Approvals orgWide={orgWide} /> : tab === 'employees' && orgWide ? <EmployeeLeave /> : <MyLeave />}
      </PageBody>
    </div>
  );
}
