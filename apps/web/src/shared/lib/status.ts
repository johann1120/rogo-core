import {
  type CrStatus,
  deliveryGroupOf,
  type InFlightState,
  type ScopeLevel,
} from '@rogo/api-schemas';

import type { NodeState } from '@/change-requests/components/WorkflowDiagram/deriveStepStatus';

/**
 * Single source of truth for status/severity/entity color coding.
 * Everything here is built on the semantic tokens in app/globals.css —
 * no raw palette utilities, no hex, no per-theme pairs (tokens flip instead).
 *
 * Soft chips use `bg-<token>/15 text-<token>` so they read as tinted chips
 * on both themes without per-theme classes. Class strings must stay literal
 * (Tailwind's scanner cannot expand dynamic concatenation).
 */

/** CR lifecycle status → soft chip classes (list page, CR detail, pills). */
export const CR_STATUS_CHIP: Record<string, string> = {
  draft: 'bg-muted text-muted-foreground',
  cancelled: 'bg-muted text-muted-foreground',
  requirements: 'bg-chart-1/15 text-chart-1',
  design: 'bg-chart-1/15 text-chart-1',
  design_review: 'bg-chart-1/15 text-chart-1',
  planning: 'bg-chart-2/15 text-chart-2',
  plan_review: 'bg-chart-2/15 text-chart-2',
  implementation: 'bg-chart-3/15 text-chart-3',
  final_review: 'bg-chart-3/15 text-chart-3',
  completed: 'bg-success/15 text-success',
  // The domain overloads `blocked` for two very different parks: a genuine
  // operator-blocker (needs a worktree fix + Resume) and the wait on an open
  // human/interactive ticket. The UI splits them — `awaiting_human` is a
  // display-only status derived from (status === 'blocked' && openTickets > 0).
  blocked: 'bg-warning/15 text-warning',
  awaiting_human: 'bg-info/15 text-info',
  // A person stepped into a running step and has not carried on (04-join-any-session).
  stepped_in: 'bg-info/15 text-info',
  paused: 'bg-warning/15 text-warning',
  failed: 'bg-destructive/15 text-destructive',
};

export const DEFAULT_STATUS_CHIP = 'bg-muted text-muted-foreground';

export function crStatusChip(status: string): string {
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  return CR_STATUS_CHIP[status] ?? DEFAULT_STATUS_CHIP;
}

/** Display label where the raw status name would mislead. */
const CR_STATUS_LABEL: Record<string, string> = {
  awaiting_human: 'waiting for you',
  stepped_in: 'stepped in',
};

export function crStatusLabel(status: string): string {
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  return CR_STATUS_LABEL[status] ?? status;
}

/**
 * Request kind → soft chip classes. What the requester filed, not how far it
 * has got — a bug and a feature can both sit in `implementation`, so this is
 * a second, orthogonal axis to CR_STATUS_CHIP and gets its own colours.
 *
 * `destructive` for bugs is deliberate: it is the one kind that means
 * something is broken right now, and it should catch the eye in a list.
 */
export const REQUEST_KIND_CHIP: Record<string, string> = {
  bug: 'bg-destructive/15 text-destructive',
  feature: 'bg-success/15 text-success',
  change: 'bg-info/15 text-info',
  chore: 'bg-muted text-muted-foreground',
};

/** Unclassified is a real state (filed before intake ran) — render it plainly. */
export const UNCLASSIFIED_KIND_CHIP = 'bg-muted text-muted-foreground';

export function requestKindChip(kind: string | null | undefined): string {
  if (kind === null || kind === undefined) return UNCLASSIFIED_KIND_CHIP;
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  return REQUEST_KIND_CHIP[kind] ?? UNCLASSIFIED_KIND_CHIP;
}

/** Em-dash rather than an empty cell: "nobody classified this" is information. */
export function requestKindLabel(kind: string | null | undefined): string {
  return kind ?? '—';
}

/**
 * Workflow graph node states (FlowNodes) — ring/dot/icon per NodeState, and
 * `chip`: the soft chip the Focus stage strip puts on its current stage
 * (cr-focus-view-declutter 4.1).
 */
export const NODE_STATE: Record<
  NodeState,
  { ring: string; dot: string; icon: string; chip: string }
> = {
  pending: {
    ring: 'border-border',
    dot: 'text-muted-foreground',
    icon: '○',
    chip: 'bg-muted text-muted-foreground',
  },
  active: {
    ring: 'border-info',
    dot: 'text-info animate-pulse',
    icon: '●',
    chip: 'bg-info/15 text-info',
  },
  success: {
    ring: 'border-success',
    dot: 'text-success',
    icon: '✓',
    chip: 'bg-success/15 text-success',
  },
  invalid: {
    ring: 'border-warning',
    dot: 'text-warning',
    icon: '!',
    chip: 'bg-warning/15 text-warning',
  },
  failed: {
    ring: 'border-destructive',
    dot: 'text-destructive',
    icon: '✕',
    chip: 'bg-destructive/15 text-destructive',
  },
  // waiting = an open human/interactive ticket sits on this step (needs you).
  // blocked = a genuine operator-blocker (needs a fix, then Resume).
  waiting: {
    ring: 'border-info',
    dot: 'text-info animate-pulse',
    icon: '⚑',
    chip: 'bg-info/15 text-info',
  },
  blocked: {
    ring: 'border-warning',
    dot: 'text-warning',
    icon: '⚠',
    chip: 'bg-warning/15 text-warning',
  },
  // stepped_in = a person stepped into the step's run and it stopped for them
  // (04-join-any-session): calm info, no pulse — it waits on their carry-on.
  stepped_in: {
    ring: 'border-info',
    dot: 'text-info',
    icon: '‖',
    chip: 'bg-info/15 text-info',
  },
  // skipped = the triage routed around this step. Muted like `pending` on
  // purpose, but with a distinct glyph: it reads as "not happening" rather
  // than "not yet".
  skipped: {
    ring: 'border-border',
    dot: 'text-muted-foreground',
    icon: '⤳',
    chip: 'bg-muted text-muted-foreground',
  },
  // queued = in line for a preview slot (rogo-preview-cap-and-build 4.5): it
  // continues by itself, so nothing pulses and nothing asks for attention —
  // `waiting` is the one that needs you. A calm info ring and a clock glyph
  // tell it from `pending` ("not yet") at a glance.
  queued: {
    ring: 'border-info/30',
    dot: 'text-muted-foreground',
    icon: '◷',
    chip: 'bg-info/10 text-info',
  },
};

/**
 * Plan checklist glyphs (`_plans/plan-checklist-component.md`) — one table,
 * both levels: the phase row's tone (five buckets, derived from
 * `PhaseStatusWord`) and the item row's tone (`ItemTick`). `blocked` and
 * `failed` are split on purpose — `blocked` means "fix it, then Resume",
 * `failed` means it's over.
 */
