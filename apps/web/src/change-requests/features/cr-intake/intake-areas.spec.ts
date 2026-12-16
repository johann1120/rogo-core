// A functional area as the intake's views name it (functional-area-hierarchy 4.5): its name,
// its path and its hover from the repository's code map; a former id as what it became, every
// part of a split; the id as written while the map is not there, for an entry with no
// repository, and for an id the map lacks.

import type { FunctionalArea, RepositoryFunctionalAreas } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { areaLabelOf, rawAreaLabel } from './intake-areas';

const REPO = 'repo-1';

function fa(
  id: string,
  name: string,
  parent: string | null,
  depth: number,
  formerly: string[] = [],
): FunctionalArea {
  return {
    id,
    name,
    purpose: '',
    features: [],
    dirs: [],
    parent,
    depth,
    crossCutting: false,
    formerly,
  };
}

const MAP: RepositoryFunctionalAreas = {
  repositoryId: REPO,
  repositoryName: 'ledgerly',
  hasCodeMap: true,
  areas: [
    fa('payments', 'Payments', null, 0),
    fa('refunds', 'Refunds', 'payments', 1, ['returns']),
    fa('partial', 'Partial refunds', 'refunds', 2, ['money-back']),
    fa('credits', 'Credits', 'payments', 1, ['money-back']),
  ],
  warnings: [],
  refreshedAt: '2026-10-10T00:00:00.000Z',
};

const label = areaLabelOf([MAP]);

describe('areaLabelOf', () => {
  it('names a functional area at any depth, with its path and hover', () => {
    expect(label(REPO, 'partial')).toEqual({
      label: 'Partial refunds',
      path: 'Payments › Refunds › Partial refunds',
      title: 'Payments › Refunds › Partial refunds (partial) in ledgerly',
    });
  });

  it('reads a former id as what it became, and a split as every part', () => {
    expect(label(REPO, 'returns').path).toBe('Payments › Refunds');
    expect(label(REPO, 'money-back')).toMatchObject({
      label: 'Partial refunds, Credits',
      path: 'Partial refunds, Credits',
    });
  });

  it('keeps the id as written when it cannot name it', () => {
    expect(label(undefined, 'payments')).toEqual(rawAreaLabel(undefined, 'payments'));
    expect(label('repo-2', 'payments')).toEqual({
      label: 'payments',
      path: 'payments',
      title: 'payments',
    });
    // Gone from the map: the id, and the hover says so.
    expect(label(REPO, 'gone')).toMatchObject({ label: 'gone', path: 'gone' });
    expect(label(REPO, 'gone').title).toContain('no longer in ledgerly');
  });
});
