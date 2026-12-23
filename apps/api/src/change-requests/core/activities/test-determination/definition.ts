import type { ActivityTypeDefinition } from '../definition.js';

export const testDetermination: ActivityTypeDefinition = {
  type: 'test_determination',
  displayName: 'Test Determination',
  mode: 'agent',
  role: 'analyst',
  outputShape: 'structured',
  structuredContract: 'test_determination@1',
  stage: 'planning',
  live: true,
  leadBlocks: ['deliver-by-submitting.md'],
  promptBlocks: ['deliverable-length.md', 'lists-not-paragraphs.md'],
  contextRequirements: [
    { kind: 'documents', mode: 'pinned' },
    { kind: 'requirements_doc' },
    { kind: 'design_docs' },
    { kind: 'prior_output', activity_type: 'request_intake' },
    { kind: 'prior_output', activity_type: 'solution_architect' },
    { kind: 'prior_output', activity_type: 'detailed_design' },
    { kind: 'prior_output', activity_type: 'test_determination', required: false },
  ],
  priorOutputPrompt: {
    request_intake: { payload: ['requirements'], hoisted: [] },
    solution_architect: {
      payload: ['components', 'derivedRequirements'],
      hoisted: ['summary', 'depth'],
    },
    detailed_design: { payload: [], hoisted: ['summary', 'files'] },
    test_determination: { payload: ['summary', 'cases'], hoisted: [] },
  },
  concerns: ['testing'],
};