export const PLAN_TICK = {
  phase: {
    done: { icon: '☑', dot: 'text-success' },
    now: { icon: '◐', dot: 'text-accent' },
    blocked: { icon: '⚠', dot: 'text-warning' },
    failed: { icon: '⚠', dot: 'text-destructive' },
    'not-started': { icon: '☐', dot: 'text-muted-foreground' },
  },
  item: {
    done: { icon: '☑', dot: 'text-success' },
    pending: { icon: '☐', dot: 'text-muted-foreground' },
    // The step the developer is ON — same "amber means now" as a running
    // phase, one level down (`plan-phases-and-steps.md` Design §4).
    started: { icon: '◐', dot: 'text-accent' },
    warning: { icon: '⚠', dot: 'text-warning' },
    // A step the phase no longer owes: crossed out of the work, not done.
    skipped: { icon: '⊘', dot: 'text-muted-foreground' },
  },
} as const;

/** Activity/run status → dot color (ActivityDetailPanel RunStatus). */
export function activityDot(status: string): string {
  switch (status) {
    case 'success':
    case 'completed': {
      return 'text-success';
    }
    case 'in_progress':
    case 'active': {
      return 'text-info';
    }
    case 'failed': {
      return 'text-destructive';
    }
    case 'blocked': {
      return 'text-warning';
    }
    default: {
      return 'text-muted-foreground';
    }
  }
}

/**
 * File-operation badge. Two vocabularies share this map: the developer's own
 * self-reported `create`/`modify`/`delete` (evidence/context.ts), and the
 * git-diff letters `changedFiles()` returns (activity-cards-rework Phase 3,
 * `GitService.port.ts`'s `'A'|'M'|'D'|'R'`) — both land on the same badge, so
 * a `FileRow` never cares which source produced its `op`.
 */
const OP_BADGE = new Map<string, { cls: string; char: string; label: string }>([
  ['create', { cls: 'text-success', char: 'A', label: 'created' }],
  ['modify', { cls: 'text-warning', char: 'M', label: 'modified' }],
  ['delete', { cls: 'text-destructive', char: 'D', label: 'deleted' }],
  ['A', { cls: 'text-success', char: 'A', label: 'added' }],
  ['M', { cls: 'text-warning', char: 'M', label: 'modified' }],
  ['D', { cls: 'text-destructive', char: 'D', label: 'deleted' }],
  ['R', { cls: 'text-info', char: 'R', label: 'renamed' }],
]);

export function opBadge(
  operation: string,
): { cls: string; char: string; label: string } | undefined {
  return OP_BADGE.get(operation);
}

/**
 * `+42`/`−7` — the one formatting for a line-count delta, shared by `Numbers`
 * and `FileDialog`'s header so a diff's shape reads identically everywhere it
 * appears. A real minus sign (U+2212), not a hyphen — it is set at the same
 * width as the digits next to it, which a hyphen is not.
 */
export interface DiffCount {
  readonly additions: string;
  readonly deletions: string;
}

export function diffCount(additions: number, deletions: number): DiffCount {
  return { additions: `+${String(additions)}`, deletions: `−${String(deletions)}` };
}

/** Unified diff line coloring (ActivityDetailPanel DiffView). */
export function diffLineClass(line: string): string {
  if (line.startsWith('+')) return 'text-success';
  if (line.startsWith('-')) return 'text-destructive';
  if (line.startsWith('@@')) return 'text-info';
  return '';
}

/**
 * A merge conflict's text (merge-conflict-with-main 4.4): each side's own lines tinted — the
 * target branch's (left) and this change request's (right) apart, Claude's suggestion as an
 * assisted value is — and the lines around them muted, as a diff mutes its context.
 */
export function conflictTextClass(part: 'left' | 'right' | 'merged' | 'context'): string {
  switch (part) {
    case 'left': {
      return 'bg-info/10 text-foreground';
    }
    case 'right': {
      return 'bg-success/10 text-foreground';
    }
    case 'merged': {
      return 'bg-accent/10 text-foreground';
    }
    case 'context': {
      return 'text-muted-foreground';
    }
  }
}

/** Notification severity → left-border rail (NotificationBell). */
export function severityRail(severity: string): string {
  switch (severity) {
    case 'blocker':
    case 'error': {
      return 'border-l-2 border-destructive';
    }
    case 'warning': {
      return 'border-l-2 border-warning';
    }
    default: {
      return 'border-l-2 border-border';
    }
  }
}

/** Org entity type → soft chip (org page pills). */
/**
 * Request-intake decision provenance chips (§11.2): who resolved it —
 * the owner answered, the code answered, or a suggested default was accepted.
 */
// The judge's marks on an item a run asked the person (_plans/mvp-rework/05-asking-the-person.md).
export const PERSON_ASK_MARK_CHIP = {
  not_checked: 'bg-warning/15 text-warning',
  overruled: 'bg-info/15 text-info',
} as const;

export const DECISION_SOURCE_CHIP: Record<string, string> = {
  owner: 'bg-info/15 text-info',
  code: 'bg-muted text-muted-foreground',
  default: 'bg-warning/15 text-warning',
  carried: 'bg-chart-5/15 text-chart-5',
};

/**
 * A change request's functional-area chips. `primary` is the area the change
 * is ABOUT and wears the brand accent — the same amber the intake picker uses
 * for a selected area, so one colour means "this area" across both surfaces.
 * `touched` is reached into but is not what the request is about, so it reads
 * as a neutral chip.
 */
export const AREA_ROLE_CHIP: Record<string, string> = {
  primary: 'bg-accent/15 text-accent',
  touched: 'bg-muted text-muted-foreground',
};

/**
 * A change request's functional area that is not one the code map has yet
 * (_plans/mvp-rework/15-functional-domain-gates.md): `new`, which this change
 * creates, and `amend`, whose definition or folder it changes. Info for a new
 * one, warning for an amendment — it changes something others rely on.
 */
export const AREA_STATUS_CHIP: Record<string, string> = {
  new: 'bg-info/15 text-info',
  amend: 'bg-warning/15 text-warning',
};

export function areaStatusChip(status: string): string {
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  return AREA_STATUS_CHIP[status] ?? DEFAULT_STATUS_CHIP;
}

export function areaRoleChip(role: string): string {
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  return AREA_ROLE_CHIP[role] ?? DEFAULT_STATUS_CHIP;
}

export const ENTITY_CHIP: Record<string, string> = {
  client: 'bg-chart-3/15 text-chart-3',
  customer: 'bg-chart-1/15 text-chart-1',
  product: 'bg-success/15 text-success',
  project: 'bg-warning/15 text-warning',
  repository: 'bg-muted text-muted-foreground',
};

// ── Assessment verdicts (intake review) ────────────────────────────────────
// The verdict verb the analyst chose, in the owner's language. Its chip went
// with the in-CR intake screens (stage 2, chunk 4h); the words stay for the
// step headline of a CR that still ran its intake inside itself.

const VERDICT_LABEL: Record<string, string> = {
  proceed: 'Ready to build',
  proceed_when_answered: 'Ready once you answer below',
  reject: 'Not proceeding',
  duplicate_of: 'Already covered by another request',
  defer: 'Not now',
  split: 'Needs splitting up',
};

