// Pure renderer: the validated release-plan payload → `plan.yaml`.
//
// Code renders the file, the model never writes it. The path matters:
// `plan.yaml` at the CR docs root is what the context gatherer's `plan_doc`
// directive reads, and what plan review, the phase planner, the developer and
// every code review are handed. Changing it silently would leave four
// downstream steps reading an empty file.
//
// Written as a whole file from an object, via `stringify` — never a text
// edit — so the serializer's determinism keeps diffs clean and a hand edit is
// never expected (`plan-phases-and-steps.md` invariant 2). Every phase and
// every step starts `pending`: nothing has run yet at submission time, so
// only `transition-phase-state` and the developer's `report_step` tool ever
// move a status past that.
//
// A plan that states claims (verified-review-cycle 11.2) also renders
// `planning/current-behaviour.md`: its "Current behaviour" section, one row
// per claim — what the repository has today that the plan relies on, under
// the heading a `claim:<id>` citation resolves into (`CLAIMS_SECTION`). The
// plan file stays exactly as it was: `planFileSchema` is what every later step
// reads, and a claim is review evidence, not work a developer follows. A plan
// that states none renders no such file.

import type { PlanFile, PlanFilePhase, PlanFileStep } from '@rogo/api-schemas';
import { PLAN_FILE_SUMMARY_MAX, PLAN_FILE_VERSION, planFileSchema } from '@rogo/api-schemas';
import { stringify } from 'yaml';
import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import { CLAIMS_SECTION } from '../../../../shared/core/domain/citation/index.js';
import { crPlanFileRel, crSubdirRel } from '../../deliverables/layout.js';
import { cutJoined } from '../../structured-contract/prose-cut.js';
import { renderClaimsTable } from '../render.js';

import type { ReleasePlanPhase, SubmitReleasePlanInput } from './schema.js';

const ARTIFACT_TYPE = 'release_plan_doc';

// The claims' document, in the CR's `planning/` folder.
export const CURRENT_BEHAVIOUR_DOC = 'current-behaviour.md';

export interface RenderReleasePlanInput {
  crNumber: number;
  crSlug: string;
  crTitle: string;
  payload: SubmitReleasePlanInput;
}

export function renderReleasePlanDocs(input: RenderReleasePlanInput): AgentArtifact[] {
  const planFile = submissionToPlanFile(input);
  // Validated at the point of writing: a renderer producing a file its own
  // reader (`planFileSchema`, the only way anything reads this file back) would
  // reject is a bug caught here, never downstream.
  planFileSchema.parse(planFile);
  return [
    {
      relativePath: crPlanFileRel(input.crNumber, input.crSlug),
      content: stringify(planFile),
      artifactType: ARTIFACT_TYPE,
    },
    ...currentBehaviourDocs(input),
  ];
}

// "Current behaviour" (file header): the claims, one row each; none for a plan without claims.
function currentBehaviourDocs(input: RenderReleasePlanInput): AgentArtifact[] {
  const claims = input.payload.claims ?? [];
  if (claims.length === 0) return [];
  const body = [
    `# Release plan — current behaviour — CR-${String(input.crNumber)} ${input.crTitle}`,
    `## ${CLAIMS_SECTION}\n\n${renderClaimsTable(claims)}`,
  ].join('\n\n');
  return [
    {
      relativePath: `${crSubdirRel(input.crNumber, input.crSlug, 'planning')}/${CURRENT_BEHAVIOUR_DOC}`,
      content: `${body.trimEnd()}\n`,
      artifactType: ARTIFACT_TYPE,
    },
  ];
}

// Exported for `synthesize-phases`'s reset path: a redo re-derives the whole
// file from the (possibly re-submitted) payload, every phase and step back to
// `pending` — the same conversion the first render used, so a reset plan and
// a first-submission plan are never built two different ways.
export function submissionToPlanFile(input: RenderReleasePlanInput): PlanFile {
  return {
    version: PLAN_FILE_VERSION,
    cr: `CR-${String(input.crNumber)}`,
    // `plan.yaml` keeps its one-string summary: the file is committed into the
    // target repository and read back by every later step. Display prose, so a
    // list that outgrows the file's 500 is cut at the last entry or sentence
    // that fits, marked, never refused (pipeline-efficiency #1c); the payload
    // keeps every entry.
    summary: cutJoined(input.payload.summary, PLAN_FILE_SUMMARY_MAX),
    status: 'planned',
    phases: releasePlanPhasesOf(input.payload),
  };
}

/** The semantic plan view, without invented file headers, from the accepted planner payload. */
export function releasePlanPhasesOf(
  payload: Pick<SubmitReleasePlanInput, 'phases'>,
): PlanFilePhase[] {
  return payload.phases.map((phase) => toPlanFilePhase(phase));
}

// `standaloneReason` is not carried: like `delivers` and the ordering's `why`
// it justifies the slicing to plan review, which reads the payload, and has no
// role once the plan is a file being followed.
function toPlanFilePhase(phase: ReleasePlanPhase): PlanFilePhase {
  return {
    id: phase.id,
    title: phase.title,
    status: 'pending',
    satisfies: phase.satisfies,
    files: phase.files.map((f) => f.path),
    beyondCode: phase.beyondCode,
    steps: phase.steps.map((step) => toPlanFileStep(step)),
    // The functional areas this phase creates (15-functional-domain-gates): what the developer
    // gate, the coder's tool and the phase commit read. Left out when none.
    ...(phase.createsFunctionalAreas.length > 0 && {
      createsFunctionalAreas: phase.createsFunctionalAreas,
    }),
  };
}

function toPlanFileStep(step: ReleasePlanPhase['steps'][number]): PlanFileStep {
  return {
    id: step.id,
    title: step.title,
    does: step.does,
    files: step.files,
    doneMeans: step.doneMeans,
    after: step.after,
    // The specs only verification runs (developer-loop-speed-and-judge-convergence 5.3): what the
    // developer is told not to run and the verification run's manifest reads. Left out when none.
    ...(step.verifiedBy !== undefined &&
      step.verifiedBy.specs.length > 0 && { verifiedBy: { specs: step.verifiedBy.specs } }),
    // The requirements its specs show, where no detailed design ran (design-levels-adoption 9.3):
    // what the requirement-spec check reads. Left out when none.
    ...(step.verifies !== undefined && step.verifies.length > 0 && { verifies: step.verifies }),
    status: 'pending',
  };
}
