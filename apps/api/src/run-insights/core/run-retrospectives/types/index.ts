// The retrospective types, one registration line each (_plans/cr-retro/run-retrospective-service.md,
// 3.1). Later types — failure analysis, human effort, model performance — are a module and a line.

import { cost } from './cost.js';
import { RetrospectiveTypeRegistry } from './type.js';
import { workflowImprovement } from './workflow-improvement.js';

export function defaultRetrospectiveTypes(): RetrospectiveTypeRegistry {
  return new RetrospectiveTypeRegistry().register(workflowImprovement).register(cost);
}
