// Missed punch / WFH / on-duty / early check-out requests: the employee's own list + a form,
// and the approvals queue for whoever is above them (or HR / admins).
import { useState } from 'react';
import { ClipboardCheck, Plus, Check, X, Clock3, CheckCircle2 } from 'lucide-react';
import {
  Card, CardHeader, Button, Modal, Field, Input, Select, Textarea, Alert, SkeletonTable, EmptyState, StatusBadge, approvalStatusVariant, Avatar,
} from '../../../shared/components';
import {
  useAttendanceRequests, useCreateAttendanceRequest, useCancelAttendanceRequest, useDecideAttendanceRequest,
  REQUEST_LABEL, type AttendanceRequest, type AttendanceRequestType,
} from '../../../api/attendanceAdmin';
import { useFormat } from '../../../hooks/useFormat';

const errText = (err: any, fallback: string) => err?.response?.data?.error || fallback;
const todayKey = () => { const d = new Date(); const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
/** "2026-12-03" + "09:30" in the browser's time zone → ISO */
const toIso = (date: string, time: string) => (time ? new Date(`${date}T${time}`).toISOString() : null);

export function RequestModal({ onClose, initialType = 'MISSED_PUNCH' }: { onClose: () => void; initialType?: AttendanceRequestType }) {
  const create = useCreateAttendanceRequest();
  const [type, setType] = useState<AttendanceRequestType>(initialType);
  const [date, setDate] = useState(todayKey());
  const [inTime, setInTime] = useState('');
  const [outTime, setOutTime] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');

  function submit() {
    setError('');
    let checkOutAt = toIso(date, outTime);
    // Check-out past midnight (night shift): roll to the next day.
    if (inTime && outTime && outTime <= inTime && checkOutAt) checkOutAt = new Date(new Date(checkOutAt).getTime() + 86_400_000).toISOString();
    create.mutate(
      { type, date, reason, ...(type === 'MISSED_PUNCH' ? { checkInAt: toIso(date, inTime), checkOutAt } : type === 'EARLY_CHECKOUT' ? { checkOutAt: toIso(date, outTime) } : {}) },
      { onSuccess: onClose, onError: err => setError(errText(err, 'Could not send the request.')) },
    );
  }

  return (
    <Modal open onClose={onClose} title="New attendance request" icon={<ClipboardCheck size={16} />}
      footer={<>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button onClick={submit} loading={create.isPending} disabled={!date || reason.trim().length < 3 || (type === 'MISSED_PUNCH' && !inTime && !outTime) || (type === 'EARLY_CHECKOUT' && !outTime)}>{type === 'EARLY_CHECKOUT' ? 'Send to manager & HR' : 'Send to manager'}</Button>
      </>}>
      <div className="space-y-4">
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="What happened">
          <Select value={type} onChange={e => setType(e.target.value as AttendanceRequestType)}>
            <option value="MISSED_PUNCH">I forgot to check in or out (missed punch)</option>
            <option value="WFH">I worked from home</option>
            <option value="ON_DUTY">I was on duty outside (client visit, travel…)</option>
            <option value="COMP_OFF">I worked on a holiday / weekly off (comp-off)</option>
            <option value="EARLY_CHECKOUT">I need to leave early (early check-out permission)</option>
          </Select>
        </Field>
        <Field label="Date">
          <Input type="date" value={date} min={type === 'EARLY_CHECKOUT' ? todayKey() : undefined} max={type === 'MISSED_PUNCH' || type === 'COMP_OFF' ? todayKey() : undefined} onChange={e => setDate(e.target.value)} />
        </Field>
        {type === 'MISSED_PUNCH' && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Check-in time" hint="Leave empty if you did check in and only forgot to check out">
              <Input type="time" value={inTime} onChange={e => setInTime(e.target.value)} />
            </Field>
            <Field label="Check-out time">
              <Input type="time" value={outTime} onChange={e => setOutTime(e.target.value)} />
            </Field>
          </div>
        )}
        {type === 'EARLY_CHECKOUT' && (<>
          <Field label="I plan to leave at" hint="Once your manager or HR approves, you can check out from this time without giving a reason.">
            <Input type="time" value={outTime} onChange={e => setOutTime(e.target.value)} />
          </Field>
        </>)}
        {type === 'COMP_OFF' && <p className="text-xs text-fg-muted">Your sessions that day must be recorded (raise a missed punch first if one is missing). Approval adds 1 day of comp-off leave for a full day's work, ½ for a half day.</p>}
        <Field label="Reason">
          <Textarea rows={3} value={reason} onChange={e => setReason(e.target.value)} placeholder="A line for your manager" />
        </Field>
      </div>
    </Modal>
  );
}

function RequestLine({ r, showUser, actions }: { r: AttendanceRequest; showUser?: boolean; actions?: React.ReactNode }) {
  const { date, time } = useFormat();
  const t = (iso: string | null) => (iso ? time(iso) : '—');
  return (
    <div className="flex items-center justify-between gap-3 py-3 border-b border-line-subtle last:border-0 flex-wrap">
      <div className="min-w-0 flex items-start gap-2">
        {showUser && <Avatar name={r.user.name} src={r.user.avatarUrl ?? undefined} size="sm" />}
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            {showUser && <span className="font-medium text-fg text-sm">{r.user.name}</span>}
            <span className="text-xs px-2 py-0.5 rounded-badge bg-accent/10 text-accent">{REQUEST_LABEL[r.type]}</span>
            <StatusBadge value={r.status} map={approvalStatusVariant} dot />
          </div>
          <p className="text-xs text-fg-muted mt-1 tabular-nums">
            {date(r.date)}{r.type === 'MISSED_PUNCH' ? ` · in ${t(r.checkInAt)} · out ${t(r.checkOutAt)}` : r.type === 'EARLY_CHECKOUT' ? ` · leaving at ${t(r.checkOutAt)}` : ''}
          </p>
          <p className="text-xs text-fg-subtle mt-0.5">{r.reason}</p>
          {r.decider && r.status !== 'PENDING' && (
            <p className={`text-xs mt-0.5 ${r.status === 'REJECTED' ? 'text-danger' : 'text-fg-subtle'}`}>
              {r.status === 'APPROVED' ? 'Approved' : 'Rejected'} by {r.decider.name}{r.decisionNote ? `: ${r.decisionNote}` : ''}
            </p>
          )}
        </div>
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}

/** "My requests" card on the employee's own attendance tab. */
export function MyAttendanceRequests() {
  const { data, isLoading, isError, error } = useAttendanceRequests('mine');
  const cancel = useCancelAttendanceRequest();
  const [open, setOpen] = useState(false);
  return (
    <Card>
      <CardHeader
        title="Corrections & requests"
        subtitle="Missed a punch, worked from home, out on duty or need to leave early? Ask here — your manager or HR approves."
        className="mb-3"
        actions={<Button icon={<Plus size={14} />} onClick={() => setOpen(true)}>New request</Button>}
      />
      {isLoading ? <SkeletonTable rows={2} /> : isError ? <Alert tone="warning">{errText(error, 'Requests are unavailable right now.')}</Alert> : (data || []).length === 0 ? (
        <EmptyState compact icon={<ClipboardCheck />} title="No requests yet" description="Anything you send shows here with your manager's decision." />
      ) : (
        <div>{(data || []).map(r => (
          <RequestLine key={r.id} r={r} actions={r.status === 'PENDING' ? <Button size="xs" variant="ghost" onClick={() => cancel.mutate(r.id)}>Withdraw</Button> : undefined} />
        ))}</div>
      )}
      {open && <RequestModal onClose={() => setOpen(false)} />}
    </Card>
  );
}

/** Approvals queue: org-wide for HR / admins, your reports for a TL / manager. */
export function AttendanceRequestApprovals({ orgWide }: { orgWide: boolean }) {
  const { data, isLoading, isError, error } = useAttendanceRequests(orgWide ? 'org' : 'team');
  const decide = useDecideAttendanceRequest();
  const [rejecting, setRejecting] = useState<AttendanceRequest | null>(null);
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const pending = (data || []).filter(r => r.status === 'PENDING');
  const decided = (data || []).filter(r => r.status !== 'PENDING').slice(0, 50);
  const onError = (e: unknown) => setErr(errText(e, 'Could not save that decision.'));

  return (
    <div className="space-y-5">
      {err && <Alert tone="danger">{err}</Alert>}
      <Card>
        <CardHeader title={`Waiting for you (${pending.length})`} icon={<Clock3 size={14} />} subtitle="Approving a missed punch adds the session; WFH and on-duty days count as worked; an approved early check-out needs no reason at check-out." className="mb-3" />
        {isLoading ? <SkeletonTable rows={3} /> : isError ? <Alert tone="warning">{errText(error, 'Requests are unavailable right now.')}</Alert> : pending.length === 0 ? (
          <EmptyState compact icon={<CheckCircle2 />} title="All caught up" description="No attendance requests are waiting on you." />
        ) : (
          <div>{pending.map(r => (
            <RequestLine key={r.id} r={r} showUser actions={r.canDecide ? <>
              <Button size="xs" icon={<Check size={12} />} loading={decide.isPending && decide.variables?.id === r.id && decide.variables?.approve}
                onClick={() => { setErr(''); decide.mutate({ id: r.id, approve: true }, { onError }); }}>Approve</Button>
              <Button size="xs" variant="danger" icon={<X size={12} />} onClick={() => { setNote(''); setRejecting(r); }}>Reject</Button>
            </> : undefined} />
          ))}</div>
        )}
      </Card>
      {decided.length > 0 && (
        <Card>
          <CardHeader title="Recently decided" className="mb-3" />
          <div>{decided.map(r => <RequestLine key={r.id} r={r} showUser />)}</div>
        </Card>
      )}
      <Modal open={!!rejecting} onClose={() => setRejecting(null)} title="Reject request" size="sm"
        footer={<>
          <Button variant="secondary" onClick={() => setRejecting(null)}>Cancel</Button>
          <Button variant="danger" disabled={!note.trim()} loading={decide.isPending}
            onClick={() => rejecting && decide.mutate({ id: rejecting.id, approve: false, note }, { onSuccess: () => setRejecting(null), onError: e => { setRejecting(null); onError(e); } })}>Reject</Button>
        </>}>
        <Field label="Reason">
          <Textarea rows={3} value={note} onChange={e => setNote(e.target.value)} placeholder="Let them know why" autoFocus />
        </Field>
      </Modal>
    </div>
  );
}
