// The derived model every plan-progress component renders from. No component
// below `PlanChecklist` and `derive.ts` reads `CrSnapshot` — a selector reads
// it, a component takes what came out. `PlanChecklist` takes no `CrSnapshot`
// prop below its own root; `requirementId` rides on `ItemRow` for the
// evidence strategies that still resolve one, but the checklist renders the
// row as text and never dereferences it.

import type { NodeState } from '@/change-requests/components/WorkflowDiagram/deriveStepStatus';

import type { LiveStepWhy } from './live-step';

export interface Stage {
  readonly id: string;
  readonly title: string;
  readonly state: NodeState;
  readonly nodeId: string;
  // What `onSelect` reports alongside `nodeId` — the rail/graph key by
  // (nodeId, activityType) pairs, not nodeId alone. `null` for a gate/child
  // step with no single activity of its own.
  readonly activityType: string | null;
}

// The stage holding what is happening now (`liveStepOf`, cr-focus-view-declutter
// 4.2): its id, the state its chip shows — the stage's own, except a step the
// run stopped on, which is `failed` — and why it is current.
export interface CurrentStage {
  readonly id: string;
  readonly state: NodeState;
  readonly why: LiveStepWhy;
}

export type PhaseStatusWord =
  | 'not started'
  | 'building'
  | 'in review'
  | 'verifying'
  | 'committing'
  | 'waiting for you'
  | 'blocked'
  | 'failed'
  | 'cancelled'
  | 'done';

// Populated only when `state` is `'waiting'` — the open ticket hosting this
// step, for the phase card's action slot (open session / open in VS Code).
export interface PhaseStepTicket {
  readonly id: string;
  // `ask`: a run asked the person (05-asking-the-person).
  readonly kind: 'human' | 'auto_session' | 'user_session' | 'ask';
  readonly vscodeDeepLink: string | null;
}

export interface PhaseStepDot {
  readonly id: string;
  readonly title: string;
  readonly state: NodeState;
  readonly nodeId: string;
  readonly activityType: string | null;
  readonly openTicket: PhaseStepTicket | null;
}

// `started` is the step the developer is on right now — a state a file or a
// requirement row never had, and the reason the checklist can say WHERE the
// work is rather than only how much of it is left.
// `skipped`: a plan step the phase no longer owes (agent-cr-wait-note-and-step-handoff 5.1).
export type ItemTick = 'done' | 'pending' | 'started' | 'warning' | 'skipped';

export interface ItemRow {
  readonly id: string;
  readonly label: string;
  readonly tick: ItemTick;
  readonly detail?: string;
  readonly muted?: boolean;
  // A file row (activity-cards-rework Phase 2): the path opens the file, the
  // op letter and the test word ride on the `FileRow`.
  readonly path?: string;
  readonly op?: string;
  readonly isTest?: boolean;
  // A requirement row: the id renders as a `RequirementChip` (the only way an
  // id is rendered), `label` is the statement.
  readonly requirementId?: string;
  // An open plan step — not done, not skipped, in a phase not closed: what the CR page's Skip
  // names (5.2). Absent on every other row.
  readonly skippable?: { readonly planPhaseId: string; readonly stepId: string };
  // `false` only on a row the plan never named (an unplanned file). Planned by
  // omission — every other strategy's rows are things the plan asked for.
  // `derive.ts` counts `itemsDone`/`itemsPlanned` over planned rows only.
  readonly planned?: boolean;
}

export interface ItemGroup {
  readonly kind: string;
  readonly title: string;
  readonly items: readonly ItemRow[];
}

export interface PhaseProgress {
  readonly id: string;
  readonly phaseNumber: number;
  readonly title: string;
  readonly delivers: readonly string[] | null;
  readonly riskiestPart: string | null;
  readonly status: PhaseStatusWord;
  readonly waitingStepTitle: string | null;
  readonly receiptSha7: string | null;
  readonly steps: readonly PhaseStepDot[];
  // Steps that reached `success` (or were routed around), out of the phase's
  // renderable steps — the strip's progress bar sums these across phases.
  readonly stepsDone: number;
  readonly stepsTotal: number;
  readonly itemGroups: readonly ItemGroup[];
  // The phase's steps as `plan.yaml` declares them — the checklist's rows
  // (`plan-phases-and-steps.md` Design §4). Empty for a CR whose plan has no
  // steps (one written before they existed), and the checklist then falls
  // back to `itemGroups` rather than showing a phase with nothing under it.
  readonly planSteps: readonly ItemRow[];
  // Planned rows only, on both halves — a phase that touched every file it
  // named reads `8 of 8`, however many extras it also touched. The extras are
  // `itemsFlagged`, alongside any planned row that ended `warning` (a planned
  // file the phase completed without touching).
  readonly itemsDone: number;
  readonly itemsPlanned: number;
  readonly itemsFlagged: number;
}

export interface PlanClose {
  readonly prUrl: string | null;
  readonly merged: boolean | null;
  readonly mergeSha7: string | null;
  // preview-deploy plan, Phase 3 — false only on an explicit
  // integration_review rejection; null before cr_closer has run at all.
  // Absent on a record from before this shipped reads as `true` (deriveClose).
  readonly integrated: boolean | null;
}

export interface PlanProgress {
  readonly stages: readonly Stage[];
  // Null when nothing is live, or the live step sits in no stage.
  readonly currentStage: CurrentStage | null;
  readonly planWritten: boolean;
  readonly phases: readonly PhaseProgress[];
  // The phase the header sentence names — the first one not yet done, or the
  // last one once every phase is. `null` only when there are no phases.
  readonly currentPhaseIndex: number | null;
  readonly stepsDone: number;
  readonly stepsTotal: number;
  // The three per-phase counts, summed across phases.
  readonly itemsDone: number;
  readonly itemsPlanned: number;
  readonly itemsFlagged: number;
  // The `files` group alone — the only evidence kind finer than "the phase
  // ended" (`requirements` and `beyondCode` tick on `phaseCompleted` and say
  // so in their detail line). The header renders THIS pair, never the summed
  // items: a detail line saying "assumed" cannot travel into a header figure.
  readonly filesDone: number;
  readonly filesPlanned: number;
  // The plan named a different phase count than the snapshot's rows — a
  // resynthesis is stale or in flight. Never a crash, never a silent re-map:
  // the phase list still renders from the live rows, with a notice.
  readonly mismatch: boolean;
  readonly close: PlanClose;
}
