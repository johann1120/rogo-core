// The pipeline definition IS the code (architecture-review Phase 6): the two
// default definitions are built from `step-tables.ts` through the same parser
// the database reader used to run. No table, no seed row, no drift — and a
// started CR carries its own frozen copy (`definition-snapshot.ts`), so an
// edit here changes what the NEXT change request runs, never a running one.

import type { WorkflowDefinitionRow } from '../domain/workflow.js';
import type { IWorkflowDefinitionService } from '../ports/WorkflowDefinitionService.port.js';

import { parseStepTable } from './parse-step.js';
import {
  DEFAULT_DEFINITION_NAMES,
  STEP_TABLES,
  type StepTableKind,
  type StepTableRow,
} from './step-tables.js';

// Stable ids: the definition is `default-<kind>`, a step `default-<kind>-<index>`
// (the step id names the step's deliverable folder, so no characters a path
// or a URL segment would object to).
export function definitionIdFor(kind: StepTableKind): string {
  // eslint-disable-next-line security/detect-object-injection -- StepTableKind union key into a literal map
  return DEFAULT_DEFINITION_NAMES[kind];
}

export function stepIdFor(kind: StepTableKind, stepIndex: number): string {
  return `${definitionIdFor(kind)}-${String(stepIndex)}`;
}

export function buildDefaultDefinition(kind: StepTableKind): WorkflowDefinitionRow {
  // eslint-disable-next-line security/detect-object-injection -- StepTableKind union key into a literal map
  return buildDefinitionFrom(kind, STEP_TABLES[kind]);
}

export function buildDefinitionFrom(
  kind: StepTableKind,
  table: readonly StepTableRow[],
): WorkflowDefinitionRow {
  return {
    id: definitionIdFor(kind),
    name: definitionIdFor(kind),
    kind,
    version: 1,
    scopeLevel: 'global',
    scopeId: null,
    steps: parseStepTable(table, (i) => stepIdFor(kind, i)),
  };
}

export class CodeWorkflowDefinitionService implements IWorkflowDefinitionService {
  resolveDefault(kind: StepTableKind): Promise<WorkflowDefinitionRow> {
    return Promise.resolve(buildDefaultDefinition(kind));
  }
}
