// A checkpoint belongs to one workflow execution. It commits a particular revision;
// mutations accepted while the write awaits remain dirty and are written next.
export interface RevisionedState {
  generation: number;
  seq: number;
}

export function workflowClone<T>(value: T): T {
  // eslint-disable-next-line unicorn/prefer-structured-clone -- Temporal's sandbox does not expose the host structuredClone global.
  return JSON.parse(JSON.stringify(value)) as T;
}

export function createCheckpoint<T extends RevisionedState>(deps: {
  current: () => T;
  assert: (state: T) => void;
  project: (state: T) => Promise<unknown>;
}): () => Promise<void> {
  let committedGeneration = -1;
  let committedSeq = -1;
  let writing: Promise<void> | null = null;
  const flush = async (): Promise<void> => {
    for (;;) {
      const current = deps.current();
      if (current.generation === committedGeneration && current.seq === committedSeq) return;
      deps.assert(current);
      // The activity argument must describe this revision even if an Update is accepted
      // while its promise is suspended. Never hand a live, mutable object to the writer.
      const candidate = workflowClone(current);
      await deps.project(candidate);
      committedGeneration = candidate.generation;
      committedSeq = candidate.seq;
    }
  };
  return async () => {
    if (writing !== null) {
      await writing;
      // Another caller may have changed state after the shared flush completed.
      if (deps.current().generation === committedGeneration && deps.current().seq === committedSeq)
        return;
    }
    writing = flush();
    try {
      await writing;
    } finally {
      writing = null;
    }
  };
}

// All activity scheduling uses this wrapper; the projection activity itself is
// deliberately passed directly to createCheckpoint, avoiding recursive writes.
export function checkpointActivities<T extends object>(
  activities: T,
  checkpoint: () => Promise<void>,
  epoch: () => number,
  activityDelta?: (delta: 1 | -1) => void,
): T {
  return new Proxy(activities, {
    get(target, property, receiver) {
      const member: unknown = Reflect.get(target, property, receiver);
      if (typeof member !== 'function') return member;
      return async (...args: unknown[]) => {
        await checkpoint();
        const first = args.at(0);
        const scoped =
          typeof first === 'object' && first !== null && !Array.isArray(first)
            ? [{ ...first, workflowExecutionEpoch: epoch() }, ...args.slice(1)]
            : args;
        activityDelta?.(1);
        try {
          return (await Reflect.apply(member, target, scoped)) as unknown;
        } finally {
          activityDelta?.(-1);
        }
      };
    },
  });
}
