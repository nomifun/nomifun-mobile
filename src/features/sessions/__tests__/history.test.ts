import { describe, expect, it } from 'bun:test';
import { ApiError } from '@/api/types';
import { nextHistoryCursor, readMessageHistoryWindow, type MessageHistoryPage } from '../history';

const message = { message_id: 'visible', conversation_id: 'session', type: 'text', content: { content: 'Earlier answer' }, created_at: 130 };
const page = (next: string | undefined, items: MessageHistoryPage['items'] = []): MessageHistoryPage => ({
  items, total: 100, has_more: next !== undefined, ...(next ? { next_cursor: next } : {}),
});

describe('canonical message-history pagination', () => {
  it('uses the raw boundary even when the oldest visible row is newer', () => {
    expect(nextHistoryCursor(page('100:session', [message]))).toBe('100:session');
  });

  it('walks filtered-only windows, including the newest window, without losing older messages', async () => {
    const calls: string[] = [];
    const pages = [page('120:session'), page('100:session'), page('80:session', [message])];
    const result = await readMessageHistoryWindow(async cursor => {
      calls.push(cursor);
      return pages[calls.length - 1];
    });
    expect(calls).toEqual(['', '120:session', '100:session']);
    expect(result.items).toEqual([message]);
    expect(nextHistoryCursor(result)).toBe('80:session');
  });

  it('ends successfully when the remaining raw windows contain no visible rows', async () => {
    const result = await readMessageHistoryWindow(async () => page(undefined), '100:session');
    expect(result.items).toEqual([]);
    expect(nextHistoryCursor(result)).toBeUndefined();
  });

  it('rejects missing, stalled or cyclic boundaries instead of looping forever', async () => {
    expect(() => nextHistoryCursor({ ...page(undefined), has_more: true })).toThrow(ApiError);
    expect(() => nextHistoryCursor(page('100:session'), '100:session')).toThrow(ApiError);
    const pages = [page('80:session'), page('100:session')];
    let at = 0;
    let failure: unknown;
    try { await readMessageHistoryWindow(async () => pages[at++], '100:session'); }
    catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(ApiError);
  });
});