export function verdictLabel(outcome: string): string {
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  return VERDICT_LABEL[outcome] ?? outcome;
}

// ── Design review (web-review-surface §5) ──────────────────────────────────
// The reviewer's per-section verb (req §20) and the redline's section status
// (req §19). Kept here, not in the components, so the surface cannot grow a
// second colour language for the same four words.

const DISPOSITION_CHIP: Record<string, string> = {
  accept: 'bg-success/15 text-success',
  edit: 'bg-info/15 text-info',
  question: 'bg-warning/15 text-warning',
  flag: 'bg-destructive/15 text-destructive',
};

export function dispositionChip(verb: string): string {
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  return DISPOSITION_CHIP[verb] ?? DEFAULT_STATUS_CHIP;
}

// `unchanged` gets no chip at all — the absence of a badge IS the state, and a
// muted "unchanged" pill on every carried-forward section is noise.
const SECTION_STATUS_CHIP: Record<string, string> = {
  modified: 'bg-warning/15 text-warning',
  added: 'bg-success/15 text-success',
  removed: 'bg-destructive/15 text-destructive',
};

export function sectionStatusChip(status: string): string {
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  return SECTION_STATUS_CHIP[status] ?? DEFAULT_STATUS_CHIP;
}

// ── Change state (_plans/high-level-design/plan.md, 7.2) ───────────────────
// What a design says about one of its parts: new, changed or removed, or
// unchanged (shown only to place the rest). Every vocabulary that says it
// lands here: a design component's `modified`, an Epic component's `changed`,
// a high-level design's element and field marks (`added`, `moved`). A move is
// a change. `SECTION_STATUS_CHIP` and `OP_BADGE` above stay apart: they speak
// about a review's sections and a diff's files, where "modified" is a warning.
export type ChangeState = 'new' | 'changed' | 'removed' | 'unchanged';

const CHANGE_STATE_OF = new Map<string, ChangeState>([
  ['new', 'new'],
  ['added', 'new'],
  ['changed', 'changed'],
  ['modified', 'changed'],
  ['moved', 'changed'],
  ['removed', 'removed'],
  ['unchanged', 'unchanged'],
]);

/** Any change word → its state; an unknown word reads as unchanged (muted). */
export function changeState(change: string): ChangeState {
  return CHANGE_STATE_OF.get(change) ?? 'unchanged';
}

/** How one change state draws: chip, card border, card tint, bare text, canvas stroke. */
export interface ChangeStyle {
  readonly chip: string;
  readonly border: string;
  readonly tint: string;
  readonly text: string;
  /** For a canvas (React Flow edges): a CSS variable, never a literal colour. */
  readonly stroke: string;
}

// Removed and unchanged borders are dashed: gone, or only context.
const CHANGE_STYLE = new Map<ChangeState, ChangeStyle>([
  [
    'new',
    {
      chip: 'bg-success/15 text-success',
      border: 'border-success',
      tint: 'bg-success/10',
      text: 'text-success',
      stroke: 'var(--color-success)',
    },
  ],
  [
    'changed',
    {
      chip: 'bg-info/15 text-info',
      border: 'border-info',
      tint: 'bg-info/10',
      text: 'text-info',
      stroke: 'var(--color-info)',
    },
  ],
  [
    'removed',
    {
      chip: 'bg-destructive/15 text-destructive',
      border: 'border-dashed border-destructive',
      tint: 'bg-destructive/10',
      text: 'text-destructive',
      stroke: 'var(--color-destructive)',
    },
  ],
]);

const UNCHANGED_STYLE: ChangeStyle = {
  chip: 'bg-muted text-muted-foreground',
  border: 'border-dashed border-border',
  tint: 'bg-card',
  text: 'text-muted-foreground',
  stroke: 'var(--color-muted-foreground)',
};

/** How any change word (or a `ChangeState`) draws. */
export function changeStyle(change: string): ChangeStyle {
  return CHANGE_STYLE.get(changeState(change)) ?? UNCHANGED_STYLE;
}

/** The soft chip for any change word (`new`, `modified`, `changed`, `added`, `moved`, …). */
export function changeChip(change: string): string {
  return changeStyle(change).chip;
}

// ── Review panels (review-panels 5.2) ──────────────────────────────────────
// What a panel's consolidator did with one member's item: kept it as one of
// its own, merged it into one, or dropped it with a reason. Not the design
// review's accept/edit/question/flag (`dispositionChip`) — a different act on
// a different thing. A drop is the one a reader must check, so it carries the
// warning tone.
const PANEL_DISPOSITION_CHIP = new Map<string, string>([
  ['kept', 'bg-success/15 text-success'],
  ['merged', 'bg-info/15 text-info'],
  ['dropped', 'bg-warning/15 text-warning'],
]);

export function panelDispositionChip(outcome: string): string {
  return PANEL_DISPOSITION_CHIP.get(outcome) ?? DEFAULT_STATUS_CHIP;
}

// The stacked-members badge ("2 + 1") on a panel step's graph node and rail
// row (in-session-doer-validation 11.2): a shape, not a state, so a neutral
// categorical tone that no node state uses.
export const PANEL_SHAPE_CHIP = 'bg-chart-4/15 text-chart-4';

// A reviewer's word on one obligation (in-session-doer-validation 11.1): a
// confirm that holds, a confirm that gave no reason — the one a reader must
// check, so warning — and a dispute. `confirmed_no_reason` also flags a
// member's dispute a consolidator confirmed with no disposition entry: the
// overrule gave no reason either.
const ATTESTATION_CHIP = new Map<string, string>([
  ['confirmed', 'bg-success/15 text-success'],
  ['confirmed_no_reason', 'bg-warning/15 text-warning'],
  ['disputed', 'bg-destructive/15 text-destructive'],
  // On the round's failed list (obligation-list-review-and-scoped-revision 2.2): a rejecting
  // validator's dispute, a failed verification or a person's send-back the next doer must fix.
  ['failed', 'bg-destructive text-destructive-foreground'],
]);

export function attestationChip(state: string): string {
  return ATTESTATION_CHIP.get(state) ?? DEFAULT_STATUS_CHIP;
}

// ── The obligation ledger (design-review-convergence 7.8; moved in by
// in-session-doer-validation 11.5) ──────────────────────────────────────────

// An obligation's level: a `must` is the ink of the page, a `judgement` blocks
// only on a checkable toHold, an `explain` asks a reason, a `non-blocking` is
// answered and never blocks, a `guideline` is listed only.
const OBLIGATION_LEVEL_CHIP = new Map<string, string>([
  ['must', 'bg-primary text-primary-foreground'],
  ['judgement', 'bg-warning/15 text-warning'],
  ['explain', 'bg-info/15 text-info'],
  ['non-blocking', 'bg-muted text-foreground'],
  ['guideline', 'bg-muted text-muted-foreground'],
]);

