import { describe, expect, it } from 'vitest';

import {
  assignmentRepositoryIds,
  type RepositorySeeding,
  readSeedRogoRepositories,
  repositorySeeding,
} from '../../../prisma/seed-repositories.js';

const ROGO_IDS = ['core-id'];
// What a second prod holds by its next start: the demo, registered by `setup-repo` after the seed.
const PRESENT = ['rogo-demo-id', 'another-id'];

function namesOf(seeding: RepositorySeeding): string[] {
  return seeding.rogoRepositories.map((repository) => repository.name);
}

describe('the seed’s repository choice in production', () => {
  it.each([undefined, '', 'false'])('registers no repository with %s', (value) => {
    const seeding = repositorySeeding(true, value);
    expect(namesOf(seeding)).toEqual([]);
    expect(seeding.fixtures).toBe(false);
    expect(seeding.assignOver).toBe('every');
    expect(assignmentRepositoryIds(seeding, { seeded: [], present: PRESENT })).toEqual(PRESENT);
  });

  it('registers only Core with explicit opt-in', () => {
    const seeding = repositorySeeding(true, 'true');
    expect(namesOf(seeding)).toEqual(['rogo-core']);
    expect(seeding.fixtures).toBe(false);
    expect(seeding.assignOver).toBe('seeded');
    expect(
      assignmentRepositoryIds(seeding, { seeded: ROGO_IDS, present: [...ROGO_IDS, ...PRESENT] }),
    ).toEqual(ROGO_IDS);
  });

  it('refuses a value that is neither true nor false', () => {
    expect(() => repositorySeeding(true, 'no')).toThrow(/ROGO_SEED_ROGO_REPOSITORIES='no'/);
    expect(() => readSeedRogoRepositories('False')).toThrow(/neither 'true' nor 'false'/);
  });
});

describe('the seed’s repository choice outside production', () => {
  it.each([
    undefined,
    'true',
    'false',
    'no',
  ])('ignores the key (%s): the fixtures, assigned over what was seeded', (raw) => {
    const seeding = repositorySeeding(false, raw);
    expect(namesOf(seeding)).toEqual([]);
    expect(seeding.fixtures).toBe(true);
    expect(seeding.assignOver).toBe('seeded');
    expect(assignmentRepositoryIds(seeding, { seeded: ['rig-id'], present: PRESENT })).toEqual([
      'rig-id',
    ]);
  });
});
