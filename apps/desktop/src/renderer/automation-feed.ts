// One reader per service and workbench. Route loaders and successful writes
// supersede any background read that was already in flight.
export function createAutomationFeed<T>() {
  const listeners = new Set<() => void>();
  let snapshot: { value?: T; error?: unknown } = {};
  function publish(next: typeof snapshot) {
    snapshot = next;
    for (const listener of listeners) listener();
  }
  function start(read: () => Promise<T>) {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const before = snapshot;
      try {
        const value = await read();
        if (active && before === snapshot) publish({ value });
      } catch (error) {
        if (active && before === snapshot) publish({ value: before.value, error });
      } finally {
        if (active) timer = setTimeout(poll, 2000);
      }
    }
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }
  return {
    start,
    snapshot: () => snapshot,
    update: (value: T) => publish({ value }),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
export type AutomationFeed<T> = ReturnType<typeof createAutomationFeed<T>>;
