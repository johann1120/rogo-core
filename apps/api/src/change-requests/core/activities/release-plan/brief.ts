// The planner's `submit_ids` section (`promptBrief`, _plans/mvp-rework/08-planner.md): what its
// gate holds the plan to, listed by the same readers the gate context uses — the detailed design's
// files (every one lands in a phase), the work beyond code a phase may carry, and the planning
// conditions to place, by their qualified ids. PURE.
//
// Told, as the gate is: the step's `parameters.detailedDesign` — `true`, or `'skipped'` where the
// table skipped the detailed design at the triage's depth (design-levels-adoption 9.2: the
// high-level design's components then land in phases, and each step names the requirements its
// specs show, 9.3). A revise turn is handed no row parameters and the brief is not handed the
// revise base, so a run whose parameters say nothing about a detailed design reads the records
// instead: a detailed design on record and no planning triage is a table that dropped the triage;
// neither on record, a high-level design is, a current table that skipped the detail. The gate
// never reads it this way; it is told through the revise base (`ReviseBase.baseParameters`).

import type { RequiredVerificationFact } from '../../domain/required-verification-facts.js';
import { OUTSIDE_DEVELOPER_SCRIPTS } from '../../domain/required-verification-facts.js';
import type { PriorOutputs, PromptBriefRun } from '../../structured-contract/index.js';
import { renderBeyondCodeList, triageBeyondCode } from './beyond-code.js';
import type { DesignComponent, DesignFile, PlannerMode } from './design-files.js';
import {
  decisionSpecList,
  designBeyondCode,
  designComponentList,
  designFileList,
  plannerModeOf,
  solutionDesignBeyondCode,
} from './design-files.js';
import { planningConditionsOf } from './planning-conditions.js';

const FILES_HEADING = "## The detailed design's files — every one lands in a phase";
const COMPONENTS_HEADING = "## The high-level design's components — every one lands in a phase";
const DECISION_HEADING = "## The test decision's spec files — every one lands in a phase";
const CONDITIONS_HEADING = '## Planning conditions — every one lands in a phase';
const VERIFICATION_HEADING = '## Verification that runs outside the developer';

export function renderReleasePlanBrief(priorOutputs: PriorOutputs, run: PromptBriefRun): string {
  const mode = briefMode(priorOutputs, run.stepParameters);
  const conditions = planningConditionsOf(priorOutputs);
  return [
    ...designSections(mode, priorOutputs),
    ...decisionSection(priorOutputs, run),
    ...(conditions.length > 0
      ? [
          [
            CONDITIONS_HEADING,
            '',
            'Put each id, exactly as written here, in the `addressesConditions` of the phase that discharges it. An id not on this list is refused.',
            '',
            ...conditions.map((condition) => `- \`${condition.id}\` — ${condition.condition}`),
          ].join('\n'),
        ]
      : []),
    ...(run.requiredVerification !== undefined && run.requiredVerification.length > 0
      ? [renderOutsideDeveloper(run.requiredVerification)]
      : []),
  ].join('\n\n');
}

// The repository's required verification scripts, as its settings name them
// (developer-loop-speed-and-judge-convergence 5.2): `local_verification` runs each on a managed
// lease after the developer delivers, and the full gate runs outside a change request. The
// developer's sandbox has no Docker and no root, so a step whose `doneMeans` names one is refused
// (`outside_developer_done_means`).
function renderOutsideDeveloper(facts: readonly RequiredVerificationFact[]): string {
  return [
    VERIFICATION_HEADING,
    '',
    "This repository's settings require these verification scripts. Local verification runs each one after the developer delivers a phase, on a managed environment with Docker; the developer's sandbox cannot run them:",
    '',
    ...facts.map((fact) => {
      const aliases = fact.aliases.length > 0 ? ` (also ${codeList(fact.aliases)})` : '';
      return `- \`${fact.name}\` — \`${fact.command}\`${aliases}`;
    }),
    '',
    `They and ${codeList(OUTSIDE_DEVELOPER_SCRIPTS)} run outside the developer. A step's \`doneMeans\` names only what the step makes true in the code — what exists, what a test it writes asserts — never a check Rogo runs itself (the repository's checks at the submit, these scripts after it), a git operation or Rogo's own records; one that does is refused. A step that writes spec files only verification can run lists them in \`verifiedBy.specs\`, and local verification runs them.`,
  ].join('\n');
}

