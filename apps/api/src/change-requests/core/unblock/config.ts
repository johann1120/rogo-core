// How cautious `unblock_cr` is (_plans/dispatcher-keeps-work-moving.md 3.5, 3.8): a config map the
// service takes, not settings of its own. The root builds it from the settings registry when it
// wires the service (Phases 4–5) — the interrupt bound from `dispatcher.maxInterruptResumes`, the
// retry allowance from `workflow.autoRetryCap` — so the service stays pure of where a value lives,
// and a spec states its config directly.
//
// Act is OFF per row until switched on (`rows`): off, a row reads and records what it would have
// done, so each row is proved on its record before it acts. The default switches nothing on.
// park_resume has no entry: its switch is Decide's (`ROGO_DECIDE_ACT`, `park-resume.ts`).

import { WORKFLOW_AUTO_RETRY_CAP } from '../../../platform/core/domain/settings/workflow.js';
import type { UnblockRowId } from '../ports/Unblock.port.js';

// A bound read per change request (its frozen policy), or a number a spec states directly.
export type PerCrBound = number | ((changeRequestId: string) => Promise<number>);

export async function boundFor(bound: PerCrBound, changeRequestId: string): Promise<number> {
  return typeof bound === 'number' ? bound : bound(changeRequestId);
}

// The rows whose act may be switched on: the safe ones (3.8). Any other row needs a person's
// approval whatever its switch.
export type SwitchableRow = Extract<UnblockRowId, 'interrupted' | 'transient' | 'provider_down'>;

export interface UnblockConfig {
  // Which safe rows act alone. Absent or false: off.
  readonly rows: Readonly<Partial<Record<SwitchableRow, boolean>>>;
  // How long after a failure (a park, the start of a stuck spell) nothing acts alone, so it never
  // races a person or a recovery under way.
  readonly graceMs: number;
  // Automatic acts per change request per stuck spell; past it, the next is a person's.
  readonly maxActsPerSpell: number;
  // The transient row's retries per change request and step.
  readonly retryAllowance: PerCrBound;
  // The first transient retry waits this long after the last act on the step; each next one twice
  // as long.
  readonly backoffMs: number;
  // `dispatcher.maxInterruptResumes`: the interrupted row's resumes per step.
  readonly maxInterruptResumes: PerCrBound;
  // The provider_down row's retries per step once its provider is back (no retry allowance is
  // used; this only keeps a provider that fails again and again from looping).
  readonly maxWaitRetries: number;
  // Each read's bound (a re-read, a park triage answer).
  readonly readTimeoutMs: number;
}

export const DEFAULT_UNBLOCK_CONFIG: UnblockConfig = {
  rows: {},
  graceMs: 2 * 60_000,
  maxActsPerSpell: 2,
  retryAllowance: WORKFLOW_AUTO_RETRY_CAP.default,
  backoffMs: 60_000,
  maxInterruptResumes: 2,
  maxWaitRetries: 5,
  readTimeoutMs: 10_000,
};

export function switchedOn(config: UnblockConfig, row: UnblockRowId): boolean {
  switch (row) {
    case 'interrupted': {
      return config.rows.interrupted === true;
    }
    case 'transient': {
      return config.rows.transient === true;
    }
    case 'provider_down': {
      return config.rows.provider_down === true;
    }
    default: {
      return false;
    }
  }
}
