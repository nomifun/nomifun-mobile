/** Message history and streaming hooks. Session entities and list lifecycle
 * are owned by SessionDataProvider; chat history remains a separate query. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { connectionStorageKey, connectionStore } from '@/api/connection';
import useSWR from 'swr';
import { StaleConnectionError } from '@/api/types';

import { useWsTopic } from '@/hooks/use-ws';
import i18n from '@/i18n';

import {
  cancelTurn,
  agentSessionPath,
  fetchInputQueue,
  fetchMessages,
  messagesPath,
  newIdempotencyKey,
  postMessage,
  type Conversation,
  type StoredMessage,
  type SendMessageResult,
} from './api';
import { nextHistoryCursor, type MessageHistoryPage } from './history';
import { projectInputQueue, type InputQueueSnapshot } from './input-queue';
import { mergeAcceptedMessageReceipt, reduceUserCreatedFrame } from './user-created';
import { cancelObservedTurn } from './turn-cancel';
import { useSessionData } from './provider';
import { reconcileRuntimeSnapshot } from './runtime-recovery';
import { buildMessageContent, parseMessageContent } from './attachments';
import {
  compareMessages,
  dedupeKey,
  fromStoredMessage,
  reduceStreamFrame,
  shouldOpenStreamingForFrame,
  textBody,
  type ChatMessage,
  type StreamFrame,
} from './stream';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function conversationIdOf(data: unknown): string | undefined {
  if (!isRecord(data)) return undefined;
  const id = data.conversation_id;
  return typeof id === 'string' ? id : undefined;
}

function turnIdOf(data: unknown): string | undefined {
  if (!isRecord(data)) return undefined;
  const id = data.turn_id;
  return typeof id === 'string' && id.trim() ? id : undefined;
}

function rememberCompletedTurn(turns: Set<string>, turnId: string | undefined): void {
  if (!turnId) return;
  turns.add(turnId);
  while (turns.size > 32) {
    const oldest = turns.values().next().value;
    if (typeof oldest !== 'string') break;
    turns.delete(oldest);
  }
}

/** Coalesce event bursts into a single refetch. */
function useDebouncedCallback(fn: () => void, delay: number) {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      fnRef.current();
    }, delay);
  }, [delay]);
}

const COLLAPSED_STORAGE_KEY = 'nomifun:session-list-collapsed-workpaths:v1';

export interface CollapsedWorkpaths {
  /** `true` for a collapsed section key; absent means expanded (the default). */
  collapsed: Record<string, boolean>;
  toggle: (key: string) => void;
}

/**
 * Which project sections the user folded away, remembered across launches.
 * Persisted as a plain key array — sections are named by workpath, so a project
 * that disappears simply stops matching and costs one dead string.
 */
