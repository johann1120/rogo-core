// A level of the doer/reviewer framework (design-levels-adoption 1.1): one doer, its reviewers per
// assurance level, the level above whose ids it traces to, the registered checks its delivery is
// held to, where a reviewer's below-level note goes, and the stage its obligations are tagged
// with. A level is a DECLARATION, not code: what is level-specific lives in it, in its contracts'
// adapters (`review-protocol/adapter.ts`, `DoerAdapter` / `ReviewerAdapter`) and in its registered
// checks (`check.ts`) — the framework branches on no activity type.
//
// The declarations are read where the step tables are BUILT (`pipeline/step-tables.ts` builds each
// gate row from one, `gate-rows.ts`); a started change request runs the rows its frozen definition
// snapshot holds (`domain/definition-snapshot.ts`), so a declaration edited later changes the NEXT
// change request only, and the workflow never reads one.
//
// Pure data, no imports beyond types: the step tables import the declarations, so nothing they
// reach may reach the tables back.

import type { ObligationStage } from '../../../governance/core/obligation-ledger/stage.js';
import type { DoerFlowName } from '../doer-flows/shared/flow.js';
import type { AssuranceLevel } from '../domain/assurance-level.js';
import type { PriorOutputPromptView } from '../domain/prior-output.js';
import type { CompletionDeclaration } from './completion-sources.js';

/**
 * The stage a level's obligations are tagged with (design-levels-adoption 3.4): `architect` for the
 * solution architect, `design` for the detailed design and the planner, `code` for the developer
 * and its code review. An item tagged with another stage is not on the level's list
 * (`governance/core/obligation-ledger/stage.ts`).
 */
export type LevelStage = ObligationStage;

/** The reviewers a level's gate runs, by assurance level: one reviewer per level today. */
export type ReviewersByLevel = Readonly<Record<AssuranceLevel, readonly string[]>>;

export interface ReviewAndFixDeclaration {
  readonly revisedWork: string;
  readonly sourceViews?: Readonly<Record<string, PriorOutputPromptView>>;
  readonly independentEvidence?: boolean;
}

export interface LevelDefinition {
  readonly completion?: CompletionDeclaration;
  // The level's id — what another level names as its `parent` or `noteDownTo`.
  readonly id: string;
  // The activity type that delivers the level's work.
  readonly doer: string;
  // Who reviews that delivery, per assurance level.
  readonly reviewers: ReviewersByLevel;
  // The level whose ids this one's delivery must trace to; null: the top level, whose ids trace to
  // the request's requirements alone.
  readonly parent: string | null;
  // The level its ids trace to when its parent's level did not run on this change request — a
  // triage depth at which the table skips it (design-levels-adoption 9.2: the planner builds on the
  // architect's design at `minimal`). Absent: its parent always runs before it.
  readonly parentWhenSkipped?: string;
  // The registered checks (`check.ts`) the doer's delivery is held to, by id — each resolved in the
  // check registry, and each one function for the doer's gate and the reviewer alike.
  readonly checks: readonly string[];
  // The level whose brief a reviewer's `note_down` — a defect below this level — is carried into;
  // null: none below it (the developer's, the bottom level).
  readonly noteDownTo: string | null;
  // The stage this level's obligations are tagged with.
  readonly stage: LevelStage;
  // Whether this level's gate routes a design correction (plan-review-on-the-shared-doer-reviewer-
  // base 5.3): a finding its reviewers file against an upstream level's delivery — or one an
  // upstream gate's reviewer recorded and nobody has corrected yet — sends that level's doer back
  // instead of this level's own. The planner's gate does; absent: it does not.
  readonly routesDesignCorrections?: boolean;
  // Whether this level's doer runs on over a budget ceiling (5.1): a run stopped at its budget
  // continues as the same owner instead of failing. The developer's does; absent: it does not.
  readonly continuesAcrossBudget?: boolean;
  readonly flow?: DoerFlowName;
  readonly reviewAndFix?: ReviewAndFixDeclaration;
  readonly personDoerKeepsHandoff?: boolean;
}

/** Every reviewer a level names at any assurance level, once each, in level order. */
export function reviewersOf(level: LevelDefinition): string[] {
  return [...new Set([...level.reviewers[1], ...level.reviewers[2], ...level.reviewers[3]])];
}
