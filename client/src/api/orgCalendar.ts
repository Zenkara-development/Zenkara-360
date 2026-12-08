import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from './client';

export type FeedKind = 'HOLIDAY' | 'EVENT' | 'LEAVE' | 'BIRTHDAY' | 'ANNIVERSARY';
export type EventCategory = 'COMPANY' | 'MEETING' | 'TRAINING' | 'CELEBRATION' | 'DEADLINE' | 'OTHER';

export interface FeedItem {
  id: string;
  kind: FeedKind;
  title: string;
  start: string; // YYYY-MM-DD
  end: string;   // inclusive
  allDay: boolean;
  startTime?: string | null;
  endTime?: string | null;
  category?: EventCategory;
  subtitle?: string | null;
  employeeId?: string;
}

export interface CalendarFeed {
  from: string;
  to: string;
  items: FeedItem[];
  canManageEvents: boolean;
  canManageHolidays: boolean;
  showsBirthdays: boolean;
}

export interface OrgEvent {
  id: string;
  title: string;
  description: string | null;
  category: EventCategory;
  startDate: string;
  endDate: string;
  allDay: boolean;
  startTime: string | null;
  endTime: string | null;
  venue: string | null;
  departmentIds: string[];
  locationIds: string[];
  createdByName?: string | null;
  departments?: { id: string; name: string }[];
  locations?: { id: string; name: string }[];
  canManage?: boolean;
}

export interface EventInput {
  title: string;
  description?: string | null;
  category: EventCategory;
  startDate: string;
  endDate?: string | null;
  allDay: boolean;
  startTime?: string | null;
  endTime?: string | null;
  venue?: string | null;
  departmentIds: string[];
  locationIds: string[];
  notify: boolean;
}

const KEY = ['org-calendar'];

export const useCalendarFeed = (from: string, to: string) =>
  useQuery<CalendarFeed>({
    queryKey: [...KEY, 'feed', from, to],
    queryFn: () => api.get('/hr/calendar', { params: { from, to } }).then(r => r.data),
    retry: false,
  });

export const useOrgEvent = (id: string | null) =>
  useQuery<OrgEvent>({
    queryKey: [...KEY, 'event', id],
    queryFn: () => api.get(`/hr/calendar/events/${id}`).then(r => r.data),
    enabled: !!id,
  });

export const useSaveOrgEvent = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: EventInput & { id?: string }) =>
      (id ? api.put(`/hr/calendar/events/${id}`, body) : api.post('/hr/calendar/events', body))
        .then(r => r.data as OrgEvent & { notified: number }),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
};

export const useDeleteOrgEvent = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/hr/calendar/events/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
};
