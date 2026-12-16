export const SEED_ROGO_REPOSITORIES_VAR = 'ROGO_SEED_ROGO_REPOSITORIES';

/** One of Rogo's own repositories, as the seed creates it. */
export interface RogoRepository {
  readonly name: string;
  readonly projectDescription: string;
  readonly description: string;
}

const ROGO_REPOSITORIES: readonly RogoRepository[] = [
  {
    name: 'rogo-core',
    projectDescription: 'Rogo Core',
    description: 'Work intake and delivery.',
  },
];

export interface RepositorySeeding {
  readonly rogoRepositories: readonly RogoRepository[];
  readonly fixtures: boolean;
  readonly assignOver: 'seeded' | 'every';
}

export function readSeedRogoRepositories(raw?: string): boolean {
  if (raw === 'true') return true;
  if (raw === undefined || raw === '' || raw === 'false') return false;
  throw new Error(
    `${SEED_ROGO_REPOSITORIES_VAR}='${raw}' is neither 'true' nor 'false'; set it to true to register Core.`,
  );
}

/** The seed's repository choice for this environment, from `NODE_ENV` and the key's raw value. */
export function repositorySeeding(production: boolean, raw: string | undefined): RepositorySeeding {
  if (!production) return { rogoRepositories: [], fixtures: true, assignOver: 'seeded' };
  if (readSeedRogoRepositories(raw)) {
    return { rogoRepositories: ROGO_REPOSITORIES, fixtures: false, assignOver: 'seeded' };
  }
  return { rogoRepositories: [], fixtures: false, assignOver: 'every' };
}

/** The repositories the subscription assignments go to, by the choice's `assignOver`. */
export function assignmentRepositoryIds(
  seeding: RepositorySeeding,
  repositories: { readonly seeded: readonly string[]; readonly present: readonly string[] },
): readonly string[] {
  return seeding.assignOver === 'every' ? repositories.present : repositories.seeded;
}
