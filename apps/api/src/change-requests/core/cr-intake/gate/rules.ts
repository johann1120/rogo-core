// The gate's shape (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e, "The gate"): a list of pure rules, each returning every finding it
// sees, composed per kind. A proposal is several assessments and, for an
// Epic, a plan; one finding per submit would multiply the round trips, so the
// gate returns them all at once.

import type { Proposal } from '@rogo/api-schemas';

import type { Listing } from '../../../../shared/core/domain/citation/index.js';
import type { HighLevelDesignFinding } from '../../domain/high-level-design.js';
import type { IntakeKindName } from '../kinds/kind-name.js';

export interface IntakeGateContext {
  kind: IntakeKindName;
  // The "Done when" lines as the intake froze them when it started.
  doneWhen: { id: string; text: string }[];
  workItemRepositoryIds: string[];
  // The work item's product's repositories and the customer's others: where a
  // `needs_epic` verdict may put a change request.
  customerRepositoryIds: string[];
  // Per repository, its code map's declared area ids. Undefined when the
  // repository declares no map: the area rules are skipped, as today's gate
  // skips them.
  knownAreaIds: ReadonlyMap<string, string[] | undefined>;
  // Per repository, its pinned checkout's typed listing (`snapshotWorktree`),
  // that a cited path is looked up in; null when it could not be taken (a path
  // is then not checked, a citation naming no repo path still is). A
  // repository not in the map has no checkout: the citation rule is skipped.
  listings: ReadonlyMap<string, Listing | null>;
  // Every question the intake asked (Q1…).
  askedQuestionIds: string[];
  // Every decision recorded during the session.
  recordedDecisionIds: string[];
  // The work item's functional areas (`WorkItemForIntake.functionalAreas`).
  // An Epic needs a change request in every repository whose areas it
  // targets; undefined skips that rule. `functionalAreaId` is the id the work item holds; `became`,
  // what its repository's map resolves it to now — a rename's new id, a split's every part
  // (functional-area-hierarchy 2.4). Absent: the id as it is.
  targetedAreas?: { repositoryId: string; functionalAreaId: string; became?: string[] }[];
  // The owner's shape (`D-shape`, _plans/intake-reruns-and-ask-about-intake.md 3.2), resolved again
  // at every submit; undefined when the owner decided none. `ownerShapeStale`: the analyst recorded
  // it from the owner's words and the owner wrote again since (decision 2).
  ownerShape?: 'one' | 'epic';
  ownerShapeStale?: boolean;
  // A rework of an Epic's plan (stage 4, 9b): its change requests by where they are. Undefined
  // for every other intake.
  rework?: {
    // Drafts nobody started: each is kept, restated or dropped.
    drafts: string[];
    // Started and still running: kept as they are; `affected` names only these.
    running: string[];
    // Completed, failed or cancelled: kept or left out, never restated or dropped.
    closed: string[];
  };
}

// `where` is the change request's key ('C1'), 'proposal' for what spans the
// proposal, or 'plan' for an Epic's plan.
export interface GateFinding {
  where: string;
  rule: string;
  message: string;
}

export type GateRule = (proposal: Proposal, ctx: IntakeGateContext) => GateFinding[];

// The shared high-level design checks (`core/domain/high-level-design.ts`) as this gate's
// findings, all under one `where` ('plan' for an Epic's plan). The message already names the
// path, so it is carried as is.
export function fromHighLevelDesignFindings(
  where: string,
  findings: readonly HighLevelDesignFinding[],
): GateFinding[] {
  return findings.map((finding) => ({ where, rule: finding.rule, message: finding.message }));
}

// Every rule of every list, run in order, every finding kept.
export function composeGate(...rules: GateRule[][]): GateRule {
  const all = rules.flat();
  return (proposal, ctx) => all.flatMap((rule) => rule(proposal, ctx));
}
