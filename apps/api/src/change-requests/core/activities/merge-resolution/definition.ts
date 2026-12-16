import type { ActivityTypeDefinition } from '../definition.js';

// Claude's proposal for a merge conflict with a change request's target branch
// (_plans/merge-conflict-with-main.md, 2.1): every conflict of one stored merge conflict, a fix
// each with why, which a person then decides. A feature's run outside the CR's steps, as
// `run_analysis` is: its prompt is built by the proposer (`core/pipeline/base-conflict/propose.ts`),
// its agent the one assigned here. It only proposes; nothing it does writes the merge.
export const mergeResolution: ActivityTypeDefinition = {
  type: 'merge_resolution',
  displayName: 'Merge Conflict Resolution',
  mode: 'agent',
  role: 'coder',
  outputShape: 'structured',
  // Found at the final review or the close.
  stage: 'close',
  live: true,
  leadBlocks: ['deliver-by-submitting.md'],
  // The deliverable is the `submit_merge_resolution` call, kept in the merge conflict's own rows.
  structuredContract: 'merge_resolution@1',
  // None: the proposer hands it the conflicts, the target's commits and the CR's documents, and
  // it reads the CR worktree.
  contextRequirements: [],
  concerns: ['architecture', 'integration', 'testing'],
  // Never worked from a person's own editor: it delivers into no CR step folder.
  hostedOnly: true,
};
