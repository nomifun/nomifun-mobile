import type { CronJobCreate } from './types';

/** Explicit current DTO: the Desktop rejects retired prompt/agent_type fields. */
export function cronJobCreateBody(input: CronJobCreate): CronJobCreate {
  return {
    name: input.name,
    ...(input.description === undefined ? {} : { description: input.description }),
    schedule: input.schedule,
    message: input.message,
    ...(input.conversation_id === undefined ? {} : { conversation_id: input.conversation_id }),
    ...(input.conversation_title === undefined ? {} : { conversation_title: input.conversation_title }),
    created_by: input.created_by,
    execution_mode: input.execution_mode,
  };
}
