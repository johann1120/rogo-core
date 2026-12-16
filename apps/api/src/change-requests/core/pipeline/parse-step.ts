// One parser from a stored (or code-table) step to the typed `WorkflowStepRow`
// the interpreter runs. Raw `config` JSON goes through the matching zod
// schema (P5-D18), so workflow files never see raw JSON and never call zod.
// Used by the Prisma definition reader today and by the integration fakes;
// Phase 6's code-backed definition service is the same call over
// `step-tables.ts`.

import type { WorkflowStepRow } from '../domain/workflow.js';
import {
  activityStepConfigSchema,
  childWorkflowStepConfigSchema,
  gateCycleStepConfigSchema,
} from '../domain/workflow-config-schemas.js';

import type { StepTableRow } from './step-tables.js';

export interface RawStepRow {
  id: string;
  stepIndex: number;
  nextStepIndex: number | null;
  kind: string;
  activityType: string | null;
  config: unknown;
}

export function parseStepRow(raw: RawStepRow): WorkflowStepRow {
  const base = {
    id: raw.id,
    stepIndex: raw.stepIndex,
    nextStepIndex: raw.nextStepIndex,
  };
  switch (raw.kind) {
    case 'activity': {
      if (raw.activityType === null) {
        throw new Error(
          `Workflow step ${String(raw.stepIndex)}: 'activity' kind requires activity_type`,
        );
      }
      return {
        ...base,
        kind: 'activity',
        activityType: raw.activityType,
        config: activityStepConfigSchema.parse(raw.config ?? {}),
      };
    }
    case 'gate_cycle': {
      return {
        ...base,
        kind: 'gate_cycle',
        activityType: null,
        config: gateCycleStepConfigSchema.parse(raw.config ?? {}),
      };
    }
    case 'child_workflow': {
      return {
        ...base,
        kind: 'child_workflow',
        activityType: null,
        config: childWorkflowStepConfigSchema.parse(raw.config ?? {}),
      };
    }
    default: {
      throw new Error(
        `Unsupported workflow step kind '${raw.kind}' at index ${String(raw.stepIndex)}`,
      );
    }
  }
}

// A code-table row in the shape the seed stores it — what `workflow_steps`
// holds once seeded, minus the row id.
export function toRawStepRow(row: StepTableRow, id: string): RawStepRow {
  return {
    id,
    stepIndex: row.stepIndex,
    nextStepIndex: null,
    kind: row.kind,
    activityType: row.kind === 'activity' ? row.activityType : null,
    config: row.config ?? {},
  };
}

// The typed rows of a whole table, ids derived from the table's position.
export function parseStepTable(
  table: readonly StepTableRow[],
  idFor: (stepIndex: number) => string,
): WorkflowStepRow[] {
  return table.map((row) => parseStepRow(toRawStepRow(row, idFor(row.stepIndex))));
}
