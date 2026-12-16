// The run's ids on every log line (_plans/run-logging/run-logging-and-error-handling.md, 0.3).
//
// `withRunContext(ids, fn)` enters a new correlation frame copied from the current one with
// `ids` laid over it — never a mutation of the current frame, so a sweep, a request or a panel
// handling several change requests keeps each one's ids apart. The logger's mixin
// (`logger.ts`) writes the frame's ids on every line, so a logger taken long before — at
// wiring — carries them too. Ids are never added to a line by hand.
//
// `withSweep(name, fn)` is a timer's frame: a stable `correlationId` per sweep (`sweep:<name>`,
// because `correlationId` is a Loki label and a new one per tick is a new stream), the tick's own
// id in `sweepRunId`, and a thrown tick logged with `err` and swallowed, so a timer never ends
// the process through an unhandled rejection.

import { randomUUID } from 'node:crypto';

import { type CorrelationContext, correlationStore, getLogger, type RunIds } from './logger.js';
import {
  type SweepHandle,
  type SweepRegistration,
  SweepRunner,
} from './shared/core/sweeps/SweepRunner.js';
import { executeSweep } from './shared/infrastructure/sweeps/SweepExecution.js';

export type { RunIds } from './logger.js';
export type { SweepHandle } from './shared/core/sweeps/SweepRunner.js';
export { noteSweepFailure } from './shared/infrastructure/sweeps/SweepExecution.js';

// `ids` without its undefined fields, so an absent id never blanks one the frame already has.
function definedIds(ids: RunIds): RunIds {
  return Object.fromEntries(
    Object.entries(ids).filter(([, value]) => value !== undefined && value !== null),
  );
}

export function withRunContext<T>(ids: RunIds, fn: () => T): T {
  const current = correlationStore.getStore();
  // With no correlation to inherit, a change request's frame takes its workflow's id (`cr-<id>`):
  // stable per CR, since `correlationId` is a Loki label.
  const correlationId =
    ids.correlationId ??
    current?.correlationId ??
    (ids.changeRequestId === undefined ? randomUUID() : `cr-${ids.changeRequestId}`);
  // The canonical bag is the unit of work's, shared by every frame inside it.
  if (current !== undefined) current.canonical ??= {};
  const next: CorrelationContext = {
    ...current,
    ...definedIds(ids),
    correlationId,
    requestId: current?.requestId ?? correlationId,
    ...(current?.canonical !== undefined && { canonical: current.canonical }),
  };
  return correlationStore.run(next, fn);
}

// The ids of the current frame — to hand to work that leaves it (a queued callback, a child
// process's log relay), which re-enters them with `withRunContext`.
export function currentRunIds(): RunIds {
  const current = correlationStore.getStore();
  if (current === undefined) return {};
  const ids: RunIds & { canonical?: unknown } = { ...current };
  delete ids.canonical;
  return ids;
}

export async function withSweep<T>(
  name: string,
  fn: () => Promise<T> | T,
  ids: RunIds = {},
): Promise<T | undefined> {
  const correlationId = `sweep:${name}`;
  const frame: CorrelationContext = {
    ...definedIds(ids),
    correlationId,
    requestId: correlationId,
    sweep: name,
    sweepRunId: randomUUID(),
  };
  return correlationStore.run(frame, () =>
    executeSweep(name, frame.sweepRunId ?? randomUUID(), fn),
  );
}

const processSweeps = new SweepRunner(
  {
    repeat(callback, milliseconds) {
      const handle = setInterval(callback, milliseconds);
      handle.unref();
      return () => {
        clearInterval(handle);
      };
    },
    later(callback, milliseconds) {
      const handle = setTimeout(callback, milliseconds);
      handle.unref();
      return () => {
        clearTimeout(handle);
      };
    },
  },
  {
    execute: (name, work, ids) => withSweep(name, work, ids),
    skipped: (name) => {
      getLogger().debug({ sweep: name }, 'sweep.tick.skipped');
    },
    overrun: (name, milliseconds, intervalMs) => {
      getLogger().warn({ sweep: name, milliseconds, intervalMs }, 'sweep.tick.overrun');
    },
    timeout: (name, running) => {
      getLogger().warn({ sweep: name, running }, 'sweep.stop.still_running');
    },
  },
  () => performance.now(),
);

export function startSweep<T = void>(options: SweepRegistration<T>): SweepHandle<T> {
  return processSweeps.register(options);
}

export function stopProcessSweeps(
  timeoutMs = 5000,
): Promise<{ running: number; timedOut: boolean }> {
  return processSweeps.stop(timeoutMs);
}
