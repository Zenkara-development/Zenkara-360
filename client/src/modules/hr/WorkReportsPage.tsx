import { useEffect, useState } from 'react';
import { ClipboardList, Users2, Send, Save, CheckCircle2, RotateCcw, Clock, AlertCircle, CircleDashed } from 'lucide-react';
import {
  PageHeader, PageBody, Card, Tabs, Button, Modal, Badge, EmptyState, Alert,
  Field, Input, Select, Textarea, FormError, SkeletonTable, StatTile,
} from '../../shared/components';
import { useAuth } from '../../contexts/AuthContext';
import { useMyPermissions, useOrgWide } from '../../api/work';
import {
  useMyReportForPeriod, useMyReports, useSaveMyReport, useTeamReports, usePendingReviews,
  useWorkReport, useReviewReport,
  type WorkReportType, type WorkReportStatus,
} from '../../api/workReports';

/**
 * Work reports flow up the reporting line: Team Member → Team Lead → Manager →
 * … Each person writes a daily or weekly report and submits it to their
 * reporting manager, who approves it or sends it back with a comment.
 */

const todayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const STATUS: Record<WorkReportStatus | 'NOT_SUBMITTED', { label: string; variant: 'gray' | 'blue' | 'green' | 'orange' | 'yellow' }> = {
  NOT_SUBMITTED: { label: 'Not submitted', variant: 'gray' },
  DRAFT: { label: 'Draft', variant: 'yellow' },
  SUBMITTED: { label: 'Waiting for review', variant: 'blue' },
  APPROVED: { label: 'Approved', variant: 'green' },
  CHANGES_REQUESTED: { label: 'Changes requested', variant: 'orange' },
};

const errText = (err: any, fallback: string) => err?.response?.data?.error || fallback;

const periodLabel = (type: WorkReportType, periodStart: string) =>
  type === 'WEEKLY' ? `Week of ${periodStart}` : periodStart;

function TypeAndDate({
  type, setType, date, setDate,
}: { type: WorkReportType; setType: (t: WorkReportType) => void; date: string; setDate: (d: string) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Tabs<WorkReportType>
        aria-label="Report type"
        variant="pill"
        value={type}
        onChange={setType}
        items={[{ key: 'DAILY', label: 'Daily' }, { key: 'WEEKLY', label: 'Weekly' }]}
      />
      <Input type="date" className="!w-auto" value={date} max={todayKey()} onChange={e => setDate(e.target.value || todayKey())} />
    </div>
  );
}

// ─── My report ────────────────────────────────────────────────────────────────

