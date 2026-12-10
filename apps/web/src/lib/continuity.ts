import type {
  ContinuityStatus,
  EmergencyCode,
  EmergencyRequestSummary,
  ExportFinishedRequest,
  KitResponse,
  MakeKitRequest,
  RecoveryCodeCheckResponse,
  RestoreDrillSummary,
  StepUpRequest,
  UpdateEmergencyContactRequest,
} from '@memory-vault/shared';
import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { api } from './api';

/** Settings › Backup & recovery: exports, the kit, the restore drill and emergency access. */
export const continuityQueries = {
  status: () =>
    queryOptions({
      queryKey: ['continuity'],
      queryFn: () => api<ContinuityStatus>('/continuity'),
      staleTime: 60_000,
    }),
  /** Every two seconds while the drill's checks run. */
  latestDrill: () =>
    queryOptions({
      queryKey: ['continuity', 'drill'],
      queryFn: async () =>
        (await api<{ drill: RestoreDrillSummary | null }>('/continuity/drills/latest')).drill,
      refetchInterval: (query) => (query.state.data?.status === 'running' ? 2000 : false),
    }),
};

const refresh = (queryClient: QueryClient) => queryClient.invalidateQueries({ queryKey: ['continuity'] });

export const continuity = {
  async recordExport(queryClient: QueryClient, record: ExportFinishedRequest) {
    await api('/continuity/exports', { method: 'POST', body: record });
    await refresh(queryClient);
  },
  async makeKit(queryClient: QueryClient, request: MakeKitRequest): Promise<KitResponse> {
    const kit = await api<KitResponse>('/continuity/kit', { method: 'POST', body: request });
    await refresh(queryClient);
    void queryClient.invalidateQueries({ queryKey: ['me'] });
    return kit;
  },
  checkRecoveryCode: (code: string) =>
    api<RecoveryCodeCheckResponse>('/continuity/recovery-code/check', { method: 'POST', body: { code } }),
  async startDrill(queryClient: QueryClient): Promise<RestoreDrillSummary> {
    const drill = await api<RestoreDrillSummary>('/continuity/drills', { method: 'POST' });
    queryClient.setQueryData(['continuity', 'drill'], drill);
    await refresh(queryClient);
    return drill;
  },
  async completeDrill(
    queryClient: QueryClient,
    drillId: string,
    body: { kit: 'code' | 'location'; sampleExport: { files: number; failed: number } | 'skipped' },
  ) {
    const drill = await api<RestoreDrillSummary>(`/continuity/drills/${drillId}/complete`, {
      method: 'POST',
      body,
    });
    queryClient.setQueryData(['continuity', 'drill'], drill);
    await refresh(queryClient);
    return drill;
  },
  async snoozeDrill(queryClient: QueryClient) {
    await api('/continuity/drill/snooze', { method: 'POST' });
    await refresh(queryClient);
  },

  async addContact(
    queryClient: QueryClient,
    body: { name: string; waitDays: number; stepUp: StepUpRequest },
  ): Promise<EmergencyCode> {
    const code = await api<EmergencyCode>('/continuity/emergency/contacts', { method: 'POST', body });
    await refresh(queryClient);
    return code;
  },
  async updateContact(queryClient: QueryClient, id: string, body: UpdateEmergencyContactRequest) {
    await api(`/continuity/emergency/contacts/${id}`, { method: 'PATCH', body });
    await refresh(queryClient);
  },
  async removeContact(queryClient: QueryClient, id: string) {
    await api(`/continuity/emergency/contacts/${id}`, { method: 'DELETE' });
    await refresh(queryClient);
  },
  async newCode(queryClient: QueryClient, id: string, stepUp: StepUpRequest): Promise<EmergencyCode> {
    const code = await api<EmergencyCode>(`/continuity/emergency/contacts/${id}/code`, {
      method: 'POST',
      body: { stepUp },
    });
    await refresh(queryClient);
    return code;
  },
  async answer(
    queryClient: QueryClient,
    requestId: string,
    action: 'deny' | 'allow' | 'end',
    stepUp?: StepUpRequest,
  ): Promise<EmergencyRequestSummary> {
    const result = await api<EmergencyRequestSummary>(
      `/continuity/emergency/requests/${requestId}/${action}`,
      {
        method: 'POST',
        body: stepUp ? { stepUp } : {},
      },
    );
    await refresh(queryClient);
    return result;
  },
};

/**
 * Secrets for the kit page, held in memory only: gone on reload, never stored anywhere.
 * `letters` prints only contact letters (a code just made for one contact).
 */
export interface PendingKit {
  kit: KitResponse;
  only: 'everything' | 'letters';
}
let pendingKit: PendingKit | null = null;
export const kitSecrets = {
  set: (kit: KitResponse, only: PendingKit['only'] = 'everything') => {
    pendingKit = { kit, only };
  },
  take: (): PendingKit | null => pendingKit,
  clear: () => {
    pendingKit = null;
  },
};
