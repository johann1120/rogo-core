// The design gate as it ran before one reviewer per level replaced the concern lenses
// (_plans/obligation-list-review-and-scoped-revision.md, 1.4): today's gate, with the security,
// ops and cost lenses beside the level's reviewer at L2 and L3. The default table no longer names
// them; a CR whose frozen definition does runs every validator it names (nothing picks lenses
// since Phase 5), so the specs that drive that path build the gate here — through the same config
// schema the definitions parse with.

import type { WorkflowStepRow } from '../../src/change-requests/core/domain/workflow.js';
import { gateCycleStepConfigSchema } from '../../src/change-requests/core/domain/workflow-config-schemas.js';
import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { CR_STEPS } from '../../src/change-requests/core/pipeline/step-tables.js';

export const DESIGN_LENSES = [
  'design_review_security',
  'design_review_ops',
  'design_review_cost',
] as const;

type GateStep = Extract<WorkflowStepRow, { kind: 'gate_cycle' }>;

export function designGateWithLenses(): GateStep {
  const gate = buildDefaultDefinition('cr').steps.find(
    (s) => s.kind === 'gate_cycle' && s.config.producerActivityType === 'solution_architect',
  );
  const row = CR_STEPS.find((s) => s.stepIndex === gate?.stepIndex);
  if (gate?.kind !== 'gate_cycle' || row?.kind !== 'gate_cycle') {
    throw new Error('the CR table has no design gate');
  }
  const config = gateCycleStepConfigSchema.parse({
    ...row.config,
    validators_by_level: {
      '1': ['design_review_l1'],
      '2': ['design_review_l2', ...DESIGN_LENSES],
      '3': ['design_review_l3', ...DESIGN_LENSES],
    },
  });
  return { ...gate, config };
}
