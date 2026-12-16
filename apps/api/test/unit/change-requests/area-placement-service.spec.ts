// The area-placement service (plan-review-on-the-shared-doer-reviewer-base 2.7, inventory §7.2):
// one rule behind `architect.area-placement`'s placement half and `detailed-design.area-placement`
// — every line names its areas, each the map's, `unmapped` or created here — the level supplying
// its lines, its created set and its finding codes.

import { describe, expect, it } from 'vitest';

import {
  type AreaPlacementFindings,
  areaPlacementFinding,
} from '../../../src/change-requests/core/doer-reviewer/area-placement.js';

type Finding =
  | { code: 'missing'; labels: string[] }
  | { code: 'unknown'; entries: string[]; accepted: string[] };

const CODES: AreaPlacementFindings<Finding> = {
  missing: (labels) => ({ code: 'missing', labels }),
  unknown: (entries, accepted) => ({ code: 'unknown', entries, accepted }),
};

describe('areaPlacementFinding', () => {
  it('places nothing on a repository with no map', () => {
    expect(
      areaPlacementFinding(
        { lines: [{ label: 'a', areas: undefined }], known: undefined, created: [] },
        CODES,
      ),
    ).toBeNull();
  });

  it('names every line that names no area first, in order, before any unknown area', () => {
    expect(
      areaPlacementFinding(
        {
          lines: [
            { label: 'src/a.ts', areas: undefined },
            { label: 'src/b.ts', areas: ['nowhere'] },
            { label: 'src/c.ts', areas: undefined },
          ],
          known: ['billing'],
          created: [],
        },
        CODES,
      ),
    ).toEqual({ code: 'missing', labels: ['src/a.ts', 'src/c.ts'] });
  });

  it("accepts the map's areas, `unmapped` and the created ones; names each other one per line", () => {
    expect(
      areaPlacementFinding(
        {
          lines: [
            { label: 'src/a.ts', areas: ['billing', 'unmapped'] },
            { label: 'src/b.ts', areas: ['rounding', 'fx', 'tax'] },
            { label: 'src/c.ts', areas: ['tax'] },
          ],
          known: ['billing'],
          created: ['rounding'],
        },
        CODES,
      ),
    ).toEqual({
      code: 'unknown',
      entries: ['src/b.ts → fx, tax', 'src/c.ts → tax'],
      accepted: ['billing', 'unmapped', 'rounding'],
    });
  });

  it('is clear when every line lands somewhere it may — an empty map accepts `unmapped` only', () => {
    expect(
      areaPlacementFinding(
        {
          lines: [
            { label: 'x', areas: ['unmapped'] },
            { label: 'y', areas: [] },
          ],
          known: [],
          created: [],
        },
        CODES,
      ),
    ).toBeNull();
  });
});
