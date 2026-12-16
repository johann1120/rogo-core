import { legacyDatabaseResourceExtractor } from './legacy.js';
import { prismaResourceExtractor } from './prisma.js';
import { ResourceRegistry } from './ResourceRegistry.js';
import { databaseIdentityCollision, workflowVersionCollision } from './rules.js';
import { sqlResourceExtractor } from './sql.js';
import { workflowResourceExtractor } from './workflow.js';

export { ResourceRegistry } from './ResourceRegistry.js';
export type {
  CollisionRule,
  ResourceExtraction,
  ResourceExtractor,
  ResourceFact,
  ResourceInput,
  ResourceRead,
  ResourceUnknown,
} from './types.js';
export const defaultOverlapResources = new ResourceRegistry(
  [
    prismaResourceExtractor,
    sqlResourceExtractor,
    workflowResourceExtractor,
    legacyDatabaseResourceExtractor,
  ],
  [workflowVersionCollision, databaseIdentityCollision],
);