export function obligationLevelChip(level: string): string {
  return OBLIGATION_LEVEL_CHIP.get(level) ?? DEFAULT_STATUS_CHIP;
}

// The doer's answer to one obligation (or its document's row).
const OBLIGATION_ANSWER_CHIP = new Map<string, string>([
  ['holds', 'bg-success/15 text-success'],
  ['not_applicable', 'bg-muted text-muted-foreground'],
  ['not_followed', 'bg-warning/15 text-warning'],
  ['waived', 'bg-warning/15 text-warning'],
]);

export function obligationAnswerChip(status: string): string {
  return OBLIGATION_ANSWER_CHIP.get(status) ?? DEFAULT_STATUS_CHIP;
}

// An owed obligation the doer gave no answer to.
export const OBLIGATION_NO_ANSWER_CHIP = 'bg-destructive/10 text-destructive';

// What code checked of one answer (in-session-doer-validation 11.1): the
// gate read the cited evidence and it held (`passed`), a submit naming it was
// refused (`refused` / `failed`), or nothing could be checked.
const EVIDENCE_CHECK_CHIP = new Map<string, string>([
  ['passed', 'bg-success/15 text-success'],
  ['refused', 'bg-destructive/15 text-destructive'],
  ['failed', 'bg-destructive/15 text-destructive'],
  ['not_checked', 'bg-muted text-muted-foreground'],
]);

export function evidenceCheckChip(state: string): string {
  return EVIDENCE_CHECK_CHIP.get(state) ?? DEFAULT_STATUS_CHIP;
}

const REVIEW_CHECK_CHIP = new Map<string, string>([
  ['observed', 'bg-success/15 text-success'],
  ['unavailable', 'bg-warning/15 text-warning'],
  ['interrupted', 'bg-warning/15 text-warning'],
  ['stale', 'bg-warning/15 text-warning'],
  ['timeout', 'bg-warning/15 text-warning'],
  ['none', 'bg-muted text-muted-foreground'],
]);

export function reviewCheckChip(state: string): string {
  return REVIEW_CHECK_CHIP.get(state) ?? DEFAULT_STATUS_CHIP;
}

const REPO_CHECK = new Map<string, { chip: string; label: string }>([
  ['passed', { chip: 'bg-success/15 text-success', label: 'passed' }],
  ['failed', { chip: 'bg-destructive/15 text-destructive', label: 'failed' }],
  ['unavailable', { chip: 'bg-warning/15 text-warning', label: 'could not run' }],
  ['nothing_to_run', { chip: 'bg-muted text-muted-foreground', label: 'nothing to run' }],
]);

export function repoCheckChip(outcome: string): string {
  return REPO_CHECK.get(outcome)?.chip ?? DEFAULT_STATUS_CHIP;
}

export function repoCheckLabel(outcome: string): string {
  return REPO_CHECK.get(outcome)?.label ?? outcome;
}

const EXPERIMENT_RESULT = new Map<string, { chip: string; label: string }>([
  ['passed', { chip: 'bg-success/15 text-success', label: 'passed' }],
  ['failed', { chip: 'bg-destructive/15 text-destructive', label: 'failed' }],
  ['error', { chip: 'bg-destructive/15 text-destructive', label: 'error' }],
  ['skipped', { chip: 'bg-muted text-muted-foreground', label: 'skipped' }],
  ['unavailable', { chip: 'bg-warning/15 text-warning', label: 'unavailable' }],
  ['tree_changed', { chip: 'bg-warning/15 text-warning', label: 'tree changed' }],
  ['aborted', { chip: 'bg-warning/15 text-warning', label: 'aborted' }],
]);

export const EXPERIMENT_NOT_RUN_CHIP = 'bg-muted text-muted-foreground';

export function experimentResultChip(state: string): string {
  return EXPERIMENT_RESULT.get(state)?.chip ?? DEFAULT_STATUS_CHIP;
}

export function experimentResultLabel(state: string): string {
  return EXPERIMENT_RESULT.get(state)?.label ?? state;
}

const REVIEW_TURN_CHIP = new Map<string, string>([
  ['approved', 'bg-success/15 text-success'],
  ['revised', 'bg-info/15 text-info'],
  ['sent_back', 'bg-warning/15 text-warning'],
  ['deferred', 'bg-warning/15 text-warning'],
]);

export function reviewTurnChip(outcome: string): string {
  return REVIEW_TURN_CHIP.get(outcome) ?? DEFAULT_STATUS_CHIP;
}

// The independent judge's call on one answer (in-session-doer-validation
// 5.6, 11.1). No call and a call the doer was never told stay muted: neither
// is a finding anyone acted on.
const JUDGE_CALL_CHIP = new Map<string, string>([
  ['supports', 'bg-success/15 text-success'],
  ['contradicts', 'bg-destructive/15 text-destructive'],
  ['unsupported', 'bg-warning/15 text-warning'],
  ['not_checked', 'bg-muted text-muted-foreground'],
  ['dropped', 'bg-muted text-muted-foreground'],
]);

export function judgeCallChip(result: string): string {
  return JUDGE_CALL_CHIP.get(result) ?? DEFAULT_STATUS_CHIP;
}

// A word carried from an earlier record (obligation-list-review-and-
// scoped-revision 3.3, 4.3): a judge call or an answer a revise carried from
// its base delivery, a confirm a reviewer carried from an earlier round —
// given in that run, not this one.
export const CARRIED_CHIP = 'bg-info/10 text-info';

// Where a concern of the round before stands at a checkpoint (verified-review-cycle 5.9): closed,
// not closed, nobody re-checked it, or its round not reviewed yet.
const FINDING_CLOSURE_CHIP = new Map<string, string>([
  ['closed', 'bg-success/15 text-success'],
  ['not_closed', 'bg-warning/15 text-warning'],
  ['unchecked', 'bg-muted text-muted-foreground'],
  ['pending', 'bg-info/10 text-info'],
]);

export function findingClosureChip(status: string): string {
  return FINDING_CLOSURE_CHIP.get(status) ?? DEFAULT_STATUS_CHIP;
}

// A part a revise changed outside what its failed list let it change
// (obligation-list-review-and-scoped-revision 3.4): allowed with a reason, but
// the reviewer must look at it, and the obligations citing it are owed again.
export const REVISE_OUT_OF_BOUNDS_CHIP = 'bg-warning/15 text-warning';

// The doer's answer to one ready-for-review question (in-session-doer-
// validation Phase 4): the evidence held, or the run changed the work.
const READY_CHECK_CHIP = new Map<string, string>([
  ['confirmed', 'bg-success/15 text-success'],
  ['changed', 'bg-info/15 text-info'],
]);

export function readyCheckChip(outcome: string): string {
  return READY_CHECK_CHIP.get(outcome) ?? DEFAULT_STATUS_CHIP;
}

// ── Step-panel kit vocabulary ───────────────────────────────────────────────
// Payload-driven values (a contract's own enum strings) index through a Map,
// never a bracket index on an object literal.

