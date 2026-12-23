import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WorkflowStepRow } from '../../src/change-requests/core/domain/workflow.js';

const CAPTURED = readFileSync(
  path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '../fixtures/definitions/before-test-determination.json',
  ),
  'utf8',
);

export interface LegacyDefinitions {
  cr: WorkflowStepRow[];
  phase: WorkflowStepRow[];
}

export function definitionsBeforeTestDetermination(): LegacyDefinitions {
  return JSON.parse(CAPTURED) as LegacyDefinitions;
}

export function legacyRow(rows: readonly WorkflowStepRow[], stepIndex: number): WorkflowStepRow {
  const row = rows.find((candidate) => candidate.stepIndex === stepIndex);
  if (row === undefined) throw new Error(`no step ${String(stepIndex)}`);
  return row;
}
