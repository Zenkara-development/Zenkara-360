import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from './client';

export type WorkReportType = 'DAILY' | 'WEEKLY';
export type WorkReportStatus = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'CHANGES_REQUESTED';

export interface PersonRef { id: string; displayName: string; designation: string | null }

export interface WorkReport {
  id: string;
  type: WorkReportType;
  periodStart: string; // YYYY-MM-DD
  summary: string;
  plans: string | null;
  blockers: string | null;
  hoursWorked: number | null;
  status: WorkReportStatus;
  submittedAt: string | null;
  reviewedAt: string | null;
  reviewComment: string | null;
  employee: PersonRef & { employeeCode: string };
  reviewer: PersonRef | null;
  canReview?: boolean;
}

export interface TeamRow {
  employee: PersonRef & { employeeCode: string; manager: { id: string; displayName: string } | null };
  report: WorkReport | null;
  status: WorkReportStatus | 'NOT_SUBMITTED';
}

const KEY = ['work-reports'];

export const useMyReportForPeriod = (type: WorkReportType, date: string) =>
  useQuery<{ type: WorkReportType; periodStart: string; report: WorkReport | null; reportsTo: PersonRef | null }>({
    queryKey: [...KEY, 'mine', type, date],
    queryFn: () => api.get('/work-reports/mine/current', { params: { type, date } }).then(r => r.data),
    retry: false,
  });

export const useMyReports = () =>
  useQuery<{ data: WorkReport[] }>({
    queryKey: [...KEY, 'mine', 'list'],
    queryFn: () => api.get('/work-reports/mine', { params: { limit: 30 } }).then(r => r.data),
    retry: false,
  });

export const useSaveMyReport = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      type: WorkReportType; date: string; summary: string;
      plans?: string | null; blockers?: string | null; hoursWorked?: number | null; submit?: boolean;
    }) => api.put('/work-reports/mine', body).then(r => r.data as WorkReport),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
};

export const useTeamReports = (type: WorkReportType, date: string, scope: 'direct' | 'chain' | 'org', enabled = true) =>
  useQuery<{ rows: TeamRow[]; counts: Record<string, number>; orgWide: boolean; periodStart: string }>({
    queryKey: [...KEY, 'team', type, date, scope],
    queryFn: () => api.get('/work-reports/team', { params: { type, date, scope } }).then(r => r.data),
    enabled,
    retry: false,
  });

export const usePendingReviews = () =>
  useQuery<{ data: WorkReport[]; total: number }>({
    queryKey: [...KEY, 'pending'],
    queryFn: () => api.get('/work-reports/pending').then(r => r.data),
    retry: false,
  });

export const useWorkReport = (id: string | null) =>
  useQuery<WorkReport>({
    queryKey: [...KEY, 'one', id],
    queryFn: () => api.get(`/work-reports/${id}`).then(r => r.data),
    enabled: !!id,
  });

export const useReviewReport = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action, comment }: { id: string; action: 'APPROVE' | 'REQUEST_CHANGES'; comment?: string }) =>
      api.post(`/work-reports/${id}/review`, { action, comment }).then(r => r.data as WorkReport),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
};
