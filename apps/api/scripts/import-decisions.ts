// One-time import of every repository's existing `_rogo/decisions/` set into the CR store's
// decisions (one-cr-store 9.6): each repository's files at its default branch's head, landed there
// (`importRepositoryDecisions`). Run once per box after the deploy that brings the store; repeating
// it lands nothing for a head already imported. A branch based on an older commit imports its own
// base the first time a run reads its decisions, so nothing is lost before this runs.
//
//   docker compose exec api pnpm --filter @rogo/api decisions:import

import { getCrStore } from '../src/change-requests/core/ports/CrStore.port.js';
import { importRepositoryDecisions } from '../src/governance/core/design-decision-driven-governance/store-view.js';
import {
  type InfrastructureHandles,
  wireInfrastructurePorts,
} from '../src/infrastructure/wiring.js';
import { getRepositoryService } from '../src/organization/core/ports/RepositoryService.port.js';
import { getGitService } from '../src/shared/core/ports/GitService.port.js';

async function main(): Promise<number> {
  let handles: InfrastructureHandles | undefined;
  try {
    handles = await wireInfrastructurePorts();
    const deps = { decisions: getCrStore().decisions, git: getGitService() };
    let cursor: string | undefined;
    let failed = 0;
    do {
      const page = await getRepositoryService().list({
        limit: 100,
        ...(cursor !== undefined && { cursor }),
      });
      for (const repository of page.data) {
        try {
          const { sha, landed } = await importRepositoryDecisions(deps, repository);
          const outcome = sha === null ? 'no head' : `${String(landed)} landed at ${sha}`;
          console.log(`decisions:import ${repository.name}: ${outcome}`);
        } catch (error) {
          failed += 1;
          console.error(`decisions:import ${repository.name}: failed`, error);
        }
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    return failed === 0 ? 0 : 1;
  } finally {
    if (handles !== undefined) {
      await handles.stopEventDelivery();
      await handles.database.close();
      handles.redisClient.disconnect();
      await handles.temporalConnection.close();
    }
  }
}

process.exitCode = await main();
