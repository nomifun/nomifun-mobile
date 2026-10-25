import { ApiError } from '@/api/types';
import type { Paginated, StoredMessage } from './api';

/** The boundary belongs to raw projections, including rows hidden by the host. */
export interface MessageHistoryPage extends Paginated<StoredMessage> {
  next_cursor?: string;
}

export function nextHistoryCursor(page: MessageHistoryPage, currentCursor = ''): string | undefined {
  if (!page.has_more) return undefined;
  if (typeof page.next_cursor !== 'string' || !page.next_cursor.trim() || page.next_cursor === currentCursor) {
    throw new ApiError('Invalid message history pagination boundary', 200, 'INVALID_API_RESPONSE');
  }
  return page.next_cursor;
}

/** Presentation filtering may leave a whole raw window empty. Keep walking it. */
export async function readMessageHistoryWindow(
  read: (cursor: string) => Promise<MessageHistoryPage>,
  initialCursor = '',
): Promise<MessageHistoryPage> {
  let cursor = initialCursor;
  const seen = new Set<string>([cursor]);
  for (;;) {
    const page = await read(cursor);
    const next = nextHistoryCursor(page, cursor);
    if (next && seen.has(next)) {
      throw new ApiError('Repeated message history pagination boundary', 200, 'INVALID_API_RESPONSE');
    }
    if (page.items.length > 0 || !next) return page;
    seen.add(next);
    cursor = next;
  }
}
