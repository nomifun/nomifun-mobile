/**
 * Client-side search + status filtering, ported from the desktop
 * `cronJobSearch.ts`. `GET /api/cron/jobs` is unpaginated, so filtering the
 * full snapshot locally is exactly what the desktop does.
 */
import type { CronJob } from './types';

export type StatusFilter = 'all' | 'active' | 'paused';

/** Everything a user might plausibly type, lowercased into one haystack. */
function haystackOf(job: CronJob): string {
  const schedule = job.schedule;
  const selection = job.metadata.agent_selection;
  const parts: (string | undefined)[] = [
    job.cron_job_id,
    job.cron_job_id.slice(0, 8),
    job.name,
    job.description,
    schedule.description,
    schedule.kind === 'cron' ? schedule.expr : undefined,
    job.message,
    job.execution_mode,
    job.metadata.conversation_id,
    job.metadata.conversation_id?.slice(0, 8),
    job.metadata.conversation_title,
    job.metadata.agent_label,
    selection?.kind === 'preset' ? selection.preset_id : selection?.template_key,
    job.metadata.model?.provider_id,
    job.metadata.model?.model,
  ];
  return parts.filter(Boolean).join(' ').toLowerCase();
}

export function filterCronJobs(jobs: CronJob[], query: string, status: StatusFilter): CronJob[] {
  const needle = query.trim().toLowerCase();
  return jobs.filter((job) => {
    if (status !== 'all' && job.enabled !== (status === 'active')) return false;
    if (!needle) return true;
    return haystackOf(job).includes(needle);
  });
}