// Design depth — `minimal` or `full` — is the verdict the triage reaches and
// the design honours. It is the same fact on both cards, so it wears the same
// colour on both.
const DEPTH_CHIP = new Map<string, string>([
  ['minimal', 'bg-info/15 text-info'],
  ['full', 'bg-warning/15 text-warning'],
]);

export function depthChip(depth: string): string {
  return DEPTH_CHIP.get(depth) ?? DEFAULT_STATUS_CHIP;
}

// Findings/risks/issues share one severity vocabulary across the review
// contracts (design risk severities, code-review findings, cr_review
// issues) — one map, not one per panel.
const SEVERITY_CHIP = new Map<string, string>([
  ['blocking', 'bg-destructive/15 text-destructive'],
  ['critical', 'bg-destructive/15 text-destructive'],
  ['blocker', 'bg-destructive/15 text-destructive'],
  // A design review's `must_fix` comment, as a round's issue names it.
  ['must fix', 'bg-destructive/15 text-destructive'],
  ['high', 'bg-destructive/15 text-destructive'],
  ['major', 'bg-warning/15 text-warning'],
  ['medium', 'bg-warning/15 text-warning'],
  ['minor', 'bg-info/15 text-info'],
  ['info', 'bg-muted text-muted-foreground'],
  ['low', 'bg-muted text-muted-foreground'],
  ['nit', 'bg-muted text-muted-foreground'],
  ['note', 'bg-muted text-muted-foreground'],
]);

export function severityChip(value: string): string {
  return SEVERITY_CHIP.get(value) ?? DEFAULT_STATUS_CHIP;
}

// The run audit (_plans/cr-retro/run-audit-service.md, 5.2): a failed check that blocks, one that
// advises, a check that errored, and a pass.
const RUN_AUDIT_CHIP = new Map<string, string>([
  ['blocking', 'bg-destructive/15 text-destructive'],
  ['advisory', 'bg-warning/15 text-warning'],
  ['error', 'bg-destructive/15 text-destructive'],
  ['pass', 'bg-success/15 text-success'],
  // An obligation where it stood at seal (design-review-convergence 7.9), and the coverage
  // gauge's facts (7.10).
  ['disputed', 'bg-destructive/15 text-destructive'],
  ['unattested', 'bg-warning/15 text-warning'],
  ['not_reviewed', 'bg-muted text-muted-foreground'],
  ['confirmed', 'bg-success/15 text-success'],
  ['not_owed', 'bg-muted text-muted-foreground'],
  ['resolved', 'bg-info/15 text-info'],
  ['uncovered', 'bg-warning/15 text-warning'],
  ['off_list', 'bg-info/15 text-info'],
  ['refused', 'bg-muted text-muted-foreground'],
  // A provisional verdict a re-run replaced (attestation quality, in-session-doer-validation 10.3).
  ['superseded', 'bg-muted text-muted-foreground'],
  // A doer's claims by what backed them, the judge's calls left standing, and which in-session
  // check caught an item (doer.claims@1, review.ready_check@2; in-session-doer-validation 10.4).
  ['claim_only', 'bg-warning/15 text-warning'],
  ['unresolved', 'bg-warning/15 text-warning'],
  ['caught', 'bg-info/15 text-info'],
  ['not_caught', 'bg-muted text-muted-foreground'],
  ['gate_unknown', 'bg-muted text-muted-foreground'],
]);

export function runAuditChip(value: string): string {
  return RUN_AUDIT_CHIP.get(value) ?? DEFAULT_STATUS_CHIP;
}

// Review assurance level — L1/L2/L3 — rises in weight with the level, not in
// alarm: L3 is thorough, not a warning.
const LEVEL_CHIP = new Map<string, string>([
  ['L1', 'bg-muted text-muted-foreground'],
  ['L2', 'bg-info/15 text-info'],
  ['L3', 'bg-warning/15 text-warning'],
]);

export function levelChip(level: string): string {
  return LEVEL_CHIP.get(level) ?? DEFAULT_STATUS_CHIP;
}

// L3's refutation verdict on one finding — `survived` is the headline (the
// developer sees it next), `refuted` is the ordinary/expected outcome so it
// stays muted, and `unevaluable` is a gap in the kill stage rather than a
// clean result, so it wears the warning tone.
const REFUTATION_OUTCOME_CHIP = new Map<string, string>([
  ['survives', 'bg-info/15 text-info'],
  ['refuted', 'bg-muted text-muted-foreground'],
  ['unevaluable', 'bg-warning/15 text-warning'],
]);

export function refutationOutcomeChip(value: string): string {
  return REFUTATION_OUTCOME_CHIP.get(value) ?? DEFAULT_STATUS_CHIP;
}

// ── Review verdicts (design_review@1 / plan_review@1) ──────────────────────
// The verdict is the product: colour it like one, and say what it MEANS —
// "revise" alone does not tell a reader that the stage is going round again.
// Design review's three verdicts and plan review's five share `approve` and
// `revise`, so one map serves both rather than two maps disagreeing on the
// same word. A prose reviewer has no structured verdict, only `decision`
// (`approved`/`rejected`) — read through the same map, so a reader never has
// to know which kind of reviewer ran to know where the change request stands.
const REVIEW_VERDICT_CHIP = new Map<string, string>([
  ['approve', 'bg-success/15 text-success'],
  ['approved', 'bg-success/15 text-success'],
  ['approve_with_conditions', 'bg-info/15 text-info'],
  ['revise', 'bg-warning/15 text-warning'],
  ['rejected', 'bg-warning/15 text-warning'],
  // Stage-Gate's "recycle" (plan_review, L2+): the plan is fine, now is not
  // the time. Muted, not warning — nothing here is wrong.
  ['defer', 'bg-muted text-muted-foreground'],
  // Cannot be judged yet — something outside the plan is open (L3+). Reads
  // as blocked, same as `revise`, just not because the plan is wrong.
  ['hold', 'bg-warning/15 text-warning'],
  // The only tier that can say "this should not be built" (L3 only) —
  // destructive, because it ends the change request outright.
  ['kill', 'bg-destructive/15 text-destructive'],
]);

export function reviewVerdictChip(verdict: string): string {
  return REVIEW_VERDICT_CHIP.get(verdict) ?? DEFAULT_STATUS_CHIP;
}

const REVIEW_VERDICT_LABEL = new Map<string, string>([
  ['approve', 'approved'],
  ['approved', 'approved'],
  ['approve_with_conditions', 'approved with conditions'],
  ['revise', 'revision requested'],
  ['rejected', 'revision requested'],
  ['defer', 'deferred'],
  ['hold', 'on hold'],
  ['kill', 'killed'],
]);

// Unrecognized verdicts print verbatim rather than disappearing — a payload
// from a level or a contract this map has not caught up with still says
// something true.
export function reviewVerdictLabel(verdict: string): string {
  return REVIEW_VERDICT_LABEL.get(verdict) ?? verdict;
}

