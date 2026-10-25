/** Async permission/storage preparation cannot revive subscriptions after logout. */
export function createNotificationSubscriptions(prepare: () => Promise<void>, subscribe: () => Array<() => void>) {
  let started = false;
  let generation = 0;
  let offs: Array<() => void> = [];
  return {
    async start() {
      if (started) return;
      started = true;
      const owner = ++generation;
      try {
        await prepare();
        if (!started || generation !== owner) return;
        offs = subscribe();
      } catch (error) {
        if (generation === owner) started = false;
        throw error;
      }
    },
    stop() {
      started = false;
      generation++;
      for (const off of offs.splice(0)) off();
    },
  };
}
