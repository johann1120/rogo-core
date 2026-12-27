// Canned payloads for the hermetic path (req §15): the depth scenarios an
// e2e run drives with no LLM at all.
//
// They are NOT stubs — the Null agent pushes them through the same schema,
// the same gate and the same renderer a real run uses, so an e2e at each
// depth exercises the rules end-to-end. A canned payload that would not
// survive its own gate is an LSP violation and the Null path throws on it.
//
// Two ids here are shared with payloads other activities own, because the
// gate checks them against those activities' outputs: `R1` is the Null
// intake assessment's first requirement, and at depth 'full' `D1` /
// `NULL_DESIGN_RISK_ID` are the Null design payload's derived requirement and
// registered risk. The 'minimal' phases stay on assessment R-ids alone — the
// reduced Null design payload is not guaranteed to derive anything.

import type { ContractScenario } from '../../structured-contract/index.js';

import type { PlanningTriageGateContext } from './gate.js';
import type { SubmitPlanningTriageInput } from './schema.js';

// The risk id the Null design payload registers (activity-solution-design
// §1.8) — planning triage's 'full' scenario revisits exactly that risk.
export const NULL_DESIGN_RISK_ID = 'RISK-1';

// The canned plan covers EVERY requirement the run knows about — the R-ids
// the intake recorded plus the D-ids the design derived — because the canned
// plan review approves on the strength of "nothing is left uncovered". A
// literal id list could only agree with one world (it assumed the all-Null
// intake, which records no R-ids) and failed the moment a real intake fed
// the pipeline. `ctx` is what the planning gate will judge against; without
// one (a bare unit test) the literal hermetic ids stand in.
export function nullPlanningTriagePayload(
  scenario: ContractScenario,
  ctx?: Pick<PlanningTriageGateContext, 'requirementIds'>,
): SubmitPlanningTriageInput {
  const known = ctx?.requirementIds ?? [];
  const covers = (fallback: string[]): string[] => (known.length > 0 ? [...known] : fallback);
  switch (scenario) {
    // `dispute` and `fix` are a reviewer's scenarios: a contract that does not declare one runs it
    // as `full` (`scenarioFor`).
    case 'dispute':
    case 'fix':
    case 'full': {
      return {
        request: { restated: ['Add a second arithmetic operation to the sample library.'] },
        designWasSkipped: false,
        phases: [
          {
            id: 'P1',
            goal: 'Add the operation end to end, wired through the printed summary.',
            // Everything known, falling back to the design-derived `D1` the
            // canned design always produces at depth `full`. Gate P1 checks
            // membership, so nothing here may name an id the world lacks.
            satisfies: covers(['D1']),
            after: [],
            riskiestPart: 'Keeping the existing printed output byte-identical.',
            beyondCode: ['Update the library README with the new operation.'],
            revisitsRisks: [NULL_DESIGN_RISK_ID],
            addressesConditions: [],
          },
          {
            id: 'P2',
            goal: 'Harden the input handling the design derived.',
            satisfies: covers(['D1']),
            after: [{ phaseId: 'P1', why: 'The operation must exist before it can be hardened.' }],
            beyondCode: [],
            revisitsRisks: [],
            addressesConditions: [],
          },
        ],
        thinnestSlice: {
          phaseId: 'P1',
          why: [
            'It exercises the whole path, entry point to printed output.',
            'It front-loads the output-format risk.',
          ],
        },
        carriedQuestions: [
          {
            question: 'Should the new operation appear in the printed summary?',
            owner: 'requester',
            blocking: false,
          },
        ],
      };
    }
    case 'minimal': {
      return {
        request: { restated: ['Reword the printed arithmetic summary.'] },
        designWasSkipped: false,
        phases: [
          {
            id: 'P1',
            goal: 'Change the summary wording at its single call site.',
            satisfies: covers(['R1']),
            after: [],
            riskiestPart: 'Callers that match on the current wording.',
            beyondCode: [],
            revisitsRisks: [],
            addressesConditions: [],
          },
          {
            id: 'P2',
            goal: 'Pin the new wording with a test and update the README example.',
            satisfies: covers(['R1']),
            after: [{ phaseId: 'P1', why: 'There is nothing to pin until the wording changes.' }],
            beyondCode: ['Update the README example output.'],
            revisitsRisks: [],
            addressesConditions: [],
          },
        ],
        thinnestSlice: {
          phaseId: 'P1',
          why: ['One call site, visible in the printed output immediately.'],
        },
        carriedQuestions: [
          {
            question: 'Is the American spelling intended?',
            owner: 'requester',
            blocking: false,
          },
        ],
      };
    }
  }
}
