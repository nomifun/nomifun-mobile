import type { RequestOptions } from '@/api/transport-client';
import type { CompanionMemory, MemoryStatus } from './types';

type Request = <T>(path: string, options?: RequestOptions) => Promise<T>;

/** Each write compares the exact revision the user inspected. Never retry a conflict blindly. */
export function createCompanionMemoryApi(request: Request) {
  return {
    updateMemory(
      memoryId: string,
      companionId: string,
      expectedRevision: number,
      patch: { content?: string; pinned?: boolean; status?: MemoryStatus },
    ) {
      return request<CompanionMemory>(`/api/companion/memories/${encodeURIComponent(memoryId)}`, {
        method: 'PUT',
        body: { companion_id: companionId, expected_revision: expectedRevision, ...patch },
      });
    },
    deleteMemory(memoryId: string, companionId: string, expectedRevision: number) {
      const query = new URLSearchParams({ companion_id: companionId, expected_revision: String(expectedRevision) });
      return request<void>(`/api/companion/memories/${encodeURIComponent(memoryId)}?${query}`, {
        method: 'DELETE',
      });
    },
  };
}
