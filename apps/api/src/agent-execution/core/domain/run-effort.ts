import type { RunParams } from '../ports/HeadlessAgentRunner.port.js';
import { type HarnessId, harnessCapabilities } from './execution-profile.js';

export function effortForRun(
  configured: NonNullable<RunParams['effort']> | null,
): RunParams['effort'] | undefined {
  return configured ?? undefined;
}

type FastSetting = { readonly fast: true } | Record<string, never>;

export function fastForRun(configured: { readonly fast?: boolean }): FastSetting {
  return configured.fast === true ? { fast: true } : {};
}

export function fastRan(configured: { readonly fast?: boolean }, harness: HarnessId): FastSetting {
  return harnessCapabilities(harness).fast ? fastForRun(configured) : {};
}