// One sentence, in the reader's language — `defer`/`hold`/`kill` are
// Stage-Gate vocabulary, not everyday English. `undefined` for an
// unrecognized verdict: a made-up sentence is worse than no sentence.
const REVIEW_VERDICT_MEANING = new Map<string, string>([
  ['approve', 'The work stands as written. The pipeline proceeds against it.'],
  ['approved', 'The reviewer accepted the work as it stands.'],
  [
    'approve_with_conditions',
    'The pipeline proceeds, and each condition is checked at its checkpoint.',
  ],
  ['revise', 'The work goes back for another cycle against the comments below.'],
  ['rejected', 'The work goes back for another cycle against the comments below.'],
  ['defer', 'The plan is fine — this is not the time to build it.'],
  ['hold', 'The plan cannot be judged yet — something outside it is still open.'],
  ['kill', 'The plan should not be built.'],
]);

export function reviewVerdictMeaning(verdict: string): string | undefined {
  return REVIEW_VERDICT_MEANING.get(verdict);
}

// ── Execution admin kit (admin-ui-execution-and-defaults Phase 1) ──────────
// The operator acts on exactly ONE distinction: did I set this here, or am I
// inheriting it. Which ancestor supplied it is a word (`sourceLabel`), not a
// colour — so this is deliberately a two-state map, not five scope-coloured
// ones. Accent is spent on exactly this: a value set at the scope you are
// viewing (Design plan, Tokens §1) — nowhere else in these pages uses it.
export type SourceState = 'inherited' | 'set-here';

const SOURCE_CHIP = new Map<SourceState, string>([
  ['inherited', 'bg-muted text-muted-foreground'],
  ['set-here', 'bg-accent/15 text-accent'],
]);

export function sourceChip(state: SourceState): string {
  return SOURCE_CHIP.get(state) ?? DEFAULT_STATUS_CHIP;
}

// Which of the two states a `from` scope is, relative to the scope the page
// is currently viewing.
export function sourceState(from: ScopeLevel, scope: ScopeLevel): SourceState {
  return from === scope ? 'set-here' : 'inherited';
}

const SCOPE_LEVEL_WORD = new Map<ScopeLevel, string>([
  ['global', 'global'],
  ['client', 'client'],
  ['customer', 'customer'],
  ['repository', 'repository'],
  ['change_request', 'this request'],
]);

// "set here" when the value was written at the scope being viewed;
// otherwise "from <level>" — the level name in words, never an id.
export function sourceLabel(from: ScopeLevel, scope: ScopeLevel): string {
  if (from === scope) return 'set here';
  return `from ${SCOPE_LEVEL_WORD.get(from) ?? from}`;
}

// Who works a step carries no urgency of its own, so "A person"/"Rogo" stay
// neutral; "Nobody" and unassigned ("—") both mean the step cannot run right
// now, which IS worth a glance — the one place this vocabulary spends a
// non-muted tone, and it is warning, not the reserved accent.
const WORKS_AS_CHIP = new Map<string, string>([
  ['A person', 'bg-muted text-muted-foreground'],
  ['Rogo', 'bg-muted text-muted-foreground'],
  ['Nobody', 'bg-warning/15 text-warning'],
  ['—', 'bg-warning/15 text-warning'],
]);

// Keyed by `worksAs()`'s own label strings (`lib/agents.ts`) — the two
// vocabularies are meant to be used together, never independently.
export function worksAsChip(label: string): string {
  return WORKS_AS_CHIP.get(label) ?? DEFAULT_STATUS_CHIP;
}

// ── Subscriptions (_plans/subscription-fallback/design.md, D11) ────────────
// A subscription's state, keyed by `subscriptionStatus()`'s own states
// (`lib/subscriptionWords.ts`). Red is kept for the one state only the
// operator can end — a login; a cooldown and a spent plan end on their own
// time, so they wait in amber; disabled is the operator's choice, so muted.
const SUBSCRIPTION_STATE_CHIP = new Map<string, string>([
  ['available', 'bg-success/15 text-success'],
  ['cooling_down', 'bg-warning/15 text-warning'],
  ['exhausted', 'bg-warning/15 text-warning'],
  ['needs_login', 'bg-destructive/15 text-destructive'],
  ['disabled', 'bg-muted text-muted-foreground'],
]);

export function subscriptionStateChip(state: string): string {
  return SUBSCRIPTION_STATE_CHIP.get(state) ?? DEFAULT_STATUS_CHIP;
}

// ── Model uses (_plans/jev/jev-pilots-implementation.md 2.12) ─────────────
// Whether a model a use names can answer from this box: ready in green; no URL
// or no key in amber (the box is missing a setting, the choice is fine);
// disabled muted, the operator's own choice on the Providers page.
const MODEL_USE_ROUTE_CHIP = new Map<string, string>([
  ['ready', 'bg-success/15 text-success'],
  ['no_url', 'bg-warning/15 text-warning'],
  ['no_key', 'bg-warning/15 text-warning'],
  ['disabled', 'bg-muted text-muted-foreground'],
]);

export function modelUseRouteChip(state: string): string {
  return MODEL_USE_ROUTE_CHIP.get(state) ?? DEFAULT_STATUS_CHIP;
}

// The suggestion beside a park (_plans/jev/jev-pilots-implementation.md 4.5): a soft info chip —
// advice, never a status — so it reads apart from the banner's warning.
export const PARK_SUGGESTION_CHIP = 'bg-info/10 text-info';

// What came of one entry of a change request's `next_to_run` / `unblock_cr` history
// (_plans/dispatcher-keeps-work-moving.md 4.4): done, refused, failed, still pending, suggested to a
// person, or a read that sent nothing.
const ACTION_HISTORY_OUTCOME_CHIP = new Map<string, string>([
  ['done', 'bg-success/10 text-success'],
  ['refused', 'bg-warning/15 text-warning'],
  ['failed', 'bg-destructive/10 text-destructive'],
  ['pending', 'bg-info/10 text-info'],
  ['suggested', 'bg-info/10 text-info'],
  ['none', 'bg-muted text-muted-foreground'],
]);

export function actionHistoryOutcomeChip(outcome: string): string {
  return ACTION_HISTORY_OUTCOME_CHIP.get(outcome) ?? DEFAULT_STATUS_CHIP;
}

// ── Work items (_plans/initiatives-and-epics/detailed-design-stage1.md) ─────
//
// Shape carries the meaning, never colour alone: each kind has its icon
// (`KindIcon`), each status its mark (`StatusIcon`), each severity its bars
// (`SeverityMark`). These maps hold the words and the few tokens beside them.

export const WORK_ITEM_KIND = {
  initiative: {
    label: 'Initiative',
    plural: 'Initiatives',
    prefix: 'I',
    blurb: 'A goal that groups Epics',
  },
  epic: {
    label: 'Epic',
    plural: 'Epics',
    prefix: 'E',
    blurb: 'A larger piece of work; it can span projects',
  },
  request: {
    label: 'Request',
    plural: 'Requests',
    prefix: 'RQ',
    blurb: 'A feature, a change or a chore',
  },
  bug: { label: 'Bug', plural: 'Bugs', prefix: 'B', blurb: 'Something is broken' },
  tech_debt: {
    label: 'Tech debt',
    plural: 'Tech debt',
    prefix: 'TD',
    blurb: 'It works, but it costs to carry',
  },
} as const;

