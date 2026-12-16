// base_verification handler (_plans/early-lint-and-lint-limits.md Phases 3–4): the system activity
// that runs the repository's checks on the change request's base (`core/verification/
// base-verification.ts`), executed like every activity — its record, its agent (the system one),
// its audit events and its step report — beside the design steps.
//
// It runs the developer's checks (_plans/base-verification-runs-the-developer-gate-checks.md 1.2):
// the policy the completion check resolves (`baseRunChecksOf` — `resolveVerificationPolicy(settings,
// 'completion')` with the run's frozen caps), handed to the run whole; an invalid policy is refused
// before anything runs, recorded `unavailable` with its error. Whatever the base's checks found is a
// result (`passed`, `red`, `unavailable`), recorded as the CR's fact; the step itself succeeds, and
// what a red or unavailable base does to the change request is the workflow's (Phase 2). Only a
// cancellation ends it otherwise.

import type { AgentContext, AgentResult } from '../../../../agent-execution/core/domain/agent.js';
import { getRepositoryService } from '../../../../organization/core/ports/RepositoryService.port.js';
import type { IChangeRequestService } from '../../../core/ports/ChangeRequestService.port.js';
import type { ICrStore } from '../../../core/ports/CrStore.port.js';
import type { IVerificationRunner } from '../../../core/ports/VerificationRunner.port.js';
import {
  type BaseVerificationOutcome,
  baseRunChecksOf,
  baseVerification,
} from '../../../core/verification/base-verification.js';

export interface BaseVerificationHandlerDeps {
  runner: Pick<IVerificationRunner, 'verify'>;
  store: ICrStore;
  changeRequests: Pick<IChangeRequestService, 'findById'>;
}

export async function baseVerificationHandler(
  context: AgentContext,
  deps: BaseVerificationHandlerDeps,
): Promise<AgentResult> {
  const repo = await getRepositoryService().findById(context.repositoryId);
  // The developer's checks with the run's frozen limits, as the completion check resolves them.
  const checks = baseRunChecksOf(repo?.settings ?? {}, context.caps);
  const outcome = await baseVerification(
    {
      changeRequestId: context.changeRequestId,
      checks,
      ...(context.signal !== undefined && { signal: context.signal }),
      // The fact names this record's attempt as its run (4.11).
      runId: `${context.activityRecordId}:${String(context.attempt ?? 1)}`,
    },
    deps,
  );
  const fact = 'fact' in outcome ? outcome.fact : null;
  return {
    status: 'success',
    outputData: {
      shape: 'system_result',
      summary: summaryOf(outcome),
      baseVerification: fact,
      ...(outcome.kind === 'not_run' && { notRun: outcome.reason }),
      ...(outcome.kind === 'superseded' && { superseded: outcome.reason }),
      ...(outcome.kind === 'stale' && { stale: true }),
    },
    artifacts: [],
  };
}

// The step's one-line summary: what the base's checks found.
function summaryOf(outcome: BaseVerificationOutcome): string {
  if (outcome.kind === 'not_run') return `base checks not run: ${outcome.reason}`;
  if (outcome.kind === 'superseded')
    return `base checks not recorded: another run holds the base's fact (${outcome.reason})`;
  const { fact } = outcome;
  const prefix = outcome.kind === 'already' ? 'base already checked: ' : '';
  const stale = outcome.kind === 'stale' ? ' (the base moved meanwhile; not recorded)' : '';
  switch (fact.outcome) {
    case 'passed': {
      return `${prefix}base checks passed (${fact.ran.join(', ') || 'nothing to check'})${stale}`;
    }
    case 'red': {
      return `${prefix}base checks red: ${fact.red.map((check) => check.name).join(', ')}${stale}`;
    }
    case 'unavailable': {
      return `${prefix}base checks unavailable: ${fact.reason ?? 'no reason given'}${stale}`;
    }
    case 'running': {
      return `${prefix}base checks running${stale}`;
    }
  }
}
