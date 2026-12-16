// The canned change report for the hermetic path.
//
// It is NOT a stub — the Null agent pushes it through the same schema, the
// same gate and the same renderer a real run uses, so an e2e exercises the
// rules end to end. A canned payload that would not survive its own gate is
// an LSP violation and the Null path throws on it.
//
// `create` on purpose, at both depths: the hermetic repo's contents are not
// this contract's business, and a created path is the one thing the gate
// never checks against the worktree (see `gate.ts` — the snapshot predates
// the run). A canned `modify` would have to name a file the fixture repo
// happens to hold, which is exactly the coupling the release plan's canned
// payload already refused.

import type { ContractScenario } from '../../structured-contract/index.js';

import type { SubmitFileChangesInput } from './schema.js';

export function nullFileChangesPayload(scenario: ContractScenario): SubmitFileChangesInput {
  return {
    summary:
      scenario === 'full'
        ? [
            'Implemented the phase end to end: the operation and the input handling the design derived alongside it.',
            'A test covers the new behaviour.',
          ]
        : ['Implemented the phase: one change at its single call site, pinned with a test.'],
    fileChanges: [
      {
        filePath: 'src/change.ts',
        operation: 'create',
        isTest: false,
        summary: ['The behaviour this phase delivers.'],
      },
      {
        filePath: 'src/change.spec.ts',
        operation: 'create',
        isTest: true,
        summary: ['Covers the behaviour added in src/change.ts.'],
      },
    ],
  };
}
