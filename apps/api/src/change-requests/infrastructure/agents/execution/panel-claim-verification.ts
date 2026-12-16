// A consolidator's members' disagreed claims, verified before its agent starts
// (verified-review-cycle 9.2): the claims its members state differently (`disagreedClaimsOf` over
// `panelMemberClaims`) are put to the one claim verifier in the consolidator's own run, in its
// worktree, through the completion workspace the submit's check uses (`completionWorkspaceFor`:
// the reading verifier behind `IClaimVerifier`, the files, the claims' facts) — and the verdicts
// go on the run's panel context, which its user message renders beside the versions
// (`panelMembersSection`). So the verdict is in the consolidator's brief before it writes a word,
// with no workflow command added: it runs inside the consolidator's own activity, as part of
// building its context.
//
// Nothing for any other run, for a consolidator revising alone (no members), for a contract whose
// mode states no claims, and for a panel whose members disagree on none: the context as it was.
// What cannot be verified is `not_verified` with its reason (`verifyDisagreedClaims`), never a
// failed step: the consolidator's own claims are verified, fail-closed, at its submit.

import type { AgentContext } from '../../../../agent-execution/core/domain/agent.js';
import {
  completionLimits,
  disagreedClaimsOf,
  getStructuredContract,
  panelMemberClaims,
  verifyDisagreedClaims,
} from '../../../core/structured-contract/index.js';
import { completionWorkspaceFor } from './completion-workspace.js';

/**
 * The context with the verdicts on its members' disagreed claims on its panel
 * (`disagreedClaimVerdicts`), when it is a consolidator's with members whose claims disagree;
 * else the context itself. Never throws for the verifier's sake.
 */
export async function withDisagreedClaimVerdicts(context: AgentContext): Promise<AgentContext> {
  const panel = context.panel;
  if (panel?.role !== 'consolidator' || panel.members.length === 0) return context;
  const mode =
    context.structuredContract === null
      ? undefined
      : getStructuredContract(context.structuredContract).consolidate;
  if (mode?.claimsOf === undefined) return context;
  const groups = disagreedClaimsOf(panelMemberClaims(mode, panel.members));
  if (groups.length === 0) return context;
  const limits = completionLimits({ ...(context.caps !== undefined && { limits: context.caps }) });
  const verdicts = await verifyDisagreedClaims(groups, completionWorkspaceFor(context), {
    activityType: context.activityType,
    budget: {
      turnsPerClaim: limits.claimVerifierTurnsPerClaim,
      msPerClaim: limits.claimVerifierMsPerClaim,
    },
    attempts: limits.claimVerifierAttempts,
    ...(context.signal !== undefined && { signal: context.signal }),
  });
  return { ...context, panel: { ...panel, disagreedClaimVerdicts: verdicts } };
}
