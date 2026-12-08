import { useOrgSettings } from '../api/org';
import { formatCurrency, formatDate, formatDateTime, formatTime, currencySymbol } from '../utils/format';

/**
 * The one-stop hook for org-aware formatting — wraps useOrgSettings() so
 * call sites don't each need their own query + "what if it hasn't loaded
 * yet" fallback. Defaults to USD/UTC while the org settings query is still
 * in flight (its own staleTime is generous, so in practice this only ever
 * shows briefly on a hard page reload) rather than showing nothing.
 */
/** The calendar date (YYYY-MM-DD) at `at` in `timezone` — "today" as the server stores it, not the UTC date. */
export function dateKeyIn(timezone: string, at: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  } catch {
    return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  }
}

/** Salaries are stored in INR unless a salary row says otherwise (the server's default). */
export const PAYROLL_DEFAULT_CURRENCY = 'INR';

export function useFormat() {
  const { data: org } = useOrgSettings();
  const currency = org?.currency || 'USD';
  const timezone = org?.timezone || 'UTC';

  return {
    currency,
    timezone,
    /** Today's date (YYYY-MM-DD) in the organisation's time zone. */
    todayKey: (at: Date = new Date()) => dateKeyIn(timezone, at),
    symbol: currencySymbol(currency),
    money: (value: number | string | null | undefined) => formatCurrency(value, currency),
    /**
     * Money in a record's own currency. Payroll uses this: salaries and payslips
     * store their currency (INR by default), which can differ from the
     * organisation's display currency.
     */
    moneyIn: (value: number | string | null | undefined, recordCurrency?: string | null) => formatCurrency(value, recordCurrency || PAYROLL_DEFAULT_CURRENCY),
    date: (value: string | number | Date | null | undefined) => formatDate(value, timezone),
    dateTime: (value: string | number | Date | null | undefined) => formatDateTime(value, timezone),
    time: (value: string | number | Date | null | undefined) => formatTime(value, timezone),
  };
}