// A System's proposed work item (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.8):
// waiting on a person, accepted, or declined.
const PROPOSAL_STATUS_CHIP = new Map<string, string>([
  ['pending', 'bg-warning/15 text-warning'],
  ['accepted', 'bg-success/15 text-success'],
  ['declined', 'bg-muted text-muted-foreground'],
]);

export function proposalStatusChip(status: string): string {
  return PROPOSAL_STATUS_CHIP.get(status) ?? DEFAULT_STATUS_CHIP;
}

// A known fact (verified-review-cycle 10): proposed from a refuted claim and waiting on a person,
// accepted, declined, flagged for retirement by the verifier (its source no longer says it), or
// retired.
const KNOWN_FACT_STATUS_CHIP = new Map<string, string>([
  ['proposed', 'bg-warning/15 text-warning'],
  ['accepted', 'bg-success/15 text-success'],
  ['declined', 'bg-muted text-muted-foreground'],
  ['retirement_flagged', 'bg-destructive/10 text-destructive'],
  ['retired', 'bg-muted text-muted-foreground'],
]);

export function knownFactStatusChip(status: string): string {
  return KNOWN_FACT_STATUS_CHIP.get(status) ?? DEFAULT_STATUS_CHIP;
}

// The order New offers them in, Request first.
export const WORK_ITEM_KIND_ORDER = ['request', 'bug', 'tech_debt', 'epic', 'initiative'] as const;

export const WORK_ITEM_STATUS = {
  todo: { label: 'To Do', mark: 'text-muted-foreground', strip: 'bg-muted-foreground/35' },
  in_progress: { label: 'In Progress', mark: 'text-info', strip: 'bg-info' },
  done: { label: 'Done', mark: 'text-success', strip: 'bg-success' },
  canceled: { label: 'Canceled', mark: 'text-muted-foreground', strip: 'bg-muted-foreground/60' },
} as const;

export const WORK_ITEM_STATUS_ORDER = ['todo', 'in_progress', 'done', 'canceled'] as const;

export const CANCEL_REASON = {
  wont_do: { label: "Won't do", description: 'It will not be done' },
  duplicate: { label: 'Duplicate', description: 'Another work item covers it' },
  cannot_reproduce: { label: "Can't reproduce", description: 'Nobody could make it happen' },
} as const;

// Critical to Low, in the words Azure DevOps and Mozilla use; the form shows
// each meaning under its choice. `bars` of four are filled, in `mark`.
export const SEVERITY = {
  critical: {
    label: 'Critical',
    description:
      'Crashes, data loss or corruption, or a core function unusable, with no workaround',
    bars: 4,
    mark: 'text-destructive',
  },
  high: {
    label: 'High',
    description: 'A major function is wrong or broken; the workaround is poor',
    bars: 3,
    mark: 'text-warning',
  },
  medium: {
    label: 'Medium',
    description: 'Wrong, incomplete or inconsistent results',
    bars: 2,
    mark: 'text-muted-foreground',
  },
  low: {
    label: 'Low',
    description: 'Cosmetic or minor; an easy workaround exists',
    bars: 1,
    mark: 'text-muted-foreground',
  },
} as const;

export const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low'] as const;

// A change request's state as a mark (`CrStateIcon`, stage 2 chunk 4d): its
// words, the shape it is drawn as and the token the shape takes. The shape
// says the state — a dashed ring waits, a half-filled ring runs, a disc with a
// check completed, a disc with a cross ended without it, a disc with a bar
// waits on someone — and the colour only repeats it.
export type CrStateShape = 'waiting' | 'running' | 'completed' | 'ended' | 'stopped';

export const CR_STATE = {
  draft: { label: 'Draft', shape: 'waiting', mark: 'text-muted-foreground' },
  requirements: { label: 'Requirements', shape: 'running', mark: 'text-info' },
  design: { label: 'Design', shape: 'running', mark: 'text-info' },
  design_review: { label: 'Design review', shape: 'running', mark: 'text-info' },
  planning: { label: 'Planning', shape: 'running', mark: 'text-info' },
  plan_review: { label: 'Plan review', shape: 'running', mark: 'text-info' },
  implementation: { label: 'Implementation', shape: 'running', mark: 'text-info' },
  final_review: { label: 'Final checks', shape: 'running', mark: 'text-info' },
  completed: { label: 'Completed', shape: 'completed', mark: 'text-success' },
  blocked: { label: 'Blocked', shape: 'stopped', mark: 'text-warning' },
  stepped_in: { label: 'Stepped in', shape: 'stopped', mark: 'text-info' },
  paused: { label: 'Paused', shape: 'stopped', mark: 'text-warning' },
  failed: { label: 'Failed', shape: 'ended', mark: 'text-destructive' },
  cancelled: { label: 'Cancelled', shape: 'ended', mark: 'text-muted-foreground' },
} as const satisfies Record<CrStatus, { label: string; shape: CrStateShape; mark: string }>;

// ── Work in flight (_plans/initiatives-and-epics/detailed-design-stage3.md, decision 3) ──
//
// Your turn and stuck never share a word, a mark or a colour: an amber disc is
// yours, a red square is stuck, an ink dot moves, a ring is queued, a grey
// ring is held or paused, a green check is done. The shape says the state;
// the colour only repeats it. `mark` is the line's size, `small` the column's,
// the header's stacks' and the chips'; `words` colours a row's "where" line;
// `bar` is the current segment of the flight card's time bar.

// Amber mixed toward the ink: the accent alone is too light for small text.
const YOURS_INK = 'text-[color-mix(in_oklab,var(--color-accent)_62%,var(--color-foreground))]';
const STRIPES =
  'bg-[repeating-linear-gradient(-45deg,var(--color-foreground)_0_3px,color-mix(in_oklab,var(--color-foreground)_55%,var(--color-card))_3px_6px)]';

