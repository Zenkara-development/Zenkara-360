import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { IconButton, Alert, SkeletonTable, Badge } from '../../../shared/components';
import { useRegister, STATUS_LABEL, STATUS_CLASS } from '../../../api/attendanceAdmin';
import { useFormat } from '../../../hooks/useFormat';

function monthKey(d: Date) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; }
function shiftMonth(m: string, delta: number) { const [y, mo] = m.split('-').map(Number); return monthKey(new Date(y, mo - 1 + delta, 1)); }
function monthLabel(m: string) { const [y, mo] = m.split('-').map(Number); return new Date(y, mo - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }); }
const dur = (m: number) => (m ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : '—');

/**
 * One person's attendance, day by day: check-in, check-out, hours worked,
 * late / early minutes, overtime, the status the policy gave the day, and the
 * paid share payroll uses. Month at a time.
 */
export function EmployeeAttendanceHistory({ userId }: { userId: string }) {
  const [month, setMonth] = useState(monthKey(new Date()));
  const { data, isLoading, isError } = useRegister(month, userId);
  const fmt = useFormat();
  const row = data?.rows?.[0];
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  // Days that have happened (today counts once it's closed). Totals use only
  // these, so the rest of the current month doesn't show as absent.
  const inProgress = (d: { date: string; lastOutAt: string | null; firstInAt: string | null }) => d.date === today && !!d.firstInAt && !d.lastOutAt;
  const past = (row?.days ?? []).filter(d => d.date < today || (d.date === today && !inProgress(d) && !!d.firstInAt));
  const worked = past.filter(d => d.status !== 'WEEK_OFF' && d.status !== 'HOLIDAY');
  const count = (...st: string[]) => worked.filter(d => st.includes(d.status)).length;
  const paid = Math.round(worked.reduce((s, d) => s + Number(d.paidFraction), 0) * 10) / 10;
  const lop = Math.round((worked.length - paid) * 10) / 10;
  const time = (iso: string | null) => (iso ? fmt.time(iso) : '—');

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[12px] text-fg-muted">{row ? `Shift group: ${row.policyGroup}` : ' '}</p>
        <div className="flex items-center gap-1">
          <IconButton label="Previous month" icon={<ChevronLeft size={15} />} onClick={() => setMonth(m => shiftMonth(m, -1))} />
          <span className="text-[13px] font-medium text-fg min-w-[8.5rem] text-center">{monthLabel(month)}</span>
          <IconButton label="Next month" icon={<ChevronRight size={15} />} onClick={() => setMonth(m => shiftMonth(m, 1))} />
        </div>
      </div>

      {isLoading ? <SkeletonTable rows={6} /> : isError ? (
        <Alert tone="danger">Could not load attendance for this person.</Alert>
      ) : !row ? (
        <Alert tone="info">No attendance for this month.</Alert>
      ) : (
        <>
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
            {[
              ['Working days so far', worked.length],
              ['Present', count('PRESENT', 'LATE', 'WFH')],
              ['Late', count('LATE')],
              ['Half / absent', `${count('HALF_DAY')} / ${count('ABSENT')}`],
              ['Leave', count('LEAVE', 'UNPAID_LEAVE')],
              ['Paid days', paid],
            ].map(([label, value]) => (
              <div key={label as string} className="rounded-md bg-surface-sunken px-2.5 py-2">
                <p className="text-[10.5px] uppercase tracking-wide text-fg-subtle">{label}</p>
                <p className="text-[15px] font-semibold text-fg">{value}</p>
              </div>
            ))}
          </div>
          {(lop > 0 || count('LATE') > 0) && (
            <p className="text-[12px] text-fg-muted">
              {lop > 0 && <>Unpaid days so far: <strong className="text-danger">{lop}</strong> (deducted in payroll). </>}
              {count('LATE') > 0 && <>{count('LATE')} late arrival{count('LATE') === 1 ? '' : 's'} so far; lates beyond the monthly allowance are converted by the shift group's rule at payroll time.</>}
            </p>
          )}

          <div className="overflow-x-auto rounded-md border border-line-subtle">
            <table className="w-full text-[12.5px]">
              <thead className="bg-surface-sunken text-fg-muted">
                <tr>
                  {['Date', 'Status', 'Check in', 'Check out', 'Worked', 'Late', 'Early', 'Overtime', 'Pay', 'Note'].map(h => (
                    <th key={h} className="text-left font-medium px-2.5 py-1.5 whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {row.days.filter(d => d.date <= today).slice().reverse().map(d => {
                  const off = d.status === 'WEEK_OFF' || d.status === 'HOLIDAY';
                  return (
                    <tr key={d.date} className={`border-t border-line-subtle ${off ? 'text-fg-subtle' : 'text-fg'}`}>
                      <td className="px-2.5 py-1.5 whitespace-nowrap">
                        {new Date(`${d.date}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}
                      </td>
                      <td className="px-2.5 py-1.5 whitespace-nowrap">
                        {inProgress(d)
                          ? <span className="inline-block rounded px-1.5 py-0.5 text-[11px] font-medium bg-accent-soft text-accent">In progress</span>
                          : <span className={`inline-block rounded px-1.5 py-0.5 text-[11px] font-medium ${STATUS_CLASS[d.status]}`}>{STATUS_LABEL[d.status]}</span>}
                        {d.source === 'MANUAL' && <Badge size="sm" variant="purple" className="ml-1">HR edit</Badge>}
                      </td>
                      <td className="px-2.5 py-1.5 whitespace-nowrap">{time(d.firstInAt)}</td>
                      <td className="px-2.5 py-1.5 whitespace-nowrap">{time(d.lastOutAt)}</td>
                      <td className="px-2.5 py-1.5 whitespace-nowrap">{dur(d.workedMinutes)}</td>
                      <td className={`px-2.5 py-1.5 whitespace-nowrap ${d.lateMinutes ? 'text-warning' : ''}`}>{dur(d.lateMinutes)}</td>
                      <td className={`px-2.5 py-1.5 whitespace-nowrap ${d.earlyMinutes ? 'text-warning' : ''}`}>{dur(d.earlyMinutes)}</td>
                      <td className="px-2.5 py-1.5 whitespace-nowrap">{dur(d.overtimeMinutes)}</td>
                      <td className="px-2.5 py-1.5 whitespace-nowrap">{off || inProgress(d) ? '—' : Number(d.paidFraction) === 1 ? 'Full' : Number(d.paidFraction) === 0 ? <span className="text-danger">None</span> : <span className="text-warning">Half</span>}</td>
                      <td className="px-2.5 py-1.5 text-fg-muted max-w-[16rem] truncate" title={d.notes || d.reason || ''}>{inProgress(d) ? 'Checked in, not checked out yet' : d.notes || d.reason || ''}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
