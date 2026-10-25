/**
 * SWR + WebSocket wiring for the companion feature.
 *
 * There is no WS replay, so every hook resnapshots on initial `ws.ready` and
 * later `ws.reconnected`. Per-companion hooks filter events by `companion_id` and keep the
 * profile bundled with its id so a switch reads as "not loaded yet" during the
 * same render (the desktop's `useNomi.ts:43-51` freshness gate).
 */
import { useCallback, useMemo, useState } from 'react';
import useSWR, { useSWRConfig } from 'swr';

import { useWsTopic } from '@/hooks/use-ws';
import { useConnection } from '@/hooks/use-connection';
import { connectionStore } from '@/api/connection';
import { StaleConnectionError } from '@/api/types';

import {
  ROBOTS_KEY,
  ROBOT_STATUSES_KEY,
  ROSTER_KEY,
  SHARED_CONFIG_KEY,
  companionKey,
  decideCompanionSkill,
  memoriesKey,
  patchCompanion,
  skillsKey,
  weeklyDigestKey,
  type MemoryQuery,
} from './api';
import { applySkillDecision } from './skills';
import type {
  CompanionMemoryPage,
  CompanionProfilePatch,
  CompanionSharedConfig,
  CompanionSkillPage,
  CompanionWeeklyDigest,
  CompanionWithStatus,
  Robot,
  RobotStatus,
} from './types';
import { eventCompanionId, eventConcerns, sortRoster } from './utils';

/** Events that change the roster or any badge shown on it. */
const ROSTER_TOPICS = [
  'companion.created',
  'companion.deleted',
  'companion.config-updated',
  'companion.mood-changed',
  'companion.learn-finished',
  // `status.memories_active` is part of the roster payload, so a memory written
  // from any surface changes the 记忆 badge on the card.
  'companion.memory-created',
  'companion.memory-updated',
  'companion.memory-deleted',
  'ws.ready',
  'ws.reconnected',
];

const MEMORY_TOPICS = [
  'companion.memory-created',
  'companion.memory-updated',
  'companion.memory-deleted',
  'ws.ready',
  'ws.reconnected',
];

const SKILL_TOPICS = [
  'companion.skill-drafted',
  'companion.skill-learned',
  'companion.skill-archived',
  'ws.ready',
  'ws.reconnected',
];

/** Manual pull-to-refresh flag around an async revalidation. */
function useManualRefresh(run: () => Promise<unknown>) {
  const [refreshing, setRefreshing] = useState(false);
  const refresh = useCallback(() => {
    setRefreshing(true);
    void (async () => {
      try {
        await run();
      } finally {
        setRefreshing(false);
      }
    })();
  }, [run]);
  return { refreshing, refresh };
}

export function useCompanionRoster() {
  const roster = useSWR<CompanionWithStatus[]>(ROSTER_KEY);
  const config = useSWR<CompanionSharedConfig>(SHARED_CONFIG_KEY);

  const revalidate = useCallback(
    () => Promise.all([roster.mutate(), config.mutate()]),
    [roster, config],
  );
  const { refreshing, refresh } = useManualRefresh(revalidate);

  useWsTopic(ROSTER_TOPICS, () => {
    void roster.mutate();
  });
  useWsTopic(['companion.config-updated', 'ws.ready', 'ws.reconnected'], () => {
    void config.mutate();
  });

  const companions = useMemo(() => sortRoster(roster.data ?? []), [roster.data]);

  return {
    companions,
    defaultCompanionId: config.data?.default_companion_id ?? null,
    error: roster.error as unknown,
    isLoading: roster.isLoading && !roster.data,
    refreshing,
    refresh,
    mutate: roster.mutate,
  };
}

export function useCompanionDetail(companionId: string) {
  const key = companionId ? companionKey(companionId) : null;
  const { data, error, isLoading, mutate } = useSWR<CompanionWithStatus>(key);
  const [learning, setLearning] = useState(false);
  const { saveProfile, profileSaving } = useCompanionProfileMutation(companionId);

  // Freshness gate: never hand out another companion's profile mid-switch.
  const companion = data && data.companion_id === companionId ? data : undefined;

  const { refreshing, refresh } = useManualRefresh(useCallback(() => mutate(), [mutate]));

  useWsTopic(['companion.config-updated', 'companion.mood-changed'], (payload) => {
    if (eventConcerns(payload, companionId)) void mutate();
  });
  // The profile carries `status.memories_active` / `memories_archived`, so the
  // 总览 counters go stale unless a memory write also refreshes the profile.
  useWsTopic(['companion.memory-created', 'companion.memory-updated', 'companion.memory-deleted'], (payload) => {
    if (eventConcerns(payload, companionId)) void mutate();
  });
  useWsTopic('companion.learn-started', (payload) => {
    if (eventConcerns(payload, companionId)) setLearning(true);
  });
  useWsTopic('companion.learn-finished', (payload) => {
    if (!eventConcerns(payload, companionId)) return;
    setLearning(false);
    void mutate();
  });
  useWsTopic(['ws.ready', 'ws.reconnected'], () => {
    setLearning(false);
    void mutate();
  });
  useWsTopic('companion.deleted', (payload) => {
    // Deleted from another surface: drop the profile so the screen shows the
    // "not found" state instead of stale identity fields.
    if (eventCompanionId(payload) === companionId) {
      void mutate(undefined, { revalidate: false });
    }
  });

  return {
    companion,
    status: companion?.status,
    error: error as unknown,
    isLoading: isLoading && !companion,
    learning,
    setLearning,
    refreshing,
    refresh,
    mutate,
    saveProfile,
    profileSaving,
  };
}

