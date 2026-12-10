import type { StatsResponse } from '@memory-vault/shared';
import { queryOptions } from '@tanstack/react-query';
import { api } from './api';

/** The Storage page: counts, sizes, S3 tiers and the monthly cost. */
export const statsQueries = {
  get: () =>
    queryOptions({
      queryKey: ['stats'],
      queryFn: () => api<StatsResponse>('/stats'),
      staleTime: 60_000,
    }),
};
