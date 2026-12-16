import { AsyncLocalStorage } from 'node:async_hooks';
import { context, ROOT_CONTEXT, SpanStatusCode } from '@opentelemetry/api';
import { getLogger } from '../../../logger.js';
import { processRuntimeOperations } from '../../../platform/core/runtime-diagnostics/operations.js';
import { getTracer } from '../../../platform/infrastructure/otel/tracer.js';

const unobserved = (): void => {
  /* diagnostics unavailable */
};
const outcome = new AsyncLocalStorage<{ failed: boolean }>();
// A callback may deliberately log/recover an error. Its pass still failed diagnostically.
export function noteSweepFailure(): void {
  const current = outcome.getStore();
  if (current !== undefined) current.failed = true;
}
export function executeSweep<T>(
  name: string,
  runId: string,
  work: () => Promise<T> | T,
): Promise<T | undefined> {
  return context.with(ROOT_CONTEXT, () =>
    getTracer().startActiveSpan(`sweep.${name}`, async (span) => {
      const state = { failed: false };
      const startedAt = performance.now();
      span.setAttributes({ 'rogo.sweep.name': name, 'rogo.sweep.run_id': runId });
      let end: (state: 'failed' | 'completed') => void = unobserved;
      try {
        end = processRuntimeOperations.begin({
          id: runId,
          sweepRunId: runId,
          kind: 'sweep',
          operation: name,
          correlationId: `sweep:${name}`,
        });
      } catch (error) {
        getLogger().debug({ err: error }, 'sweep.observation.unavailable');
      }
      return outcome.run(state, async () => {
        try {
          return await work();
        } catch (error) {
          state.failed = true;
          span.recordException(error instanceof Error ? error : new Error(String(error)));
          getLogger().error({ err: error }, 'sweep.tick.failed');
          return;
        } finally {
          if (state.failed) span.setStatus({ code: SpanStatusCode.ERROR });
          try {
            const processes = processRuntimeOperations.summarizeSweep(runId);
            getLogger().debug(
              {
                outcome: state.failed ? 'failed' : 'completed',
                elapsedMs: performance.now() - startedAt,
                processes,
              },
              'sweep.tick.finished',
            );
            end(state.failed ? 'failed' : 'completed');
          } catch (error) {
            getLogger().debug({ err: error }, 'sweep.observation.unavailable');
          } finally {
            span.end();
          }
        }
      });
    }),
  );
}
