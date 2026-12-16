// Canned assessments for the hermetic path (req §15): the Null agent, the
// conformance suite. NOT stubs — they pass the same schema and the same gate
// a real submission does, so a canned intake that would not survive its own
// gate fails the conformance suite.

import type { ContractScenario } from '../../structured-contract/index.js';

import type { SubmitAssessmentInput } from './schema.js';

function requirement(id: string, title: string, statement: string, invariant: string) {
  return {
    id,
    title,
    type: 'functional' as const,
    statement: [statement],
    acceptanceCriteria: [{ id: `${id}-AC1`, criterion: invariant, shape: 'invariant' as const }],
  };
}

export function nullRequestIntakePayload(scenario: ContractScenario): SubmitAssessmentInput {
  const base: SubmitAssessmentInput = {
    request: { restated: ['A small, fully specified change to the repository.'], kind: 'change' },
    verdict: { outcome: 'proceed', reason: ['small, well-understood change'] },
    requirements: [
      requirement(
        'R1',
        'README Status section',
        'The README states the repository purpose in a Status section.',
        'README.md always contains a Status section',
      ),
    ],
    smells: [],
    decisions: [],
    scope: { in: ['README.md'], out: [] },
    // 'unmapped', not a real functional area: this payload is the same on
    // every repository the Null agent runs on, mapped or not, and 'unmapped'
    // is the one id every code map accepts — as the Null change-request
    // intake does (`cr-intake/null-proposals.ts`).
    areas: [
      {
        area: 'unmapped',
        role: 'primary',
        status: 'existing',
        reason: 'the Null intake reads no code map',
      },
    ],
    constraints: [],
    openQuestions: [],
  };
  if (scenario === 'minimal') return base;
  return {
    ...base,
    requirements: [
      ...base.requirements,
      requirement(
        'R2',
        'Last-verified line in Status',
        'The Status section records when the repository was last verified.',
        'README.md never carries more than one Last verified line',
      ),
    ],
    constraints: [
      { constraint: 'No file other than README.md changes', why: ['a docs-only request'] },
    ],
  };
}
