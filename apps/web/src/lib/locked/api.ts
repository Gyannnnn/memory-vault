import type {
  ChangeLockedBundleRequest,
  CheckLockedTagsResponse,
  CreateLockedFolderRequest,
  CreateLockedUploadRequest,
  CreateLockedUploadResponse,
  ListPartsResponse,
  LockedContentResponse,
  LockedFilesResponse,
  LockedFileSummary,
  LockedFolderSummary,
  LockedFoldersResponse,
  PresignPartsResponse,
  UploadedPart,
} from '@memory-vault/shared';
import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

export interface SignedRequest {
  url: string;
  headers: Record<string, string>;
}

export const lockedQueries = {
  folders: () =>
    queryOptions({
      queryKey: ['locked', 'folders'],
      queryFn: async () => (await api<LockedFoldersResponse>('/locked/folders')).folders,
    }),
  files: (folderId: string, view: 'stored' | 'deleted' = 'stored') =>
    queryOptions({
      queryKey: ['locked', 'files', folderId, view],
      queryFn: async () =>
        (await api<LockedFilesResponse>(`/locked/folders/${folderId}/files?view=${view}`)).files,
      // The thumbnail links are signed for a few hours.
      staleTime: 30 * 60_000,
    }),
};

/** After a change: the folder list (counts, sizes) and the folder's files, and the Storage page. */
export async function refreshLocked(queryClient: QueryClient, folderId?: string) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['locked', 'folders'] }),
    folderId ? queryClient.invalidateQueries({ queryKey: ['locked', 'files', folderId] }) : null,
    queryClient.invalidateQueries({ queryKey: ['stats'] }),
  ]);
}

export const lockedApi = {
  createFolder: (body: CreateLockedFolderRequest) =>
    api<LockedFolderSummary>('/locked/folders', { method: 'POST', body }),
  rename: (folderId: string, name: string) =>
    api<LockedFolderSummary>(`/locked/folders/${folderId}`, { method: 'PATCH', body: { name } }),
  changeBundle: (folderId: string, body: ChangeLockedBundleRequest) =>
    api<LockedFolderSummary>(`/locked/folders/${folderId}/bundle`, { method: 'PUT', body }),
  deleteFolder: (folderId: string) => api<void>(`/locked/folders/${folderId}`, { method: 'DELETE' }),
  restoreFolder: (folderId: string) =>
    api<LockedFolderSummary>(`/locked/folders/${folderId}/restore`, { method: 'POST' }),
  check: (folderId: string, tags: string[]) =>
    api<CheckLockedTagsResponse>(`/locked/folders/${folderId}/check`, { method: 'POST', body: { tags } }),
  createUpload: (folderId: string, body: CreateLockedUploadRequest) =>
    api<CreateLockedUploadResponse>(`/locked/folders/${folderId}/uploads`, { method: 'POST', body }),
  presignParts: async (fileId: string, parts: { partNumber: number; sha256: string }[]) =>
    (await api<PresignPartsResponse>(`/locked/uploads/${fileId}/parts`, { method: 'POST', body: { parts } }))
      .parts,
  listParts: async (fileId: string) =>
    (await api<ListPartsResponse>(`/locked/uploads/${fileId}/parts`)).parts,
  presignThumb: (fileId: string, thumb: { size: number; sha256: string }) =>
    api<SignedRequest>(`/locked/uploads/${fileId}/thumb`, { method: 'POST', body: thumb }),
  complete: (fileId: string, parts: UploadedPart[]) =>
    api<LockedFileSummary>(`/locked/uploads/${fileId}/complete`, { method: 'POST', body: { parts } }),
  abort: (fileId: string) => api<void>(`/locked/uploads/${fileId}`, { method: 'DELETE' }),
  content: (fileId: string) => api<LockedContentResponse>(`/locked/files/${fileId}/content`),
  deleteFiles: (ids: string[]) =>
    api<{ deleted: number }>('/locked/files/delete', { method: 'POST', body: { ids } }),
  restoreFiles: (ids: string[]) =>
    api<{ restored: number }>('/locked/files/restore', { method: 'POST', body: { ids } }),
};
