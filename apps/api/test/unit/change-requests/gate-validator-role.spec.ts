import { describe, expect, it } from 'vitest';

import {
  isGateCheck,
  validatorRoleOf,
} from '../../../src/change-requests/core/domain/gate-validator-role.js';
import type { GateCycleStepConfig } from '../../../src/change-requests/core/domain/workflow.js';
import { flowGateOf } from '../../../src/change-requests/core/pipeline/gate-settings.js';

function gate(
  validatorActivityTypes: string[],
  validatorRoles?: GateCycleStepConfig['validatorRoles'],
): GateCycleStepConfig {
  return {
    producerActivityType: 'developer',
    validatorActivityTypes,
    ...(validatorRoles !== undefined && { validatorRoles }),
  } as GateCycleStepConfig;
}

describe('a validator’s role, for the flow and the workflow alike', () => {
  it('refuses a validator with no declared role in both places', () => {
    const custom = gate(['house_style']);
    expect(() => validatorRoleOf(custom, 'house_style')).toThrow('no frozen declared role');
    expect(() => isGateCheck(custom, 'house_style')).toThrow('no frozen declared role');
    expect(() => flowGateOf(custom)).toThrow('no frozen declared role');
  });

  it('refuses a declared role that contradicts the recorded contract in both places', () => {
    const contradicted = gate(['code_review_l1'], { code_review_l1: 'other_check' });
    expect(() => validatorRoleOf(contradicted, 'code_review_l1')).toThrow('differs from its');
    expect(() => flowGateOf(contradicted)).toThrow('differs from its');
    const posing = gate(['house_check'], { house_check: 'local_check' });
    expect(() => flowGateOf(posing)).toThrow('is not local_verification');
  });

  it('reads a recorded built-in without a declaration: the checks are left out of the reviewers', () => {
    const recorded = gate(['local_verification', 'remote_ci', 'code_review_l1']);
    expect(isGateCheck(recorded, 'local_verification')).toBe(true);
    expect(isGateCheck(recorded, 'remote_ci')).toBe(true);
    expect(isGateCheck(recorded, 'code_review_l1')).toBe(false);
    expect(flowGateOf(recorded).reviewerGroups).toEqual([['code_review_l1']]);
  });

  it('reads a custom reviewer by its declaration, not by its name', () => {
    const declared = gate(['house_check', 'house_judge'], {
      house_check: 'other_check',
      house_judge: 'reviewer',
    });
    expect(flowGateOf(declared).reviewerGroups).toEqual([['house_judge']]);
  });
});