export function useCollapsedWorkpaths(): CollapsedWorkpaths {
  const storageKey = connectionStorageKey(COLLAPSED_STORAGE_KEY);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    void AsyncStorage.getItem(storageKey)
      .then((raw) => {
        if (!active) return;
        if (raw) {
          try {
            const parsed: unknown = JSON.parse(raw);
            if (Array.isArray(parsed)) {
              const next: Record<string, boolean> = {};
              for (const key of parsed) if (typeof key === 'string') next[key] = true;
              setCollapsed(next);
            }
          } catch {
            // Corrupt entry — start from "everything expanded".
          }
        }
        setLoaded(true);
      })
      .catch(() => {
        // Storage unavailable (private-mode web): keep the in-memory state.
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [storageKey]);

  // Only write after the initial read, or the empty first render would wipe it.
  useEffect(() => {
    if (!loaded) return;
    const keys = Object.keys(collapsed).filter((key) => collapsed[key]);
    void AsyncStorage.setItem(storageKey, JSON.stringify(keys)).catch(() => {
      // Best effort; the fold state still holds for this session.
    });
  }, [collapsed, loaded, storageKey]);

  const toggle = useCallback((key: string) => {
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  return { collapsed, toggle };
}

export { useSessionDetail as useConversation } from './provider';

// ── Chat detail ────────────────────────────────────────────────────

interface OlderState {
  rows: StoredMessage[];
  hasMore: boolean | null;
  cursor?: string;
}

export interface ChatSessionState {
  messages: ChatMessage[];
  isLoading: boolean;
  error: unknown;
  isRefreshing: boolean;
  hasOlder: boolean;
  isLoadingOlder: boolean;
  /** A turn is producing output right now. */
  streaming: boolean;
  /** Server-reported composer enablement (`runtime.can_send_message`). */
  canSend: boolean;
  refresh: () => Promise<unknown>;
  retry: () => void;
  loadOlder: () => void;
  /**
   * Appends an optimistic bubble; throws (and rolls it back) on failure.
   * `files` are absolute desktop paths from `POST /api/fs/upload`.
   */
  send: (text: string, files?: readonly string[]) => Promise<void>;
  /**
   * Re-ask the last user message as a fresh turn — the recovery path for a
   * failed or truncated turn (the retired `continue-truncated` endpoint has no
   * canonical successor; the desktop itself puts the prompt back in the
   * composer for a normal resend).
   */
  retryLast: () => Promise<void>;
  stop: () => Promise<void>;
}

let localSeq = 0;

export function useChatSession(
  conversationId: string | undefined,
  conversation: Conversation | undefined,
  refreshConversation?: () => Promise<Conversation | undefined>,
): ChatSessionState {
  const { epoch, recoveryVersion } = useSessionData();
  const key = conversationId ? messagesPath(conversationId, '') : null;
  const { data, error, isLoading, mutate } = useSWR<MessageHistoryPage>(key,
    () => fetchMessages(conversationId!, '', undefined, { expectedEpoch: epoch }));
  const { data: queue, error: queueError, mutate: mutateQueue } = useSWR<InputQueueSnapshot>(
    conversationId ? `${agentSessionPath(conversationId)}/input-queue` : null,
    () => fetchInputQueue(conversationId!, { expectedEpoch: epoch }),
    { refreshInterval: snapshot => snapshot?.items.some(item => item.input_delivery.state === 'pending') ? 1500 : 0 },
  );

  const [older, setOlder] = useState<OlderState>({ rows: [], hasMore: null });
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [live, setLive] = useState<ChatMessage[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [runtimeCanSend, setRuntimeCanSend] = useState<boolean | null>(null);
  const failedSend = useRef<{ signature: string; idempotencyKey: string } | null>(
    null,
  );
  /** Once a turn.completed lands, WS is authoritative over the durable row. */
  const sawCompletion = useRef(false);
  const activeTurnId = useRef<string | null>(null);
  const completedTurnIds = useRef<Set<string>>(new Set());
  const awaitingTurn = useRef(false);
  const pendingAcceptance = useRef<Promise<SendMessageResult> | null>(null);
  const runtimeGeneration = useRef(0);
  const chatGeneration = useRef(0);
  const currentConversationId = useRef(conversationId);
  currentConversationId.current = conversationId;
  const historyGeneration = useRef(0);
  const olderRequest = useRef<AbortController | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      runtimeGeneration.current += 1;
      chatGeneration.current += 1;
      historyGeneration.current += 1;
      olderRequest.current?.abort();
    };
  }, []);

  // Switching conversations resets every per-chat projection.
  useEffect(() => {
    chatGeneration.current += 1;
    historyGeneration.current += 1;
    olderRequest.current?.abort();
    setLoadingOlder(false);
    setRefreshing(false);
    setOlder({ rows: [], hasMore: null });
    setLive([]);
    setStreaming(false);
    setRuntimeCanSend(null);
    failedSend.current = null;
    sawCompletion.current = false;
    activeTurnId.current = null;
    completedTurnIds.current.clear();
    awaitingTurn.current = false;
    pendingAcceptance.current = null;
    runtimeGeneration.current += 1;
  }, [conversationId]);

  // A runtime snapshot may reopen only when it names a new exact turn. This
  // rejects an old in-flight GET that lands after turn.completed while still
  // allowing a later turn started on another client to hydrate correctly.
  useEffect(() => {
    const runtime = conversation?.runtime;
    if (!runtime) return;
    if (runtime.is_processing !== true) {
      const suspendedTurnId = runtime.active_turn_id?.trim();
      if (suspendedTurnId && suspendedTurnId === activeTurnId.current && !awaitingTurn.current &&
          !completedTurnIds.current.has(suspendedTurnId)) {
        sawCompletion.current = false;
        setStreaming(false);
        setRuntimeCanSend(runtime.can_send_message ?? false);
        return;
      }
      if (activeTurnId.current || awaitingTurn.current) return;
      sawCompletion.current = true;
      setStreaming(false);
      if (typeof runtime.can_send_message === 'boolean') {
        setRuntimeCanSend(runtime.can_send_message);
      }
      return;
    }
    const runtimeTurnId = runtime.active_turn_id?.trim() || undefined;
    if (runtimeTurnId && completedTurnIds.current.has(runtimeTurnId)) {
      awaitingTurn.current = false;
      activeTurnId.current = null;
      sawCompletion.current = true;
      setStreaming(false);
      setRuntimeCanSend(true);
      return;
    }
    if (
      sawCompletion.current &&
      (!runtimeTurnId || completedTurnIds.current.has(runtimeTurnId))
    ) {
      return;
    }
    if (runtimeTurnId) {
      activeTurnId.current = runtimeTurnId;
      completedTurnIds.current.delete(runtimeTurnId);
    }
    awaitingTurn.current = false;
    sawCompletion.current = false;
    setStreaming(true);
    if (typeof runtime.can_send_message === 'boolean') {
      setRuntimeCanSend(runtime.can_send_message);
    }
  }, [conversation?.runtime]);

  /** Refetch the newest window, then drop live bubbles the server now owns. */
  const reconcile = useCallback(async () => {
    const generation = chatGeneration.current;
    void mutateQueue().catch(() => undefined);
    const fresh = await mutate();
    if (!mounted.current || chatGeneration.current !== generation || currentConversationId.current !== conversationId || connectionStore.epoch() !== epoch) return fresh;
    const owned = new Set<string>();
    for (const row of fresh?.items ?? []) {
      if (row.msg_id) owned.add(dedupeKey(row.msg_id, row.type as ChatMessage['type']));
    }
    if (owned.size > 0) {
      setLive((prev) => prev.filter((m) => !m.msgId || !owned.has(dedupeKey(m.msgId, m.type))));
    }
    return fresh;
  }, [mutate, mutateQueue, conversationId, epoch]);

  const reconcileSoon = useDebouncedCallback(() => {
    void reconcile().catch(() => undefined); // SWR retains the read error for retry.
  }, 400);
  const reconcileRuntime = useCallback(async () => {
    if (!refreshConversation) return;
    await reconcileRuntimeSnapshot({
      read: refreshConversation,
      acceptance: pendingAcceptance.current,
      generation: () => runtimeGeneration.current,
      isCurrent: () => mounted.current && connectionStore.epoch() === epoch && currentConversationId.current === conversationId,
      completedTurnIds: completedTurnIds.current,
      apply: runtime => {
        awaitingTurn.current = false;
        activeTurnId.current = runtime.activeTurnId;
        sawCompletion.current = runtime.sawCompletion;
        setStreaming(runtime.streaming);
        setRuntimeCanSend(runtime.canSend);
      },
    });
  }, [refreshConversation, epoch, conversationId]);
  const reconcileRuntimeSoon = useDebouncedCallback(() => {
    void reconcileRuntime();
  }, 400);
  useEffect(() => {
    // Queue preparation may block without ever starting a Turn. Refresh the
    // host runtime instead of waiting for a completion event that cannot exist.
    if (queue) reconcileRuntimeSoon();
  }, [queue?.version, conversationId, reconcileRuntimeSoon]);

  useWsTopic('message.stream', (payload) => {
    if (!conversationId || conversationIdOf(payload) !== conversationId) return;
    const frame = payload as StreamFrame;
    setLive((prev) => reduceStreamFrame(prev, frame));
    if (frame.stream_complete === true || frame.type === 'finish') {
      // A committed question may leave its Turn waiting without a completed
      // notification. Re-read the disposition instead of keeping local busy.
      reconcileRuntimeSoon();
      reconcileSoon();
    }
    if (
      shouldOpenStreamingForFrame(frame, {
        activeTurnId: activeTurnId.current,
        completedTurnIds: completedTurnIds.current,
        turnClosed: sawCompletion.current && !awaitingTurn.current,
      })
    ) {
      setStreaming(true);
    }
  });

  useWsTopic('message.userCreated', (payload) => {
    if (!conversationId || conversationIdOf(payload) !== conversationId) return;
    if (!isRecord(payload)) return;
    reconcileSoon();
    reconcileRuntimeSoon();
    const fallbackKey = `user-${++localSeq}`;
    const receivedAt = Date.now();
    setLive(prev => reduceUserCreatedFrame(prev, payload, fallbackKey, receivedAt));
  });

  useWsTopic('turn.started', (payload) => {
    if (!conversationId || conversationIdOf(payload) !== conversationId) return;
    const runtime =
      isRecord(payload) && isRecord(payload.runtime)
        ? payload.runtime
        : undefined;
    const turnId = turnIdOf(payload);
    const runtimeTurnId =
      typeof runtime?.active_turn_id === 'string' &&
      runtime.active_turn_id.trim()
        ? runtime.active_turn_id
        : undefined;
    const processing =
      (typeof runtime?.is_processing === 'boolean'
        ? runtime.is_processing
        : undefined) ??
      (isRecord(payload) && typeof payload.is_processing === 'boolean'
        ? payload.is_processing
        : true);
    const nextTurnId = runtimeTurnId ?? turnId;
    if (!processing || (turnId && runtimeTurnId && turnId !== runtimeTurnId)) return;
    // Even when an earlier delivery gap left another active ID locally, this
    // exact start fences every older HTTP snapshot. The fresh entity read can
    // reconcile which turn currently owns the runtime.
    runtimeGeneration.current += 1;
    if (activeTurnId.current &&
        nextTurnId &&
        activeTurnId.current !== nextTurnId &&
        !sawCompletion.current) {
      return;
    }
    if (nextTurnId) {
      activeTurnId.current = nextTurnId;
      completedTurnIds.current.delete(nextTurnId);
    }
    awaitingTurn.current = false;
    sawCompletion.current = false;
    setStreaming(true);
    const canSend =
      (isRecord(payload) && typeof payload.can_send_message === 'boolean'
        ? payload.can_send_message
        : undefined) ??
      (typeof runtime?.can_send_message === 'boolean'
        ? runtime.can_send_message
        : undefined) ??
      false;
    setRuntimeCanSend(canSend);
  });

  useWsTopic('turn.completed', (payload) => {
    if (!conversationId || conversationIdOf(payload) !== conversationId) return;
    const turnId = turnIdOf(payload);
    const currentTurnId = activeTurnId.current;
    rememberCompletedTurn(
      completedTurnIds.current,
      turnId ?? currentTurnId ?? undefined,
    );
    if (currentTurnId && turnId && currentTurnId !== turnId) {
      reconcileSoon();
      return;
    }
    if (awaitingTurn.current && !currentTurnId) {
      reconcileRuntimeSoon();
      return;
    }
    runtimeGeneration.current += 1;
    activeTurnId.current = null;
    awaitingTurn.current = false;
    sawCompletion.current = true;
    setStreaming(false);
    const runtime = isRecord(payload) && isRecord(payload.runtime) ? payload.runtime : undefined;
    const canSend =
      (isRecord(payload) && typeof payload.can_send_message === 'boolean'
        ? payload.can_send_message
        : undefined) ??
      (typeof runtime?.can_send_message === 'boolean' ? runtime.can_send_message : undefined) ??
      true;
    setRuntimeCanSend(canSend);
    reconcileSoon();
  });

  // The host now sends an identity-only pause notification. Its projection
  // owns the paused/waiting disposition and whether ordinary input is allowed.
  useWsTopic('turn.paused', (payload) => {
    if (!conversationId || conversationIdOf(payload) !== conversationId) return;
    const turnId = turnIdOf(payload);
    if (turnId && (completedTurnIds.current.has(turnId) ||
        (activeTurnId.current && activeTurnId.current !== turnId))) return;
    runtimeGeneration.current += 1;
    reconcileRuntimeSoon();
    reconcileSoon();
  });

  const runtimeRefreshRef = useRef(reconcileRuntime);
  runtimeRefreshRef.current = reconcileRuntime;
  const historyRefreshRef = useRef(mutate);
  historyRefreshRef.current = mutate;
  const queueRefreshRef = useRef(mutateQueue);
  queueRefreshRef.current = mutateQueue;
  const recoveredVersion = useRef(recoveryVersion);
  // The provider owns every delivery-gap signal, including short native
  // suspensions whose socket still reports OPEN. Keep the current turn lock
  // until a fresh snapshot proves its state; newer lifecycle frames fence it.
  useEffect(() => {
    if (recoveredVersion.current === recoveryVersion) return;
    recoveredVersion.current = recoveryVersion;
    if (!conversationId) return;
    setLive([]);
    historyGeneration.current += 1;
    olderRequest.current?.abort();
    setOlder({ rows: [], hasMore: null });
    setLoadingOlder(false);
    runtimeGeneration.current += 1;
    void runtimeRefreshRef.current();
    void historyRefreshRef.current().catch(() => undefined);
    void queueRefreshRef.current().catch(() => undefined);
  }, [conversationId, recoveryVersion]);

  const history = useMemo(() => {
    const rows = [...older.rows, ...(data?.items ?? [])];
    const seen = new Set<string>();
    const out: StoredMessage[] = [];
    for (const row of rows) {
      if (seen.has(row.message_id)) continue;
      seen.add(row.message_id);
      out.push(row);
    }
    return out;
  }, [older.rows, data?.items]);

  const messages = useMemo(() => {
    const out: ChatMessage[] = [];
    const owned = new Set<string>();
    for (const row of history) {
      const message = fromStoredMessage(row);
      if (!message) continue;
      out.push(message);
      if (message.msgId) owned.add(dedupeKey(message.msgId, message.type));
    }
    for (const message of live) {
      if (message.msgId && owned.has(dedupeKey(message.msgId, message.type))) continue;
      out.push(message);
    }
    // Queue-only sources have no public timestamp; append them in the host's
    // queue order after the chronological transcript without inventing one.
    return projectInputQueue(out.sort(compareMessages), queue);
  }, [history, live, queue]);

  const hasOlder = older.hasMore ?? data?.has_more ?? false;

  const loadOlder = useCallback(() => {
    if (!conversationId || loadingOlder || !hasOlder) return;
    const cursor = older.hasMore === null ? (data ? nextHistoryCursor(data) : undefined) : older.cursor;
    if (!cursor) return;
    const generation = ++historyGeneration.current;
    const abort = new AbortController();
    olderRequest.current = abort;
    const current = () => mounted.current && historyGeneration.current === generation &&
      currentConversationId.current === conversationId && connectionStore.epoch() === epoch && !abort.signal.aborted;
    setLoadingOlder(true);
    void fetchMessages(conversationId, cursor, undefined, { expectedEpoch: epoch, signal: abort.signal })
      .then((page) => {
        if (!current()) return;
        setOlder((prev) => ({ rows: [...page.items, ...prev.rows], hasMore: page.has_more, cursor: nextHistoryCursor(page, cursor) }));
      })
      .catch(() => {
        // Keep the current window; the user can retry by scrolling again.
      })
      .finally(() => { if (current()) setLoadingOlder(false); });
  }, [conversationId, data, epoch, hasOlder, loadingOlder, older.hasMore, older.cursor]);

  const refresh = useCallback(async () => {
    const generation = chatGeneration.current;
    historyGeneration.current += 1;
    olderRequest.current?.abort();
    setLoadingOlder(false);
    setRefreshing(true);
    try {
      setOlder({ rows: [], hasMore: null });
      return await reconcile();
    } finally {
      if (mounted.current && chatGeneration.current === generation && currentConversationId.current === conversationId) setRefreshing(false);
    }
  }, [reconcile, conversationId]);

  const send = useCallback(
    async (text: string, files: readonly string[] = []) => {
      const generation = chatGeneration.current;
      const current = () => mounted.current && currentConversationId.current === conversationId &&
        chatGeneration.current === generation && connectionStore.epoch() === epoch;
      const trimmed = text.trim();
      // An attachment-only turn is legitimate ("look at this"), but an empty
      // body with nothing attached is not.
      if (!conversationId || (!trimmed && files.length === 0)) return;
      if (!current()) throw new StaleConnectionError();
      // The marker is what makes the attachment survive a reload — see
      // features/sessions/attachments.ts.
      const content = buildMessageContent(trimmed, files);
      const signature = JSON.stringify([content, [...files]]);
      const idempotencyKey =
        failedSend.current?.signature === signature
          ? failedSend.current.idempotencyKey
          : newIdempotencyKey();
      const localKey = `local-${++localSeq}`;
      setLive((prev) => [
        ...prev,
        {
          key: localKey,
          type: 'text' as const,
          content: { content },
          position: 'right' as const,
          createdAt: Date.now(),
          pending: true,
        },
      ]);
      runtimeGeneration.current += 1;
      awaitingTurn.current = true;
      sawCompletion.current = false;
      setStreaming(true);
      let acceptance: Promise<SendMessageResult> | undefined;
      try {
        acceptance = postMessage(
          conversationId,
          content,
          files,
          idempotencyKey,
          epoch,
        );
        pendingAcceptance.current = acceptance;
        const result = await acceptance;
        if (!current()) throw new StaleConnectionError();
        failedSend.current = null;
        setLive(prev => mergeAcceptedMessageReceipt(prev, localKey, result, content));
        // The ordinary-input ACK proves durable storage, including queued,
        // blocked and replayed inputs. Only lifecycle events or a fresh runtime
        // snapshot may tell us which exact Turn currently owns execution.
        awaitingTurn.current = false;
        if (!activeTurnId.current) {
          setStreaming(false);
          setRuntimeCanSend(false);
        }
        reconcileRuntimeSoon();
        reconcileSoon();
      } catch (err) {
        if (current()) {
          failedSend.current = { signature, idempotencyKey };
          setLive((prev) => prev.filter((m) => m.key !== localKey));
          awaitingTurn.current = false;
          setStreaming(false);
        }
        throw err;
      } finally {
        if (current() && pendingAcceptance.current === acceptance) pendingAcceptance.current = null;
      }
    },
    [conversationId, epoch, reconcileRuntimeSoon, reconcileSoon],
  );

  const retryLast = useCallback(async () => {
    const lastUser = [...messages]
      .reverse()
      .find(
        (m) => m.type === 'text' && m.position === 'right' && m.pending !== true,
      );
    // Attached paths were single-use temp files; the marker is stripped and
    // only the text goes back out.
    const { text } = parseMessageContent(textBody(lastUser?.content));
    if (!text.trim()) return;
    await send(text);
  }, [messages, send]);

  const stop = useCallback(async () => {
    if (!conversationId) return;
    const epoch = connectionStore.epoch();
    const cancelled = await cancelObservedTurn(
      activeTurnId.current ?? (sawCompletion.current ? undefined : conversation?.runtime?.active_turn_id),
      pendingAcceptance.current,
      (turnId) => cancelTurn(conversationId, turnId, epoch),
    );
    reconcileRuntimeSoon();
    if (!cancelled) throw new Error(i18n.t('composer.turnIdentityUnavailable', { ns: 'sessions' }));
  }, [conversationId, conversation?.runtime?.active_turn_id, reconcileRuntimeSoon]);

  return {
    messages,
    isLoading: isLoading && !data,
    error: error ?? queueError,
    isRefreshing: refreshing,
    hasOlder,
    isLoadingOlder: loadingOlder,
    streaming,
    canSend: runtimeCanSend ?? conversation?.runtime?.can_send_message ?? true,
    refresh,
    retry: () => {
      void mutate().catch(() => undefined);
      void mutateQueue().catch(() => undefined);
    },
    loadOlder,
    send,
    retryLast,
    stop,
  };
}
