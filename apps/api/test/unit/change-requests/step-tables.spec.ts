// The code-owned step tables (`core/pipeline/step-tables.ts`) and the code
// definition service built on them (architecture-review Phases 2 and 6).

import { describe, expect, it } from 'vitest';

import {
  buildDefaultDefinition,
  CodeWorkflowDefinitionService,
} from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { parseStepTable } from '../../../src/change-requests/core/pipeline/parse-step.js';
import { CR_STEPS, PHASE_STEPS } from '../../../src/change-requests/core/pipeline/step-tables.js';

describe('step tables', () => {
  it('every row parses through its config schema — a typo is a failing test, not a boot', () => {
    expect(() => parseStepTable(CR_STEPS, (i) => `cr-${String(i)}`)).not.toThrow();
    expect(() => parseStepTable(PHASE_STEPS, (i) => `phase-${String(i)}`)).not.toThrow();
  });

  it('parses to the interpreter shape with the ids the caller chose', () => {
    const rows = parseStepTable(CR_STEPS, (i) => `step-cr-${String(i)}`);
    expect(rows.map((r) => r.id)).toEqual(CR_STEPS.map((s) => `step-cr-${String(s.stepIndex)}`));
    // By literal index: the table starts at 1 since intake left it (4c).
    const gate = rows.find((row) => row.stepIndex === 3);
    expect(gate?.kind).toBe('gate_cycle');
    if (gate?.kind === 'gate_cycle') {
      expect(gate.config.maxCycles).toBe(5);
      // five-signal-design-triage Phase 3: the discount is declared, not
      // keyed on a depth word — what earns it is the assurance level.
      expect(gate.config.discountable).toBe(true);
      expect(gate.config.depthOverrides).toBeUndefined();
    }
  });
});

describe('CodeWorkflowDefinitionService', () => {
  it('builds both default definitions from the code tables with stable ids', async () => {
    const service = new CodeWorkflowDefinitionService();
    const cr = await service.resolveDefault('cr');
    const phase = await service.resolveDefault('phase');
    expect(cr.id).toBe('default-cr');
    expect(phase.id).toBe('default-phase');
    expect(cr.steps.map((s) => s.id)).toEqual(
      CR_STEPS.map((s) => `default-cr-${String(s.stepIndex)}`),
    );
    expect(phase.steps).toHaveLength(PHASE_STEPS.length);
    // Same table, same rows every time — nothing is read from anywhere.
    expect(await service.resolveDefault('cr')).toEqual(buildDefaultDefinition('cr'));
  });
});