function decisionSection(priorOutputs: PriorOutputs, run: PromptBriefRun): string[] {
  const specs = decisionSpecList(priorOutputs);
  if (specs === null) return [];
  if (specs.length === 0) {
    return [
      [
        DECISION_HEADING,
        '',
        'The test decision adds and strengthens no test: no spec file is owed. A phase that changes code and no test says why in `noTestReason`; the tests the decision reuses are not files to place.',
      ].join('\n'),
    ];
  }
  const afterDelivery = (run.requiredVerification ?? []).length > 0;
  return [
    [
      DECISION_HEADING,
      '',
      'The tests this change needs are decided: plan these and no others. Place every path below in the `files` of the phase whose code it shows, with its status as given and a step that writes its tests — a path the detailed design does not list needs no `notInDesignReason`. The tests the decision reuses are not files to place.',
      ...(afterDelivery
        ? [
            '',
            'This repository runs specs after the developer delivers: also list each path in the `verifiedBy.specs` of the step that writes it.',
          ]
        : []),
      '',
      ...specs.map((spec) => {
        const cases = spec.cases
          .map((entry) => `"${entry.title}" (${entry.action}, ${entry.requirementIds.join(', ')})`)
          .join('; ');
        return `- \`${spec.path}\` (${spec.status}) — ${cases}`;
      }),
    ].join('\n'),
  ];
}

function codeList(names: readonly string[]): string {
  return names.map((name) => `\`${name}\``).join(', ');
}

function briefMode(
  priorOutputs: PriorOutputs,
  stepParameters: Readonly<Record<string, unknown>>,
): PlannerMode {
  const told = plannerModeOf(stepParameters);
  if (told !== null) return told;
  if ('planning_triage' in priorOutputs) return 'planning_triage';
  if ('detailed_design' in priorOutputs) return 'detailed_design';
  return 'solution_architect' in priorOutputs ? 'solution_design' : 'planning_triage';
}

// What the planner places and the work beyond code it may carry, from the design it builds on.
function designSections(mode: PlannerMode, priorOutputs: PriorOutputs): string[] {
  if (mode === 'detailed_design') {
    return [
      renderDesignFiles(designFileList(priorOutputs)),
      renderBeyondCodeList(designBeyondCode(priorOutputs), 'detailed_design'),
    ];
  }
  if (mode === 'solution_design') {
    return [
      renderDesignComponents(designComponentList(priorOutputs)),
      renderBeyondCodeList(solutionDesignBeyondCode(priorOutputs), 'solution_design'),
    ];
  }
  return [renderBeyondCodeList(triageBeyondCode(priorOutputs), 'planning_triage')];
}

// No detailed design ran (9.2, 9.3): the components to place, the files the planner picks itself,
// and the requirement → spec link each step carries.
function renderDesignComponents(components: readonly DesignComponent[]): string {
  return [
    COMPONENTS_HEADING,
    '',
    "No detailed design ran for this change: the plan builds on the high-level design directly. Put every component's key below in the `components` of the phase that builds it. The files are yours to name, each `existing` or `new` — there is no design file list, so no `notInDesignReason`.",
    '',
    'There is no design verification either, so the plan carries it: every step that writes the spec showing a requirement holds names that requirement in its `verifies` (`verifies: ["R1"]`), and every requirement the plan satisfies is named by one step. A spec only local verification can run is also listed in that step\'s `verifiedBy.specs`.',
    ...(components.length === 0
      ? ['', 'The high-level design names no component by key: `components` stays empty.']
      : [
          '',
          ...components.map((component) => {
            const kind = component.kind === null ? '' : `, ${component.kind}`;
            const areas = component.areas.length > 0 ? ` — ${component.areas.join(', ')}` : '';
            const does = component.does === '' ? '' : `: ${component.does}`;
            return `- \`${component.key}\` ${component.name} (${component.change}${kind})${areas}${does}`;
          }),
        ]),
  ].join('\n');
}

function renderDesignFiles(files: readonly DesignFile[]): string {
  if (files.length === 0) {
    return [
      FILES_HEADING,
      '',
      'The detailed design lists no file. A phase still names the files it changes; each one off the list says why in its `notInDesignReason`.',
    ].join('\n');
  }
  return [
    FILES_HEADING,
    '',
    'Place every path below in the `files` of the phase that changes it, with its status as given (a file the design removes is `existing` until the phase deletes it). A path not on this list needs a `notInDesignReason` on that file.',
    '',
    ...files.map((file) => {
      const status =
        file.designStatus === 'removed' ? 'existing (removed by the change)' : file.status;
      const areas = file.areas.length > 0 ? ` — ${file.areas.join(', ')}` : '';
      return `- \`${file.path}\` (${status})${areas}`;
    }),
  ].join('\n');
}
