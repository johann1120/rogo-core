// One reviewer per level in the design gate (_plans/obligation-list-review-and-scoped-revision.md,
// 1.4). Pinned here:
//
//   - the default design gate names exactly one reviewer at L1, L2 and L3;
//   - the readers of the current tables still place a retired design lens's run — a past CR's
//     record, or an in-flight CR on its frozen definition — in its gate: its position, role and
//     the gate's validators in the order they always ran (`gatePositionOf`), the history builders
//     registered for it (`gateActivityTypes`), the roster's gate lookup (`gateNaming`), and the
//     gate ledger reading a rejected round named by a lens alone (`ledgerOutcomeAt`);
//   - a review takes no new panel, keyed on its contract's capabilities (`newPanelRefusal`,
//     `acceptsNewPanel`): here, that a design is no review and its panel passes; the refusal of
//     every review is held by test/integration/panel-save.int.spec.ts.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  acceptsNewPanel,
  newPanelRefusal,
  reviewsByContract,
} from '../../../src/change-requests/core/activities/review-panel.js';
import { ledgerOutcomeAt } from '../../../src/change-requests/core/decide/gate-ledger/outcomes.js';
import { memberStepSuffix } from '../../../src/change-requests/core/domain/activity-panel.js';
import type { AgentIdentity } from '../../../src/change-requests/core/domain/agent-identity.js';
import {
  gateActivityTypes,
  gatePositionOf,
  validatorsOf,
} from '../../../src/change-requests/core/gate-history/gate.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { retiredGateValidators } from '../../../src/change-requests/core/pipeline/step-tables.js';
import { gateNaming } from '../../../src/change-requests/core/review-protocol/roster.js';
import { resetStructuredContracts } from '../../../src/change-requests/core/structured-contract/registry.js';
import type { EventLogRow } from '../../../src/shared/core/domain/event-log.js';

const DESIGN_GATE = 'default-cr-3';
const LENSES = ['design_review_security', 'design_review_ops', 'design_review_cost'];
// The design gate's validators in the order they ran before the lenses retired — what the gate
// trail sorts a round's reviewers by.
const DESIGN_VALIDATORS = [
  'design_review_l1',
  'design_review_l2',
  'design_review_security',
  'design_review_ops',
  'design_review_cost',
  'design_review_l3',
];

function designGate() {
  const gate = buildDefaultDefinition('cr').steps.find((s) => s.id === DESIGN_GATE);
  if (gate?.kind !== 'gate_cycle') throw new Error('the CR table has no design gate');
  return gate;
}

function gateKey(producerActivityType: string, aggregate = false) {
  return { producerActivityType, completionInput: { level: 'developer', aggregate } };
}

describe('the design gate runs one reviewer per level', () => {
  it('names exactly one reviewer at each level', () => {
    expect(designGate().config.validatorsByLevel).toEqual({
      1: ['design_review_l1'],
      2: ['design_review_l2'],
      3: ['design_review_l3'],
    });
  });

  it('records the lenses as retired at L2 and L3, the final reviewer at the merge gate, and nothing else', () => {
    expect(retiredGateValidators(gateKey('solution_architect'), 1)).toEqual([]);
    expect(retiredGateValidators(gateKey('solution_architect'), 2)).toEqual(LENSES);
    expect(retiredGateValidators(gateKey('solution_architect'), 3)).toEqual(LENSES);
    for (const level of [1, 2, 3] as const) {
      expect(retiredGateValidators(gateKey('developer', true), level)).toEqual(['cr_reviewer']);
      for (const producer of ['release_planner', 'developer', 'cr_reviewer']) {
        expect(retiredGateValidators(gateKey(producer), level), producer).toEqual([]);
      }
      expect(retiredGateValidators({ producerActivityType: 'developer' }, level)).toEqual([]);
    }
  });
});

describe('a retired lens keeps its gate position and history', () => {
  it("reads the gate's validators in the order they always ran, the level reviewer first", () => {
    expect(validatorsOf(designGate().config)).toEqual(DESIGN_VALIDATORS);
  });

  it('places a lens run as a reviewer of the design gate, its own and a panel seat alike', () => {
    for (const lens of LENSES) {
      const position = gatePositionOf(`${DESIGN_GATE}--${lens}/cycle-2`, lens);
      expect(position, lens).toMatchObject({
        role: 'reviewer',
        activityType: lens,
        cycle: 2,
        gateStepId: DESIGN_GATE,
        producer: 'solution_architect',
        validators: DESIGN_VALIDATORS,
        openingStepId: 'default-cr-2--solution_architect',
      });
      const seat = gatePositionOf(`${DESIGN_GATE}--${lens}${memberStepSuffix('m1')}/cycle-2`, lens);
      expect(seat, lens).toEqual(position);
    }
  });

  it('keeps the history builders registered for the lenses', () => {
    const types = gateActivityTypes();
    for (const lens of LENSES) expect(types, lens).toContain(lens);
  });

  it("finds the lens's gate for the roster", () => {
    for (const lens of LENSES) {
      expect(gateNaming(lens)?.producerActivityType, lens).toBe('solution_architect');
    }
  });

  it('reads a rejected round named by a lens alone as the design gate’s', () => {
    const at = new Date(1_000_000);
    const event: EventLogRow = {
      id: 'row-1',
      eventId: 'ev-1',
      eventType: 'cr.gate.cycle.iterated',
      changeRequestId: 'cr-1',
      correlationId: 'corr-1',
      occurredAt: at,
      entityType: 'change_request',
      entityId: 'cr-1',
      eventData: {
        cycle: 2,
        accumulated: ['[cycle 2][design_review_ops] the rollback order is not stated'],
      },
      createdAt: at,
    };
    const outcome = ledgerOutcomeAt(event);
    expect(outcome?.gate.id).toBe(DESIGN_GATE);
    expect(outcome).toMatchObject({ kind: 'cr', round: 2, verdict: 'rejected' });
  });
});

function agent(id: string, family: string): AgentIdentity {
  return { id, name: id, type: 'model', family, mode: 'headless' };
}

describe('a review takes no new panel, by its contract', () => {
  const consolidator = agent('c', 'anthropic');
  const members = [agent('m1', 'anthropic'), agent('m2', 'openai')];

  beforeAll(() => {
    resetStructuredContracts();
    registerActivityContracts();
  });
  afterAll(() => {
    resetStructuredContracts();
  });

  // A review refused a panel (every review type, by route) and a type with no consolidate mode
  // are held by test/integration/panel-save.int.spec.ts and activity-panel.spec.ts; what is held
  // only here is that a design's panel passes the refusal.
  it('lets a design take a new panel: no review, and no refusal', () => {
    // The two designs declare a consolidate mode (mvp-rework 09): no review, so a new panel.
    for (const type of ['solution_architect', 'detailed_design']) {
      expect(reviewsByContract(type), type).toBe(false);
      expect(acceptsNewPanel(type), type).toBe(true);
      expect(newPanelRefusal(type, consolidator, members), type).toBeNull();
    }
  });
});