/** One write path for all profile controls, scoped to the original Desktop. */
function useCompanionProfileMutation(companionId: string) {
  const { epoch } = useConnection();
  const { mutate } = useSWRConfig();
  const scope = `${epoch}:${companionId}`;
  const owner = useMemo(() => ({ tail: Promise.resolve(), pending: 0 }), [scope]);
  const [writing, setWriting] = useState({ scope, count: 0 });

  const saveProfile = useCallback((patch: CompanionProfilePatch): Promise<void> => {
    const assertCurrent = () => {
      if (connectionStore.epoch() !== epoch) throw new StaleConnectionError();
    };
    owner.pending += 1;
    setWriting({ scope, count: owner.pending });
    const operation = owner.tail.then(async () => {
      assertCurrent();
      const profile = await patchCompanion(companionId, patch, { expectedEpoch: epoch });
      assertCurrent();
      // PATCH returns the committed profile without status. Preserve the status
      // snapshot until GET refreshes it; never replace the detail with a raw PATCH DTO.
      await mutate<CompanionWithStatus>(companionKey(companionId), (current) => {
        assertCurrent();
        return current?.companion_id === companionId ? { ...current, ...profile } : current;
      }, { revalidate: false });
      assertCurrent();
      await Promise.all([mutate(companionKey(companionId)), mutate(ROSTER_KEY)]);
      assertCurrent();
    });
    owner.tail = operation.catch(() => {});
    return operation.finally(() => {
      owner.pending -= 1;
      setWriting((current) => current.scope === scope ? { scope, count: owner.pending } : current);
    });
  }, [companionId, epoch, mutate, owner, scope]);

  return { saveProfile, profileSaving: writing.scope === scope && writing.count > 0 };
}

/** Overview extras: weekly digest, skills and the robots bound to this companion. */
export function useCompanionExtras(companionId: string) {
  const digest = useSWR<CompanionWeeklyDigest>(
    companionId ? weeklyDigestKey(companionId) : null,
  );
  const skills = useSWR<CompanionSkillPage>(companionId ? skillsKey(companionId) : null);
  const robots = useSWR<{ robots: Robot[] }>(companionId ? ROBOTS_KEY : null);
  const statuses = useSWR<{ statuses: RobotStatus[] }>(companionId ? ROBOT_STATUSES_KEY : null);

  useWsTopic(SKILL_TOPICS, (payload) => {
    if (eventConcerns(payload, companionId)) {
      void skills.mutate();
      void digest.mutate();
    }
  });
  useWsTopic('robot.status', () => {
    void statuses.mutate();
  });
  useWsTopic(['ws.ready', 'ws.reconnected'], () => {
    void Promise.all([digest.mutate(), skills.mutate(), robots.mutate(), statuses.mutate()]);
  });

  const boundRobots = useMemo(
    () => (robots.data?.robots ?? []).filter((r) => r.companion_id === companionId),
    [robots.data, companionId],
  );
  const phases = useMemo(() => {
    const map = new Map<string, RobotStatus>();
    for (const s of statuses.data?.statuses ?? []) map.set(s.robot_id, s);
    return map;
  }, [statuses.data]);

  const revalidate = useCallback(
    () => Promise.all([digest.mutate(), skills.mutate(), robots.mutate(), statuses.mutate()]),
    [digest, skills, robots, statuses],
  );

  /**
   * Draft approval. Optimistic (the row flips to active/archived immediately),
   * then authoritative: on success we refetch because the server also moves the
   * SKILL.md tree and touches the digest; on failure we refetch so a rejected
   * write can never leave a lying row on screen.
   */
  const decideSkill = useCallback(
    async (companionSkillId: string, accept: boolean, reason?: string) => {
      void skills.mutate(
        (current) => (current ? applySkillDecision(current, companionSkillId, accept) : current),
        { revalidate: false },
      );
      try {
        await decideCompanionSkill(companionId, companionSkillId, accept, reason);
        void skills.mutate();
        void digest.mutate();
      } catch (error) {
        void skills.mutate();
        throw error;
      }
    },
    [companionId, digest, skills],
  );

  return {
    digest: digest.data,
    skills: skills.data,
    skillsError: skills.error as unknown,
    decideSkill,
    boundRobots,
    robotsError: robots.error as unknown,
    phases,
    revalidate,
  };
}

/**
 * One growing window over a companion's memories. The window (not an offset
 * page cursor) keeps the list consistent with live memory events: a single SWR
 * key always describes exactly what is on screen.
 */
export function useCompanionMemories(query: MemoryQuery) {
  const key = query.companionId ? memoriesKey(query) : null;
  const { data, error, isLoading, mutate } = useSWR<CompanionMemoryPage>(key);
  const { refreshing, refresh } = useManualRefresh(useCallback(() => mutate(), [mutate]));

  useWsTopic(MEMORY_TOPICS, () => {
    void mutate();
  });

  return {
    items: data?.items ?? [],
    total: data?.total ?? 0,
    error: error as unknown,
    isLoading: isLoading && !data,
    refreshing,
    refresh,
    mutate,
  };
}
