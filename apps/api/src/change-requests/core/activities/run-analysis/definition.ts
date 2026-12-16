import type { ActivityTypeDefinition } from '../definition.js';

// A model analysis of runs (_plans/cr-retro/run-analysis-service.md, 6.6): a question about one or
// more CR runs, answered from their run records and their code. A feature's run, outside any CR:
// its prompt and its tools are the Run Analysis Service's, and its agent the one assigned here.
export const runAnalysis: ActivityTypeDefinition = {
  type: 'run_analysis',
  displayName: 'Run Analysis',
  mode: 'agent',
  role: 'analyst',
  outputShape: 'structured',
  // Looking back at a run.
  stage: 'close',
  live: true,
  leadBlocks: ['deliver-by-submitting.md'],
  // The deliverable is the `submit_analysis` call; the kind the question names picks the
  // contract, and this one answers a free question.
  structuredContract: 'run_question@1',
  // None: the record tools and the read-only checkouts are what it reads.
  contextRequirements: [],
  concerns: ['process', 'reliability', 'observability'],
  // Never worked from a person's own editor: it delivers into no CR step folder.
  hostedOnly: true,
};

// A conversation about runs (7.1): a person asks, the answer streams, each question an
// analysis. A hosted session on the agent assigned here.
export const runConversation: ActivityTypeDefinition = {
  type: 'run_conversation',
  displayName: 'Run Conversation',
  mode: 'agent',
  role: 'analyst',
  outputShape: 'document',
  stage: 'close',
  live: true,
  contextRequirements: [],
  concerns: ['process', 'reliability', 'communication'],
  hostedOnly: true,
};
