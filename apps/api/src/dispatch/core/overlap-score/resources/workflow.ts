import { resourceFact, unknownResource } from './facts.js';
import type { ResourceExtractor, ResourceFact, ResourceInput, ResourceUnknown } from './types.js';

const ID = 'workflow-version';
export const workflowResourceExtractor: ResourceExtractor = Object.freeze({
  id: ID,
  version: '1',
  description:
    'A numeric increase of WORKFLOW_VERSION records a shared workflow command-sequence version resource.',
  extract(input: ResourceInput) {
    const facts: ResourceFact[] = [];
    const unknown: ResourceUnknown[] = [];
    const handledPaths: string[] = [];
    for (const [index, change] of input.changes.entries()) {
      if (
        !(change.before ?? '').includes('WORKFLOW_VERSION') &&
        !(change.after ?? '').includes('WORKFLOW_VERSION')
      )
        continue;
      handledPaths.push(change.path);
      const before = /\bWORKFLOW_VERSION\s*=\s*(\d+)/.exec(change.before ?? '')?.[1];
      const after = /\bWORKFLOW_VERSION\s*=\s*(\d+)/.exec(change.after ?? '')?.[1];
      if (before === undefined || after === undefined)
        unknown.push(unknownResource(ID, change.path, 'committed', 'unsupported_source'));
      else if (Number(after) > Number(before))
        facts.push(
          resourceFact(ID, 'workflow_version', 'WORKFLOW_VERSION', change.path, 'committed', index),
        );
    }
    return { facts, unknown, handledPaths, handledTargets: [] };
  },
});
