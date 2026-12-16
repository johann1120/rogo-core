// The registry with the fixture level in it (design-levels-adoption 1.4): the production entries
// (`core/levels/`) and one entry for the fixture level and one for its check — the only edit a new
// level costs. Test-only: the production registry ships no fixture.

import { createLevelRegistry } from '../../../src/change-requests/core/doer-reviewer/registry.js';
import { CHECKS } from '../../../src/change-requests/core/levels/checks.js';
import { LEVELS } from '../../../src/change-requests/core/levels/levels.js';
import { fixtureTraceCheck } from './check.js';
import { fixtureLevel } from './level.js';

export const FIXTURE_REGISTRY = createLevelRegistry([...LEVELS, fixtureLevel], {
  ...CHECKS,
  'fixture.trace': fixtureTraceCheck,
});
