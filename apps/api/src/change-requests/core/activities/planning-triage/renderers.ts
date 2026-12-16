// Pure renderer: the validated planning-triage payload → `planning/triage.md`.
//
// Code renders the document, the model never writes files (req §2). The
// `planning/` subdirectory keeps it out of the shared `analyst.md` slot the
// prose-era activity clobbered, exactly as `assessment/` and `design/` did.
//
// Every phase is its own `## ` section keyed by its phase id, so a reviewer's
// comment anchors to a phase and stays anchored across revisions.

import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import { crSubdirRel } from '../../deliverables/index.js';
import { facts, factsInline } from '../render.js';

import type { PlanningPhase, SubmitPlanningTriageInput } from './schema.js';

const ARTIFACT_TYPE = 'planning_triage_doc';

export interface RenderPlanningTriageInput {
  crNumber: number;
  crSlug: string;
  crTitle: string;
  payload: SubmitPlanningTriageInput;
  // The requirement ids no phase claims — `toOutput` computes exactly this
  // set from the gate context (§3.4). `null` means the caller had no
  // requirement universe to compare against (the contract's
  // `render(payload, RenderContext)` seam carries no gate context), and the
  // coverage section then names who checks it rather than claiming a clean
  // sweep it cannot see.
  uncoveredRequirementIds: string[];
}

export function renderPlanningTriageDocs(input: RenderPlanningTriageInput): AgentArtifact[] {
  const dir = crSubdirRel(input.crNumber, input.crSlug, 'planning');
  const { payload } = input;
  const body = [
    `# Planning triage — CR-${String(input.crNumber)} ${input.crTitle}`,
    section('Request', facts(payload.request.restated)),
    ...(payload.designWasSkipped ? [SKIPPED_BANNER] : []),
    ...payload.phases.map((phase, index) =>
      renderPhase(phase, index === 0 ? payload.thinnestSlice.why : undefined),
    ),
    renderCoverage(input.uncoveredRequirementIds),
    renderCarriedQuestions(payload),
  ].join('\n\n');

  return [
    {
      relativePath: `${dir}/triage.md`,
      content: `${body.trimEnd()}\n`,
      artifactType: ARTIFACT_TYPE,
    },
  ];
}

const SKIPPED_BANNER =
  '> **No design ran for this CR** (told by the router). ' +
  'Phases are sliced from the requirements alone.';

function section(heading: string, body: string): string {
  return `## ${heading}\n\n${body}`;
}

// The first phase carries the thinnest-slice justification; the rest carry
// only what they declared. An attribute with nothing in it renders nothing —
// a phase's shape should read as what it IS, not as a form with blanks.
function renderPhase(phase: PlanningPhase, thinnestSliceWhy: string[] | undefined): string {
  const parts: string[] = [];
  if (thinnestSliceWhy !== undefined) {
    parts.push(
      thinnestSliceWhy.length === 1
        ? `**Thinnest end-to-end slice** — ${factsInline(thinnestSliceWhy)}`
        : `**Thinnest end-to-end slice**\n\n${facts(thinnestSliceWhy)}`,
      '',
    );
  }
  parts.push(`satisfies: ${phase.satisfies.join(', ')}`);
  if (phase.after.length > 0) {
    const after = phase.after.map((a) => `${a.phaseId} (${a.why})`).join(', ');
    parts.push(`after: ${after}`);
  }
  if (phase.riskiestPart !== undefined) parts.push(`riskiest part: ${phase.riskiestPart}`);
  if (phase.beyondCode.length > 0) {
    parts.push('beyond code:', ...phase.beyondCode.map((item) => `- ${item}`));
  }
  if (phase.revisitsRisks.length > 0) {
    parts.push(`revisits risks: ${phase.revisitsRisks.join(', ')}`);
  }
  if (phase.addressesConditions.length > 0) {
    parts.push(`addresses conditions: ${phase.addressesConditions.join(', ')}`);
  }
  return section(`${phase.id} — ${phase.goal}`, parts.join('\n'));
}

// Rendered even when everything is covered — absence of a gap is the signal
// plan review reads (req §13).
function renderCoverage(uncovered: string[]): string {
  if (uncovered.length === 0) return section('Coverage', 'All requirements land in a phase.');
  return section(
    'Coverage',
    `Not yet covered by any phase: ${uncovered.join(', ')} — plan review will demand coverage.`,
  );
}

function renderCarriedQuestions(payload: SubmitPlanningTriageInput): string {
  if (payload.carriedQuestions.length === 0) {
    return section('Carried questions', 'None survived the design boundary.');
  }
  return section(
    'Carried questions',
    payload.carriedQuestions
      .flatMap((q) => [
        `- ${q.question}`,
        `  - owner: ${q.owner}${q.blocking ? ' · **blocking**' : ''}`,
      ])
      .join('\n'),
  );
}
