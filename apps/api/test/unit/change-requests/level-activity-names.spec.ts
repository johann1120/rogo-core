// The names `rogo/no-level-activity-literal` refuses are the declared levels' doers and reviewers
// (plan-review-on-the-shared-doer-reviewer-base 6.3). The rule cannot read the TypeScript
// declarations, so its list is kept in eslint-rules/level-activity-names.json; this spec holds that
// list equal to `LEVELS`, so a level added, renamed or given another reviewer fails here until the
// list says so too.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { reviewersOf } from '../../../src/change-requests/core/doer-reviewer/level.js';
import { LEVELS } from '../../../src/change-requests/core/levels/levels.js';

const NAMES_FILE = fileURLToPath(
  new URL('../../../../../eslint-rules/level-activity-names.json', import.meta.url),
);

describe("the lint rule's level activity names", () => {
  it('are every declared level’s doer and reviewers, in declaration order, once each', () => {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the repo's own list, a fixed path
    const listed: unknown = JSON.parse(readFileSync(NAMES_FILE, 'utf8'));
    const declared = LEVELS.flatMap((level) => [level.doer, ...reviewersOf(level)]);
    expect(new Set(declared).size).toBe(declared.length);
    expect(listed).toEqual(declared);
  });
});
