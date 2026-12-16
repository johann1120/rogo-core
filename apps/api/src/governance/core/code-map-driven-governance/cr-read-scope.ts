// One resolution of a CR's read scope, used by every caller.
//
// There are two paths an activity can run on — headless (`ContextGatherer`,
// a Temporal activity) and interactive (`AgentSessionService`, a browser
// session) — and they must see the SAME repository. A headless run that reads
// a different file set from the interactive run of the same activity is the
// likeliest bug in this feature and the hardest to notice, so the resolution
// lives here once and all of them call it. The only thing a caller supplies
// is how to list and read the repo: from disk, or from an in-memory fake.

import type { CrAreas } from '../../../change-requests/core/domain/cr-areas.js';
import { compileAreaIndexFromFiles } from './area-map.js';
import type { ReadScope } from './read-scope.js';
import { narrowToPrefix, resolveReadScope } from './read-scope.js';

// Paths only, never contents — but a prompt still has to hold them. A CR
// scoped to an area that big has a code-map defect (the lint's read-cost
// check reports it); truncating keeps the run working meanwhile.
const MAX_DELIVERED_PATHS = 2000;

/** How to see the repository. Disk for production, a Map for the fakes. */
export interface RepoSource {
  allPaths: string[];
  read: (relPath: string) => Promise<string | null>;
}

export interface CrReadScope {
  /** How many build-output files were pruned out of the area's file set. */
  excluded: ReadScope['excluded'];
  /** The paths handed to the agent, sorted, capped at {@link MAX_DELIVERED_PATHS}. */
  files: string[];
  /** How many the scope actually held, before the cap. */
  totalFiles: number;
  /** The scope was wider than the delivered list. */
  truncated: boolean;
  /** The CR has no area classification, so the scope is the whole repo. */
  unscoped: boolean;
}

/**
 * Resolve the file set for a CR, narrowed by the directory prefixes the
 * activity declared. Several prefixes union; declaring none means the whole
 * scope, which is the common case.
 */
export async function resolveCrReadScope(
  source: RepoSource,
  areas: CrAreas | null,
  prefixes: readonly string[],
): Promise<CrReadScope> {
  const index = await compileAreaIndexFromFiles(source.allPaths, source.read);
  const scope = resolveReadScope(index, areas, source.allPaths);
  const selected = applyPrefixes(scope, prefixes);

  return {
    files: selected.slice(0, MAX_DELIVERED_PATHS),
    totalFiles: selected.length,
    truncated: selected.length > MAX_DELIVERED_PATHS,
    unscoped: scope.unscoped,
    excluded: scope.excluded,
  };
}

function applyPrefixes(scope: ReadScope, prefixes: readonly string[]): string[] {
  if (prefixes.length === 0) return scope.files;
  const union = new Set<string>();
  for (const prefix of prefixes) {
    for (const filePath of narrowToPrefix(scope, prefix)) union.add(filePath);
  }
  return [...union].toSorted((a, b) => a.localeCompare(b));
}
