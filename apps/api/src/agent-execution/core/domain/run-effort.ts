import type { RunParams } from '../ports/HeadlessAgentRunner.port.js';

export function effortForRun(
  configured: NonNullable<RunParams['effort']> | null,
): RunParams['effort'] | undefined {
  return configured ?? undefined;
}
