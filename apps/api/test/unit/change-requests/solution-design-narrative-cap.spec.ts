// The design's narrative cap is a setting (`design.maxNarrativeChars`, frozen per change
// request): the submit schema, the advertised shape and the file-mode shape take the frozen value;
// a stored design reads at the fixed ceiling (decision 5).

import { DESIGN_NARRATIVE_CEILING, SOLUTION_DESIGN_SUBMIT_CAPS } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ZodType } from 'zod';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { SOLUTION_DESIGN_CONTRACT_ID } from '../../../src/change-requests/core/activities/solution-design/tools.js';
import {
  contractForRun,
  getStructuredContract,
  resetStructuredContracts,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { MAX_NARRATIVE_CHARS } from '../../../src/platform/core/domain/settings/design.js';

const CR_ID = 'cr-narrative-cap';

// Whether parsing a design whose narrative is `chars` long reports the narrative as too big. The
// rest of the payload is left empty: only the narrative's own issue is looked at.
function narrativeTooBig(schema: ZodType | undefined, chars: number): boolean {
  if (schema === undefined) throw new Error('schema missing');
  const parsed = schema.safeParse({ depth: 'minimal', approach: { narrative: 'x'.repeat(chars) } });
  if (parsed.success) return false;
  return parsed.error.issues.some(
    (issue) => issue.code === 'too_big' && issue.path.join('.') === 'approach.narrative',
  );
}

beforeEach(() => {
  registerActivityContracts();
});

afterEach(() => {
  resetStructuredContracts();
});

describe('design.maxNarrativeChars', () => {
  it('defaults to 240 000, twenty times the 12 000 it replaced', () => {
    expect(MAX_NARRATIVE_CHARS.default).toBe(240_000);
    expect(SOLUTION_DESIGN_SUBMIT_CAPS.maxNarrativeChars).toBe(240_000);
  });

  it('the registered contract accepts a narrative past the old 12 000 and holds the default', () => {
    const contract = getStructuredContract(SOLUTION_DESIGN_CONTRACT_ID);
    expect(narrativeTooBig(contract.schema, 100_000)).toBe(false);
    expect(narrativeTooBig(contract.schema, 240_001)).toBe(true);
  });

  it('a change request frozen at another value submits against that value', async () => {
    const built = await contractForRun(SOLUTION_DESIGN_CONTRACT_ID, CR_ID, () =>
      Promise.resolve({ [MAX_NARRATIVE_CHARS.key]: 5000 }),
    );
    expect(built).not.toBe(getStructuredContract(SOLUTION_DESIGN_CONTRACT_ID));
    expect(narrativeTooBig(built.schema, 5001)).toBe(true);
    expect(narrativeTooBig(built.advertisedSchema, 5001)).toBe(true);
    expect(narrativeTooBig(built.fileSchema, 5001)).toBe(true);
    expect(narrativeTooBig(built.schema, 5000)).toBe(false);
  });

  it('no frozen values, or the default, runs the registered object', async () => {
    const registered = getStructuredContract(SOLUTION_DESIGN_CONTRACT_ID);
    expect(
      await contractForRun(SOLUTION_DESIGN_CONTRACT_ID, CR_ID, () => Promise.resolve(null)),
    ).toBe(registered);
    expect(
      await contractForRun(SOLUTION_DESIGN_CONTRACT_ID, CR_ID, () =>
        Promise.resolve({ [MAX_NARRATIVE_CHARS.key]: MAX_NARRATIVE_CHARS.default }),
      ),
    ).toBe(registered);
  });

  it('a stored design reads at the ceiling, whatever the cap', () => {
    const contract = getStructuredContract(SOLUTION_DESIGN_CONTRACT_ID);
    expect(narrativeTooBig(contract.storedSchema, 1_000_000)).toBe(false);
    expect(narrativeTooBig(contract.storedSchema, DESIGN_NARRATIVE_CEILING + 1)).toBe(true);
  });
});
