// Which link a chained run ran on, what it passed over and what it failed over
// from (_plans/subscription-fallback/design.md, D11): on the run's result, on
// its session row (`agent_sessions.metadata.subscription`) and, as the link,
// on its activity record's execution (D9).

import type {
  Effort,
  HarnessId,
} from '../../../../agent-execution/core/domain/execution-profile.js';
import type { ErrorClass } from '../providers/errors.js';
import type { SkippedLink } from './errors.js';
import type { LookOnlyChanges } from './look-only-copy.js';

export interface SubscriptionRunRecord {
  // 0 = the main.
  readonly link: number;
  readonly harness: HarnessId;
  readonly model: string;
  readonly effort?: Effort;
  readonly family: string | null;
  readonly skipped: readonly SkippedLink[];
  readonly failedOverFrom?: {
    readonly link: number;
    readonly harness: HarnessId;
    readonly model: string;
    readonly errorClass: ErrorClass;
  };
  // What a look-only run on a `checked` link changed in its copy of the
  // worktree, thrown away with it (codex-look-only-steps.md, Q1). Absent: it
  // changed nothing, or it ran on no copy.
  readonly lookOnlyWrite?: LookOnlyChanges;
}
