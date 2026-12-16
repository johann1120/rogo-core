// The phase plan, rendered by code (pipeline-efficiency #3).
//
// `phase-plan.md` used to be a model re-writing one phase of `plan.yaml`, with
// no contract and no gate: its final message was written to the file verbatim.
// On CR-3 that cost 5.4 + 3.6 minutes and 1.7M tokens on the critical path,
// and phase 2's run delivered one line over phase 1's 323 and was recorded as
// a success. The release planner already writes every step with its files,
// `does` and `doneMeans`, and plan review has approved exactly that. So the
// phase plan is now that phase's slice of the file: the same plan in, the
// same document out, nothing added that the plan does not say.
//
// Pure — plan phase in, markdown out. The `phase_planner` system handler
// (`infrastructure/agents/system/phase-plan.ts`) reads the file and delivers
// the result.
//
// The shape is what the readers use: `## ` sections (the web card folds on
// them and opens `## Steps` by default), one `### ` per step, and the ids
// exactly as plan.yaml has them — the developer reports against those ids
// with `report_step`, and an id it cannot find is a step it cannot report.
// Run state (a step's status, its note, when it started) is deliberately left
// out: it lives in plan.yaml, and a plan that changed with every report would
// not be a plan.

import type { PlanFile, PlanFilePhase, PlanFileStep } from '@rogo/api-schemas';

// The plan phase a phase ROW works, by POSITION: `PhaseSynthesizer` creates
// one row per plan phase, in order, so row `phaseNumber` (1-based) is
// `plan.phases[phaseNumber - 1]`. Never by id — a deviation that drops a
// triage phase leaves the ids non-contiguous while the rows stay 1..n. The
// same join the context gatherer (`source_files_in_phase`) and the
// developer's `report_step` (`planPhaseId`) make.
export function planPhaseAt(
  plan: Pick<PlanFile, 'phases'>,
  phaseNumber: number,
): PlanFilePhase | null {
  if (!Number.isInteger(phaseNumber) || phaseNumber < 1) return null;
  return plan.phases[phaseNumber - 1] ?? null;
}

export interface PhasePlanInput {
  // `CR-<n>`, as plan.yaml names it.
  cr: string;
  phase: PlanFilePhase;
  phaseNumber: number;
  totalPhases: number;
  // What the phase delivers. plan.yaml does not carry it: it is the phase
  // row's description — the release plan's `delivers` list, joined with "; "
  // where the release-plan contract hoists it for the synthesizer. Split back
  // into its entries here; an entry that itself held "; " shows as two
  // bullets, with no text lost. Empty renders no section.
  delivers: string;
  // Repo-root-relative path of plan.yaml — named as the source.
  planPath: string;
  // The steps the phase no longer owes (`owedSteps`, agent-cr-wait-note-and-step-handoff 3.3),
  // each shown as skipped with its reason and who. Absent or empty: none.
  skipped?: readonly { stepId: string; reason: string; by: string; byName?: string }[];
}

export function renderPhasePlan(input: PhasePlanInput): string {
  const { phase } = input;
  const blocks = [
    `# Phase ${String(input.phaseNumber)} of ${String(input.totalPhases)} — ${flat(phase.title)}`,
    `${input.cr}, plan phase \`${phase.id}\`. Rendered by Rogo from \`${input.planPath}\`, ` +
      'which is the plan: this file is its slice for this phase and says nothing the plan ' +
      "does not. Each step's final status goes in the submit (`steps`); `report_step` is live progress; both are kept in plan.yaml.",
    ...section('Delivers', deliversOf(input.delivers)),
    ...section('Satisfies', phase.satisfies.length === 0 ? [] : [phase.satisfies.join(', ')]),
    '## Files in scope',
    phase.files.length === 0
      ? 'None — no file is planned for this phase.'
      : bullets(phase.files.map((file) => code(file))),
    '## Steps',
    'Work them in this order. A step starts once the steps it comes after are done.',
    ...phase.steps.map((step, index) =>
      renderStep(
        step,
        phase.steps[index - 1],
        input.skipped?.find((skip) => skip.stepId === step.id),
      ),
    ),
    ...section('Beyond code', phase.beyondCode.length === 0 ? [] : [bullets(phase.beyondCode)]),
  ];
  return `${blocks.join('\n\n')}\n`;
}

function renderStep(
  step: PlanFileStep,
  previous: PlanFileStep | undefined,
  skipped: { reason: string; by: string; byName?: string } | undefined,
): string {
  const files =
    step.files.length === 0
      ? 'none — this step changes no file'
      : step.files.map((file) => code(file)).join(', ');
  return [
    `### ${step.id} — ${flat(step.title)}`,
    // A skipped step is no longer owed: not done, not reported (`owedSteps`).
    ...(skipped === undefined
      ? []
      : [
          `**Skipped: ${flat(skipped.reason)} — ${skipped.byName ?? skipped.by}.** This phase no longer owes it: do not do it, and leave it out of the submit's \`steps\`.`,
        ]),
    bullets([`Comes after: ${comesAfter(step, previous)}`, `Files: ${files}`]),
    `Does:\n${bullets(step.does)}`,
    `Done means:\n${bullets(step.doneMeans)}`,
    // Specs only local verification runs (developer-loop-speed-and-judge-convergence 5.3).
    ...(step.verifiedBy !== undefined && step.verifiedBy.specs.length > 0
      ? [
          `Verified by (local verification runs these; the developer writes them, never runs them):\n${bullets(step.verifiedBy.specs.map((spec) => code(spec)))}`,
        ]
      : []),
    // The requirements its specs show, where no detailed design ran (design-levels-adoption 9.3).
    ...(step.verifies !== undefined && step.verifies.length > 0
      ? [`Its specs show: ${step.verifies.map((id) => code(id)).join(', ')}`]
      : []),
  ].join('\n\n');
}

// The order `report_step` holds the developer to: the steps `after` names,
// else the step before it (the documented default for an empty `after`),
// else nothing for the phase's first step.
function comesAfter(step: PlanFileStep, previous: PlanFileStep | undefined): string {
  if (step.after.length > 0) return step.after.join(', ');
  if (previous === undefined) return 'nothing — it opens the phase';
  return `${previous.id} (the step before it)`;
}

function deliversOf(description: string): string[] {
  const entries = description
    .split('; ')
    .map((entry) => flat(entry))
    .filter((entry) => entry !== '');
  return entries.length === 0 ? [] : [bullets(entries)];
}

function section(heading: string, body: string[]): string[] {
  return body.length === 0 ? [] : [`## ${heading}`, ...body];
}

function bullets(items: readonly string[]): string {
  return items.map((item) => `- ${flat(item)}`).join('\n');
}

function code(path: string): string {
  return `\`${path}\``;
}

// One line per entry: a list item that broke across lines would end the
// bullet. The plan's strings are single sentences; only whitespace goes.
function flat(text: string): string {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join(' ');
}
