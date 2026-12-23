// A CR pipeline as a change request froze it while the merge gate still ran the final reviewer
// after the checks: the definition captured before designed-tests-decide-merge-gate-runs-check 2.3
// (`test/fixtures/definitions/cr-two-validator-gate.json`). Change requests in flight keep that
// gate, so the specs whose subject is the final review run on it.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  hashDefinitions,
  type RecordedDefinition,
} from '../../src/change-requests/core/domain/definition-snapshot.js';
import type {
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';

const CAPTURED = readFileSync(
  path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '../fixtures/definitions/cr-two-validator-gate.json',
  ),
  'utf8',
);

type GateStep = Extract<WorkflowStepRow, { kind: 'gate_cycle' }>;

export function isMergeGate(step: WorkflowStepRow): step is GateStep {
  return step.kind === 'gate_cycle' && step.config.completionInput?.aggregate === true;
}

export function finalReviewCrDefinition(): WorkflowDefinitionRow {
  return JSON.parse(CAPTURED) as WorkflowDefinitionRow;
}

export function recordedFinalReviewDefinition(): RecordedDefinition {
  const snapshot = { cr: finalReviewCrDefinition(), phase: buildDefaultDefinition('phase') };
  return { ...snapshot, hash: hashDefinitions(snapshot) };
}

export function finalReviewGate(): GateStep {
  const gate = finalReviewCrDefinition().steps.find((step) => isMergeGate(step));
  if (gate === undefined) throw new Error('the captured CR table has no merge gate');
  return gate;
}
