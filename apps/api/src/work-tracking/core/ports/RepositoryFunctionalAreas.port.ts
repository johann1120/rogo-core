// A repository's functional areas as another domain reads them (_plans/plans-in-rogo-work-units.md,
// 4.1): the definitions of its code map from Rogo's functional area store — the list the work item
// pickers and `validateFunctionalAreas` read, never compiled from a checkout here — with the head
// they were compiled from and how the map stands. Product's plans read it through this port.

export interface RepositoryAreasRead {
  // `ok`; `none`: the repository commits no code map; `unreadable`: its branch could not be read;
  // `invalid`: its compile found errors (the areas are what it could still read).
  readonly status: 'ok' | 'none' | 'unreadable' | 'invalid';
  readonly headSha: string | null;
  // What the compile warned of and found wrong, in its words.
  readonly messages: readonly string[];
  readonly areas: readonly {
    readonly id: string;
    readonly name: string;
    readonly purpose: string;
    readonly parent: string | null;
  }[];
}

export interface RepositoryFunctionalAreas {
  // Null when no such repository is registered.
  of(repositoryId: string): Promise<RepositoryAreasRead | null>;
}

let implementation: RepositoryFunctionalAreas | undefined;
export function registerRepositoryFunctionalAreas(port: RepositoryFunctionalAreas): void {
  implementation = port;
}
export function getRepositoryFunctionalAreas(): RepositoryFunctionalAreas {
  if (!implementation) throw new Error('RepositoryFunctionalAreas not wired');
  return implementation;
}
export function resetRepositoryFunctionalAreas(): void {
  implementation = undefined;
}
