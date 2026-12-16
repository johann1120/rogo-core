// The decision lifecycle (design-stage req §24), as a pure fold.
//
// A decision is written `proposed` when an activity proposes it, and becomes
// `accepted` only when a human approves the design that carried it — which is
// the difference between "somebody suggested this" and "this is precedent the
// next change request must supersede to contradict". Superseding is the other
// half: accepting a decision that supersedes an older one must flip the older
// one, or the store answers "accepted" for two decisions that disagree.
//
// Pure and separate from any caller so the rule is testable without a
// worktree, a workflow, or a clock.

import type { DecisionRecord, ProposedDecision } from '@rogo/api-schemas';

import type { AgentArtifact } from '../../../agent-execution/core/domain/agent.js';

import { renderDecision } from './render.js';

export interface PromoteDecisionsInput {
  crNumber: number;
  // Everything currently in the store, as compiled off the worktree.
  store: readonly DecisionRecord[];
  // The decisions THIS change request proposed.
  proposed: readonly ProposedDecision[];
  date: string;
}

export interface PromoteDecisionsResult {
  // Files to write — the newly accepted decisions, plus any older decision
  // this acceptance superseded.
  artifacts: AgentArtifact[];
  acceptedIds: string[];
  supersededIds: string[];
  // Named rather than thrown: a supersede target that vanished between
  // proposal and approval is a real state, and it must not block an approval
  // a human already gave.
  warnings: string[];
}

export function promoteDecisions(input: PromoteDecisionsInput): PromoteDecisionsResult {
  const byId = new Map(input.store.map((record) => [record.id, record]));
  const artifacts: AgentArtifact[] = [];
  const acceptedIds: string[] = [];
  const supersededIds: string[] = [];
  const warnings: string[] = [];

  for (const decision of input.proposed) {
    const accepted = renderDecision({
      crNumber: input.crNumber,
      decision,
      status: 'accepted',
      date: input.date,
    });
    artifacts.push(accepted);
    acceptedIds.push(idOf(accepted));

    const target = decision.supersedes;
    if (target === undefined) continue;
    const older = byId.get(target);
    if (older === undefined) {
      warnings.push(
        `decision "${decision.slug}" supersedes "${target}", which is not in the store — ` +
          `nothing to retire`,
      );
      continue;
    }
    if (older.status === 'superseded') continue; // already retired; idempotent
    artifacts.push(retire(older, idOf(accepted)));
    supersededIds.push(older.id);
  }

  return { artifacts, acceptedIds, supersededIds, warnings };
}

// The superseded file is rewritten, never deleted: the audit trail is the
// point, and retrieval already defaults to `accepted` only.
function retire(older: DecisionRecord, supersededBy: string): AgentArtifact {
  return renderDecision({
    crNumber: older.crNumber,
    decision: {
      slug: slugOf(older.id, older.crNumber),
      title: older.title,
      context: older.context,
      decision: older.decision,
      consequences: older.consequences,
      reversibility: older.reversibility,
      areas: older.areas,
      tags: older.tags,
      ...(older.supersedes[0] !== undefined && { supersedes: older.supersedes[0] }),
    },
    status: 'superseded',
    date: older.date,
    supersededBy,
  });
}

function idOf(artifact: AgentArtifact): string {
  return artifact.relativePath.replace(/^.*\//, '').replace(/\.md$/, '');
}

function slugOf(id: string, crNumber: number): string {
  return id.startsWith(`dm-${String(crNumber)}-`) ? id.slice(`dm-${String(crNumber)}-`.length) : id;
}