export const IN_FLIGHT_STATE = {
  yours: {
    label: 'Your turn',
    mark: 'size-[13px] rounded-full bg-accent shadow-[0_0_0_2.5px_var(--color-card),0_0_0_3.5px_color-mix(in_oklab,var(--color-accent)_45%,transparent)]',
    small: 'size-2.5 rounded-full bg-accent',
    words: `font-medium ${YOURS_INK}`,
    bar: 'bg-accent',
  },
  stuck: {
    label: 'Stuck',
    mark: 'size-2.5 rounded-[2px] bg-destructive shadow-[0_0_0_2.5px_var(--color-card)]',
    small: 'size-[9px] rounded-[2px] bg-destructive',
    words: 'font-medium text-destructive',
    bar: 'bg-destructive',
  },
  moving: {
    label: 'Moving',
    mark: 'size-[9px] rounded-full bg-foreground',
    small: 'size-2 rounded-full bg-foreground',
    words: '',
    bar: STRIPES,
  },
  queued: {
    label: 'Queued',
    mark: 'size-2.5 rounded-full border-[1.75px] border-muted-foreground/75 bg-card',
    small: 'size-[9px] rounded-full border-[1.5px] border-muted-foreground/75 bg-card',
    words: '',
    bar: STRIPES,
  },
  held: {
    label: 'Held',
    mark: 'size-[9px] rounded-full border-2 border-muted-foreground/60 bg-card',
    small: 'size-2 rounded-full border-[1.5px] border-muted-foreground/60 bg-card',
    words: 'text-muted-foreground',
    bar: 'bg-muted-foreground/60',
  },
  paused: {
    label: 'Paused',
    mark: 'size-[9px] rounded-full border-2 border-muted-foreground/60 bg-card',
    small: 'size-2 rounded-full border-[1.5px] border-muted-foreground/60 bg-card',
    words: 'text-muted-foreground',
    bar: 'bg-muted-foreground/60',
  },
  done: {
    label: 'Done',
    mark: 'grid size-3 place-items-center rounded-full bg-success text-card',
    small: 'grid size-2.5 place-items-center rounded-full bg-success text-card',
    words: '',
    bar: 'bg-success',
  },
} as const satisfies Record<
  InFlightState,
  { label: string; mark: string; small: string; words: string; bar: string }
>;

// A Delivery row's status dot (_plans/delivery-list-and-cr-monitor.md, 1.1): one dot for list rows,
// monitor chips and the peek. Its colour follows the row's delivery group (`deliveryGroupOf`, the
// owner the badge uses) — needs you amber, running blue, up next a hollow ring, done green — and a
// terminal outcome overrides it: failed or cancelled work is grey, whatever group it sits in.
export type DotOutcome = 'merged' | 'completed_unmerged' | 'failed' | 'cancelled';
const DOT_BASE = 'inline-block size-2 shrink-0 rounded-full';
const GROUP_DOT = {
  needs_you: `${DOT_BASE} bg-warning`,
  running: `${DOT_BASE} bg-info`,
  up_next: `${DOT_BASE} border-[1.5px] border-muted-foreground bg-transparent`,
  done: `${DOT_BASE} bg-success`,
} as const;
const ENDED_DOT = `${DOT_BASE} bg-muted-foreground`;

export function dotClassOf(item: {
  readonly state: InFlightState | null;
  readonly outcome?: DotOutcome | undefined;
}): string {
  if (item.outcome === 'failed' || item.outcome === 'cancelled') return ENDED_DOT;
  return GROUP_DOT[deliveryGroupOf(item)];
}

// How late a wait on a person is, against `view.thresholds`: amber (warning)
// once late, red once overdue.
export const WAIT_AGE = {
  ok: 'text-muted-foreground',
  late: 'font-medium text-warning',
  overdue: 'font-medium text-destructive',
} as const;

export type WaitLateness = keyof typeof WAIT_AGE;

// A run retrospective's state (_plans/cr-retro/run-retrospective-service.md, Phase 7).
const RETROSPECTIVE_STATE_CHIP = new Map<string, string>([
  ['queued', 'bg-muted text-muted-foreground'],
  ['running', 'bg-info/15 text-info'],
  ['finished', 'bg-success/15 text-success'],
  ['failed', 'bg-destructive/15 text-destructive'],
]);

export function retrospectiveStateChip(state: string): string {
  return RETROSPECTIVE_STATE_CHIP.get(state) ?? DEFAULT_STATUS_CHIP;
}

// An agent's approval request (_plans/change-request-agent-interface.md, 2.5): waiting on a person,
// running, done, refused, or never run.
const APPROVAL_STATUS_CHIP = new Map<string, string>([
  ['pending', 'bg-warning/15 text-warning'],
  ['claimed', 'bg-info/15 text-info'],
  ['approved', 'bg-success/15 text-success'],
  ['failed', 'bg-destructive/15 text-destructive'],
  ['rejected', 'bg-muted text-muted-foreground'],
  ['withdrawn', 'bg-muted text-muted-foreground'],
  ['expired', 'bg-muted text-muted-foreground'],
]);

export function approvalStatusChip(status: string): string {
  return APPROVAL_STATUS_CHIP.get(status) ?? DEFAULT_STATUS_CHIP;
}

// The status in words: `claimed` is a person's approve whose call is still running.
const APPROVAL_STATUS_LABEL = new Map<string, string>([
  ['pending', 'waiting for you'],
  ['claimed', 'running'],
]);

export function approvalStatusLabel(status: string): string {
  return APPROVAL_STATUS_LABEL.get(status) ?? status;
}

// One gate cycle's spine (in-session-doer-validation 11.3, `GateCycleView`):
// the dot each stage wears for how it came out, the chip a reviewer's verdict
// wears there, and the gate's decision. A verdict's colour is the gate
// summary's own (`deriveGateSummary`'s text tone), so the chip and the card's
// "Reviews this cycle" row never disagree.
const GATE_STAGE_DOT = new Map<string, string>([
  ['passed', 'text-success'],
  ['blocking', 'text-warning'],
  ['failed', 'text-destructive'],
  ['open', 'text-info'],
  ['running', 'text-info'],
  ['none', 'text-muted-foreground'],
]);

export function gateStageDot(outcome: string): string {
  return GATE_STAGE_DOT.get(outcome) ?? 'text-muted-foreground';
}

const GATE_VERDICT_CHIP = new Map<string, string>([
  ['text-success', 'bg-success/15 text-success'],
  ['text-info', 'bg-info/15 text-info'],
  ['text-warning', 'bg-warning/15 text-warning'],
  ['text-destructive', 'bg-destructive/15 text-destructive'],
  ['text-muted-foreground', 'bg-muted text-muted-foreground'],
]);

export function gateVerdictChip(tone: string): string {
  return GATE_VERDICT_CHIP.get(tone) ?? DEFAULT_STATUS_CHIP;
}

const GATE_DECISION_CHIP = new Map<string, string>([
  ['approved', 'bg-success/15 text-success'],
  ['revise', 'bg-warning/15 text-warning'],
  ['corrected', 'bg-muted text-muted-foreground'],
  ['exhausted', 'bg-destructive/15 text-destructive'],
  ['overridden', 'bg-info/15 text-info'],
  ['in_progress', 'bg-info/10 text-info'],
]);

export function gateDecisionChip(decision: string): string {
  return GATE_DECISION_CHIP.get(decision) ?? DEFAULT_STATUS_CHIP;
}

// A highlight for the agent's own words — a block of prose a model wrote (a note, a comment, a
// reason, a chat message), never Rogo's facts, a person's words or a short phrase inside a row:
// the `agent` surface (globals.css) with a thin amber rail, like a pull quote.
export const AGENT_VOICE = 'rounded-r-md border-l-2 border-accent bg-agent py-2 pr-3 pl-3';
