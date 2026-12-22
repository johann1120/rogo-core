// A change request's repository's spec patterns (`settings.verification.specPatterns`, read by
// `readSpecPatterns`): what a gate holds a spec path to — the developer's `deferredSpecs`
// (developer-loop-speed-and-judge-convergence 5.4), the detailed design's table test column
// (verified-review-cycle 4.2). Null when they cannot be read — no change request, no repository, a
// lookup that fails (logged) — and the gate holds the path to the defaults instead, never a denial
// on that alone.

import { getLogger } from '../../../logger.js';
import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { readSpecPatterns } from '../../../shared/core/domain/spec-patterns.js';
import { runsSpecsAfterDelivery } from '../domain/verification-settings.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';

export interface RepositorySpecFacts {
  readonly specPatterns: readonly string[];
  readonly runsAfterDelivery: boolean | null;
}

export async function repositorySpecFacts(
  changeRequestId: string | undefined,
  unread: string,
): Promise<RepositorySpecFacts | null> {
  if (changeRequestId === undefined) return null;
  try {
    const cr = await getChangeRequestService().findById(changeRequestId);
    if (cr === null) return null;
    const repo = await getRepositoryService().findById(cr.repositoryId);
    if (repo === null) return null;
    return {
      specPatterns: readSpecPatterns(repo.settings),
      runsAfterDelivery: runsSpecsAfterDelivery(repo.settings),
    };
  } catch (error) {
    getLogger().warn({ changeRequestId, err: error }, unread);
    return null;
  }
}

/** The repository's spec patterns, or null when they could not be read (`unread` is logged). */
export async function repositorySpecPatterns(
  changeRequestId: string | undefined,
  unread: string,
): Promise<readonly string[] | null> {
  const facts = await repositorySpecFacts(changeRequestId, unread);
  return facts?.specPatterns ?? null;
}
