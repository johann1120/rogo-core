// The developer's review-protocol adapter (design-review-convergence 8.2): the developer states
// its decisions in the protocol's own fields. What changed
// between two deliveries is the diff's files: each file whose reported change differs, by path —
// and an anchor (`src/a.ts:14`) names its file. A revise edits the same parts: each file's entry
// in the report (`parts.ts`); the code itself is the work tree, diffed against the delivered one.

import type { DoerProtocolAdapter } from '../../review-protocol/adapter.js';
import { changedKeys, decisionsIn, fileOfAnchor } from '../../review-protocol/adapter.js';

import type { DeveloperGateContext } from './gate.js';
import { applyDeveloperEdits, developerPartsOf, developerPartValue } from './parts.js';
import { DEVELOPER_REVISE_DIRECTION } from './revise-direction.js';
import type { SubmitFileChangesInput } from './schema.js';

export const developerProtocol: DoerProtocolAdapter<SubmitFileChangesInput, DeveloperGateContext> =
  {
    side: 'doer',
    anchorKinds: ['path_line', 'test'],
    contextOf: (ctx) => ctx.reviewProtocol,
    decisionsOf: decisionsIn,
    reviseDirection: DEVELOPER_REVISE_DIRECTION,
    workFromTree: true,
    // Steps count only when the next delivery reports some: a final-review fix runs with no
    // phase and reports none, so its base's steps — a phase's — are not its change
    // (final-review-sends-fixes-to-developer 2.1). Inside a phase a run reports every step
    // (`steps_unreported`), so an empty list there is refused before this is asked.
    whatChanged: (prev, next) => [
      ...new Set([
        ...changedKeys(prev.fileChanges, next.fileChanges, (change) => change.filePath),
        ...(next.revisedPaths ?? []),
      ]),
      ...(prev.steps !== undefined && next.steps !== undefined && next.steps.length > 0
        ? changedKeys(prev.steps, next.steps, (step) => `step ${step.step}`)
        : []),
    ],
    plannedStepParts: (stepId) => [`step ${stepId}`],
    // A `path:line` names its file; a test name names nothing.
    partsAt: (anchor) => {
      const file = fileOfAnchor(anchor);
      return file === null ? [] : [file];
    },
    // A revise edits these parts (obligation-list-review-and-scoped-revision 3.2, `parts.ts`).
    partsOf: developerPartsOf,
    apply: applyDeveloperEdits,
    partValue: developerPartValue,
  };
