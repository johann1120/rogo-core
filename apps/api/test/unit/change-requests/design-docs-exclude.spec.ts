// `design_docs.exclude` (_plans/mvp-rework/07-design-split.md, 7.5): the high-level design's
// reviewers read the design set without the detailed design — the file names the requirement
// excludes leave the list, by name, whatever folder they sit in; nothing else does. Which
// reviewers declare the exclusion is pinned by activity-types.spec.ts's seed rows.

import { describe, expect, it } from 'vitest';

import { withoutExcluded } from '../../../src/change-requests/infrastructure/agents/execution/context-gatherer.js';

const DIR = '_rogo/change-requests/CR-1-x/design';
const LISTED = [
  `${DIR}/design.md`,
  `${DIR}/detailed-design.md`,
  `${DIR}/detailed-review.md`,
  `${DIR}/review.md`,
  `${DIR}/triage.md`,
];

describe('the design documents a requirement excludes', () => {
  it('leaves out exactly the excluded names', () => {
    expect(withoutExcluded(LISTED, ['detailed-design.md', 'detailed-review.md'])).toEqual([
      `${DIR}/design.md`,
      `${DIR}/review.md`,
      `${DIR}/triage.md`,
    ]);
  });

  it('keeps every document when nothing is excluded', () => {
    expect(withoutExcluded(LISTED)).toEqual(LISTED);
    expect(withoutExcluded(LISTED, [])).toEqual(LISTED);
  });
});