function MyReportPanel() {
  const [type, setType] = useState<WorkReportType>('DAILY');
  const [date, setDate] = useState(todayKey());
  const { data, isLoading, error: loadError } = useMyReportForPeriod(type, date);
  const history = useMyReports();
  const save = useSaveMyReport();
  const [form, setForm] = useState({ summary: '', plans: '', blockers: '', hoursWorked: '' });
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');

  const report = data?.report ?? null;
  const locked = report?.status === 'SUBMITTED' || report?.status === 'APPROVED';

  useEffect(() => {
    setForm({
      summary: report?.summary ?? '',
      plans: report?.plans ?? '',
      blockers: report?.blockers ?? '',
      hoursWorked: report?.hoursWorked != null ? String(report.hoursWorked) : '',
    });
    setError('');
    setSaved('');
  }, [report?.id, report?.status, type, date]);

  const doSave = (submit: boolean) => {
    setError('');
    setSaved('');
    save.mutate(
      {
        type, date, summary: form.summary,
        plans: form.plans || null, blockers: form.blockers || null,
        hoursWorked: form.hoursWorked === '' ? null : Number(form.hoursWorked),
        submit,
      },
      {
        onSuccess: () => setSaved(submit ? 'Submitted — your manager has been notified.' : 'Draft saved.'),
        onError: (err: any) => setError(errText(err, 'Could not save your report.')),
      },
    );
  };

  if (loadError) {
    return <Alert tone="warning" title="Work reports aren't available">{errText(loadError, 'Could not load your report.')}</Alert>;
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <TypeAndDate type={type} setType={setType} date={date} setDate={setDate} />
          {report && <Badge variant={STATUS[report.status].variant}>{STATUS[report.status].label}</Badge>}
        </div>

        {isLoading ? (
          <SkeletonTable rows={4} />
        ) : (
          <>
            <p className="text-[12.5px] text-fg-muted mb-3">
              {data?.periodStart && <span className="font-medium text-fg">{periodLabel(type, data.periodStart)}</span>}
              {' · '}
              {data?.reportsTo
                ? <>Goes to <span className="font-medium text-fg">{data.reportsTo.displayName}</span>{data.reportsTo.designation ? ` (${data.reportsTo.designation})` : ''}</>
                : 'You have no reporting manager — HR can still see your reports.'}
            </p>

            {report?.status === 'CHANGES_REQUESTED' && (
              <Alert tone="warning" title={`${report.reviewer?.displayName ?? 'Your manager'} asked for changes`} className="mb-3">
                {report.reviewComment}
              </Alert>
            )}
            {report?.status === 'APPROVED' && report.reviewComment && (
              <Alert tone="success" title="Approved" className="mb-3">{report.reviewComment}</Alert>
            )}

            <div className="space-y-3">
              <Field label="What did you work on?" required>
                <Textarea rows={5} disabled={locked} value={form.summary} onChange={e => setForm({ ...form, summary: e.target.value })}
                  placeholder="Tasks finished, progress made, tickets closed…" />
              </Field>
              <Field label={type === 'WEEKLY' ? 'Plans for next week' : 'Plans for tomorrow'}>
                <Textarea rows={3} disabled={locked} value={form.plans} onChange={e => setForm({ ...form, plans: e.target.value })} />
              </Field>
              <Field label="Blockers / help needed">
                <Textarea rows={2} disabled={locked} value={form.blockers} onChange={e => setForm({ ...form, blockers: e.target.value })} />
              </Field>
              <Field label="Hours worked">
                <Input type="number" min={0} step={0.5} className="!w-32" disabled={locked} value={form.hoursWorked}
                  onChange={e => setForm({ ...form, hoursWorked: e.target.value })} />
              </Field>
            </div>

            {error && <FormError className="mt-3">{error}</FormError>}
            {saved && <p className="mt-3 text-[12.5px] text-success-fg">{saved}</p>}

            {!locked ? (
              <div className="flex flex-wrap gap-2 mt-4">
                <Button variant="secondary" icon={<Save size={13} />} loading={save.isPending} disabled={!form.summary.trim()} onClick={() => doSave(false)}>
                  Save draft
                </Button>
                <Button icon={<Send size={13} />} loading={save.isPending} disabled={!form.summary.trim()} onClick={() => doSave(true)}>
                  {report?.status === 'CHANGES_REQUESTED' ? 'Resubmit' : 'Submit'}
                </Button>
              </div>
            ) : (
              <p className="mt-4 text-[12.5px] text-fg-muted">
                {report?.status === 'APPROVED' ? 'This report is approved.' : 'Submitted — you can edit it again if changes are requested.'}
              </p>
            )}
          </>
        )}
      </Card>

      <Card padding="none" className="overflow-hidden self-start">
        <p className="px-4 pt-3 pb-2 text-[11px] font-semibold uppercase tracking-wider text-fg-subtle">My recent reports</p>
        {!history.data?.data.length ? (
          <p className="px-4 pb-4 text-[12.5px] text-fg-muted">Nothing yet.</p>
        ) : (
          history.data.data.map(r => (
            <button key={r.id} type="button"
              onClick={() => { setType(r.type); setDate(r.periodStart); }}
              className="w-full text-left flex items-center justify-between gap-2 px-4 py-2.5 border-t border-line-subtle hover:bg-surface-hover">
              <span className="text-[12.5px] text-fg truncate">
                {r.type === 'WEEKLY' ? 'Weekly · ' : ''}{r.periodStart}
              </span>
              <Badge size="sm" variant={STATUS[r.status].variant}>{STATUS[r.status].label}</Badge>
            </button>
          ))
        )}
      </Card>
    </div>
  );
}

