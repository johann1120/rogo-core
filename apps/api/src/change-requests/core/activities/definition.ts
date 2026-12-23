// The shape one activity type declares (doc-catalog decision 2026-09-01).
// Lives apart from the ACTIVITY_TYPES aggregator so a `<type>/definition.ts`
// imports only THIS module — the aggregator imports every definition, and a
// definition importing the aggregator back would be a cycle.

import type { z } from 'zod';

import type { contextRequirementSchema } from '../domain/context-requirement-schema.js';
import type { PriorOutputPromptView, PriorOutputRole } from '../domain/prior-output.js';

// The AUTHORED shape (`required` optional, defaults applied at parse time) —
// definitions read like the seed literals they replaced, and the derived
// seed rows stay byte-for-byte identical to the pre-registry seed.
export type ContextRequirementInput = z.input<typeof contextRequirementSchema>;

export type ActivityRole =
  | 'analyst'
  | 'designer'
  | 'planner'
  | 'coder'
  | 'reviewer'
  | 'verifier'
  | 'committer'
  | 'closer';

// Where this activity sits in the pipeline (admin-ui-execution-and-defaults
// Phase 0) — drives the Execution spine's stage bands. A gate-cycle sub-step
// reachable from more than one review family (the retired `refutation`) was
// pinned to the stage it fired from most often, not every stage it could
// theoretically run in.
export type ActivityStage = 'intake' | 'design' | 'planning' | 'implementation' | 'close';

export interface ActivityTypeDefinition {
  type: string;
  displayName: string;
  mode: 'agent' | 'system';
  role: ActivityRole;
  stage: ActivityStage;
  outputShape:
    | 'document'
    | 'plan'
    | 'code_change'
    | 'review_decision'
    | 'system_result'
    | 'structured';
  // Registered StructuredContract id; absent = legacy prose activity.
  structuredContract?: string;
  // Never worked from a person's own editor: a `user_session` profile is
  // refused for it. `/rogo-verdict` delivers into a CR's step folder, and an
  // activity that runs outside a CR (change request intake) has none.
  hostedOnly?: true;
  // false = seeded but has no caller (the dead levels); document routing
  // and role expansion skip it.
  live: boolean;
  contextRequirements: ContextRequirementInput[];
  // Subjects this activity reads documents about — feeds the
  // `doc.concerns ∩ activity.concerns` routing axis.
  concerns: string[];
  // Shared prompt sections appended to this activity's template, in this
  // order, by PromptResolver (claude-5-prompt-alignment Phase 2). Filenames
  // under `_docs/prompts/_blocks/`. Absent = none.
  //
  // Code-owned like the rest of the definition, and deliberately NOT a DB
  // column: which rules a role is given is a property of the role, so it
  // belongs in the same commit as the prompt it modifies — not in a seeded
  // row that can drift from the file.
  promptBlocks?: string[];
  // Shared prompt sections PREPENDED to this activity's template, in this
  // order, before anything else (agent-submit-reliability-and-diagnosis 3c).
  //
  // A separate field rather than a flag on `promptBlocks` because position is
  // the whole point. `promptBlocks` appends, which is right for a rule the
  // model applies WHILE working — scope discipline, grounding, severity. It is
  // wrong for the one instruction that has to be read before the model decides
  // what to do at all: `design_triage` wrote prose instead of calling its
  // submit tool, and its output contract appeared once, about 7 KB in.
  leadBlocks?: string[];
  // What each declared `prior_output` shows in THIS activity's prompt, keyed
  // by the prior activity type (pipeline-efficiency #11). A type not listed takes
  // the consumer default below, or is shown whole when none is declared. It shapes the prompt only: the gate context, the contract's
  // prompt brief and every code reader get the whole record. Code-owned like
  // `promptBlocks`, not a DB column — which fields a step works from is a
  // property of the step, reviewed in the same commit as its prompt.
  priorOutputPrompt?: Readonly<Record<string, PriorOutputPromptView>>;
  // A consumer's view for every source without an explicit entry. Absent preserves whole records.
  priorOutputPromptDefault?: PriorOutputPromptView;
  // Consumer presentation, implemented by the shared completion renderer. Absent = detailed.
  completionPresentation?: 'concise';
  // Discover accepted sources without inlining their records.
  promptSourceIndex?: true;
  // The same, keyed by the SIDE of the reviewer's gate a role-relative `prior_output` directive
  // reads (`of`, plan-review-on-the-shared-doer-reviewer-base 5.2): the delivery under review and
  // the levels it builds on, resolved to their activity types from the level this activity reviews
  // (`activityPriorOutputPrompt`). A type keyed in `priorOutputPrompt` too takes that view.
  priorOutputPromptBySide?: Readonly<Partial<Record<PriorOutputRole, PriorOutputPromptView>>>;
  // This activity's SUBJECT is the phase worktree's uncommitted working tree,
  // not a commit.
  //
  // True for the code reviewers and nothing else. Their subject is the
  // developer's source edits, and `phase_committer` — the step that turns
  // those into a commit — runs AFTER the review gate that contains them
  // (`step-tables.ts`: developer 1, gate 2, remote_ci 3, phase_committer 4).
  // So at review time the code exists only as working-tree changes in the CR
  // worktree.
  //
  // Every other reviewer reads a committed `_rogo/` document and is happy
  // with any checkout of the CR branch tip. This flag is what tells the
  // VS Code path to open the CR worktree itself rather than provisioning the
  // reviewer a private one — which is a clean checkout of a commit that, by
  // design, does not contain the code.
  //
  // Declared, not derived from role/stage: `local_verification` shares the
  // same stage and the same pre-commit position, and a predicate broad enough
  // to catch it would be a guess about the next activity somebody adds.
  reviewsWorkingTree?: boolean;
  // Which files a `paths`-scoped `_rogo` document is matched against when it
  // is delivered to this activity (pipeline-efficiency #12a). The committed
  // `documents-profile.json` stays the CR-wide superset; this only narrows
  // one activity's slice of it, deterministically, from files every host of
  // the same run reads alike:
  //   'plan'          the plan file's — this phase's (its own and its
  //                   steps') at a phase step, every phase's at CR level.
  //   'working_tree'  the phase's uncommitted files (the gate's "Now" rule)
  //                   at a phase step; at CR level there is none, so the
  //                   superset.
  // Absent: the files are not known yet at this point — intake, design, the
  // triages, and the release planner that writes the plan — and every
  // path-scoped document is delivered. A read that fails also delivers the
  // superset, with a warning: over-delivering costs bytes, under-delivering
  // hides an obligation.
  documentPaths?: 'plan' | 'working_tree';
  // The target branch must merge into the change request before this activity runs
  // (_plans/merge-conflict-with-main.md): the executor fetches origin and trial-merges the target
  // into the CR's head first; a conflict is stored and refuses the activity, so the CR parks as a
  // merge conflict instead of reviewing a change that cannot land. `true`: before every run (the
  // final review). `'outside_phase'`: before a run at change-request scope only (the merge gate's
  // checks; inside a phase the target is not asked). The closer checks on its own, before it
  // integrates.
  needsMergeableBase?: true | 'outside_phase';
  // A doer that runs before the build takes the latest target branch in first
  // (`core/pipeline/take-target.ts`): the workflow asks before each of its runs, and the branch
  // is fast-forwarded or merged to `origin/<target>`, so the step works on the
  // code as it is now. Declared, never derived: a reviewer never takes it, so it judges the tree
  // its doer delivered on.
  takesTargetFirst?: true;
}
