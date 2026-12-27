// Canned payloads for the hermetic path (req §15): the depth scenarios an
// e2e run drives with no LLM at all.
//
// They are NOT stubs — the Null agent pushes them through the same schema,
// the same gate, the same renderers and the same routing derivation a real
// run uses, so an e2e at each depth exercises the rules end-to-end. A canned
// payload that would not survive its own gate is an LSP violation and the
// Null path throws on it.
//
// Every scenario classifies areas that declare no rigor floor, so the payload
// is honest about what it read (`judgedWithoutDeclaredClass`) whether or not
// the fixture repo has a map at all. The floor rule itself is exercised by
// the gate specs, which build their own index with a `rigor: full` functional
// area; the e2e fixture declares no `rigor: full` (it would move every
// hermetic run to L3 review).

import type { ContractScenario } from '../../structured-contract/index.js';

import type { SubmitDesignTriageInput } from './schema.js';

export function nullDesignTriagePayload(scenario: ContractScenario): SubmitDesignTriageInput {
  switch (scenario) {
    // `dispute` and `fix` are a reviewer's scenarios: a contract that does not declare one runs it
    // as `full` (`scenarioFor`).
    case 'dispute':
    case 'fix':
    case 'full': {
      return {
        request: { restated: ['Add a second arithmetic operation to the sample library.'] },
        verdict: {
          depth: 'full',
          confidence: 'high',
          reason: ['Touches the public API surface and the printed output format together.'],
        },
        rigor: { readings: [], judgedWithoutDeclaredClass: true },
        mustCover: [
          { id: 'C1', point: 'How the new operation is exposed', location: 'src/index.js' },
          { id: 'C2', point: 'How results are formatted for printing', location: 'src/index.js' },
        ],
        requiredAnalyses: [
          {
            kind: 'failure_modes',
            target: 'the arithmetic entry points',
            reason: 'Bad input handling is the historical failure mode here.',
          },
        ],
        risks: [
          {
            risk: 'Callers depend on the current output format.',
            location: 'src/index.js',
            kind: 'compatibility',
          },
        ],
        questions: {
          forDesign: [{ id: 'Q1', question: 'Which operation names stay reserved?' }],
          forRequester: [
            {
              id: 'RQ1',
              question: 'Should the new operation appear in the printed summary?',
              blocking: false,
              assumptionIfUnanswered: 'It appears, formatted like the existing one.',
            },
          ],
        },
        decisions: [],
      };
    }
    case 'minimal': {
      return {
        request: { restated: ['Reword the printed arithmetic summary.'] },
        verdict: {
          depth: 'minimal',
          confidence: 'high',
          reason: ['One well-understood call site; wording only, no behaviour change.'],
        },
        rigor: { readings: [], judgedWithoutDeclaredClass: true },
        mustCover: [{ id: 'C1', point: 'The exact wording of the summary line' }],
        requiredAnalyses: [],
        risks: [],
        questions: { forDesign: [], forRequester: [] },
        decisions: [],
      };
    }
  }
}