// ─── Team ─────────────────────────────────────────────────────────────────────

function ReviewModal({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { data: r, isLoading } = useWorkReport(id);
  const review = useReviewReport();
  const [comment, setComment] = useState('');
  const [error, setError] = useState('');
  useEffect(() => { setComment(''); setError(''); }, [id]);

  const act = (action: 'APPROVE' | 'REQUEST_CHANGES') => {
    setError('');
    review.mutate({ id: id!, action, comment: comment.trim() || undefined }, {
      onSuccess: onClose,
      onError: (err: any) => setError(errText(err, 'Could not save the review.')),
    });
  };

  return (
    <Modal
      open={!!id}
      onClose={onClose}
      title={r ? `${r.employee.displayName} — ${periodLabel(r.type, r.periodStart)}` : 'Work report'}
      icon={<ClipboardList size={16} />}
      footer={r?.canReview ? (
        <>
          <Button variant="secondary" icon={<RotateCcw size={13} />} loading={review.isPending} onClick={() => act('REQUEST_CHANGES')}>
            Request changes
          </Button>
          <Button icon={<CheckCircle2 size={13} />} loading={review.isPending} onClick={() => act('APPROVE')}>
            Approve
          </Button>
        </>
      ) : <Button variant="secondary" onClick={onClose}>Close</Button>}
    >
      {isLoading || !r ? <SkeletonTable rows={3} /> : (
        <div className="space-y-3 text-[13px]">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={STATUS[r.status].variant}>{STATUS[r.status].label}</Badge>
            {r.employee.designation && <span className="text-fg-muted">{r.employee.designation}</span>}
            {r.hoursWorked != null && <span className="text-fg-muted">· {r.hoursWorked} h</span>}
          </div>
          <Section title="Worked on">{r.summary}</Section>
          {r.plans && <Section title="Plans">{r.plans}</Section>}
          {r.blockers && <Section title="Blockers">{r.blockers}</Section>}
          {r.reviewComment && <Section title={`Review comment${r.reviewer ? ` — ${r.reviewer.displayName}` : ''}`}>{r.reviewComment}</Section>}
          {r.canReview && (
            <Field label="Comment (required when requesting changes)">
              <Textarea rows={3} value={comment} onChange={e => setComment(e.target.value)} />
            </Field>
          )}
          {error && <FormError>{error}</FormError>}
        </div>
      )}
    </Modal>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-[11px] font-semibold uppercase tracking-wider text-fg-subtle mb-1">{title}</p>
      <p className="whitespace-pre-wrap text-fg">{children}</p>
    </div>
  );
}

function TeamPanel({ orgWide }: { orgWide: boolean }) {
  const [type, setType] = useState<WorkReportType>('DAILY');
  const [date, setDate] = useState(todayKey());
  const [scope, setScope] = useState<'direct' | 'chain' | 'org'>('direct');
  const [openId, setOpenId] = useState<string | null>(null);
  const { data, isLoading, error } = useTeamReports(type, date, scope);
  const pending = usePendingReviews();

  return (
    <>
      {!!pending.data?.total && (
        <Alert tone="accent" title={`${pending.data.total} report${pending.data.total === 1 ? '' : 's'} waiting for your review`} className="mb-4">
          <div className="flex flex-wrap gap-2 mt-1">
            {pending.data.data.slice(0, 8).map(r => (
              <Button key={r.id} size="xs" variant="secondary" onClick={() => setOpenId(r.id)}>
                {r.employee.displayName} · {periodLabel(r.type, r.periodStart)}
              </Button>
            ))}
          </div>
        </Alert>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <TypeAndDate type={type} setType={setType} date={date} setDate={setDate} />
        <Select className="!w-auto" value={scope} onChange={e => setScope(e.target.value as any)} aria-label="Whose reports">
          <option value="direct">My direct reports</option>
          <option value="chain">Everyone under me</option>
          {orgWide && <option value="org">Whole organization</option>}
        </Select>
      </div>

      {error ? (
        <Alert tone="warning" title="Work reports aren't available">{errText(error, 'Could not load team reports.')}</Alert>
      ) : isLoading ? <SkeletonTable rows={5} /> : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
            <StatTile label="Waiting for review" value={data?.counts.SUBMITTED ?? 0} icon={<Clock size={16} />} />
            <StatTile label="Approved" value={data?.counts.APPROVED ?? 0} icon={<CheckCircle2 size={16} />} />
            <StatTile label="Changes requested" value={data?.counts.CHANGES_REQUESTED ?? 0} icon={<AlertCircle size={16} />} />
            <StatTile label="Not submitted" value={data?.counts.NOT_SUBMITTED ?? 0} icon={<CircleDashed size={16} />} />
          </div>

          {!data?.rows.length ? (
            <EmptyState icon={<Users2 />} title="Nobody here yet"
              description={scope === 'direct' ? 'Nobody reports to you directly. HR sets reporting managers on the People page.' : 'No one in this view.'} />
          ) : (
            <Card padding="none" className="overflow-hidden">
              {data.rows.map(row => (
                <button key={row.employee.id} type="button" disabled={!row.report}
                  onClick={() => row.report && setOpenId(row.report.id)}
                  className="w-full text-left flex items-center gap-3 px-4 py-3 border-b border-line-subtle last:border-0 enabled:hover:bg-surface-hover disabled:cursor-default">
                  <div className="min-w-0 flex-1">
                    <p className="text-[13.5px] font-medium text-fg truncate">{row.employee.displayName}</p>
                    <p className="text-[11px] text-fg-subtle truncate">
                      {row.employee.designation || row.employee.employeeCode}
                      {scope !== 'direct' && row.employee.manager ? ` · reports to ${row.employee.manager.displayName}` : ''}
                      {row.report?.hoursWorked != null ? ` · ${row.report.hoursWorked} h` : ''}
                    </p>
                  </div>
                  <Badge variant={STATUS[row.status].variant}>{STATUS[row.status].label}</Badge>
                </button>
              ))}
            </Card>
          )}
        </>
      )}
      <ReviewModal id={openId} onClose={() => setOpenId(null)} />
    </>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function WorkReportsPage() {
  const { user } = useAuth();
  const { data: perms } = useMyPermissions();
  const orgWide = useOrgWide(user?.role, 'hr.workreport.read');
  const showTeam = orgWide || (perms?.directReports ?? 0) > 0;
  const [tab, setTab] = useState<'mine' | 'team'>('mine');

  return (
    <div className="flex flex-col h-full">
      <PageHeader
        title="Work Reports"
        subtitle="Daily and weekly reports that go up the reporting line — to your Team Lead, Manager and above."
        below={showTeam ? (
          <Tabs<'mine' | 'team'>
            aria-label="Work report views"
            variant="segmented"
            value={tab}
            onChange={setTab}
            items={[
              { key: 'mine', label: 'My report', icon: <ClipboardList size={12} /> },
              { key: 'team', label: 'Team', icon: <Users2 size={12} /> },
            ]}
          />
        ) : undefined}
      />
      <div className="flex-1 overflow-auto">
        <PageBody width="full">
          {tab === 'team' && showTeam ? <TeamPanel orgWide={orgWide} /> : <MyReportPanel />}
        </PageBody>
      </div>
    </div>
  );
}
