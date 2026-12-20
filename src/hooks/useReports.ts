import { useMutation } from '@tanstack/react-query';
import { apiClient } from '@/services/apiClient';
import { unwrap } from './helpers';
import type { ReportRangePayload, ExportReportPayload } from '@/services/contract';

export function useReport(token: string | null) {
  return useMutation({
    mutationFn: (payload: ReportRangePayload) => apiClient.getReport(token!, payload).then(unwrap),
  });
}

export function useExport(token: string | null) {
  return useMutation({
    mutationFn: (payload: ExportReportPayload) => apiClient.exportReport(token!, payload).then(unwrap),
  });
}
