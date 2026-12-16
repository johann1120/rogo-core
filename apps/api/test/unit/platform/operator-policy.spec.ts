// K2 — the PolicyGate. Proves the v1 default is approval-for-everything (the
// control that makes the Operator safe), and that promoting a kind to `autoKinds`
// is what flips it to auto — so "make it more auto" is a one-line policy change,
// not a rewrite.

import { describe, expect, it } from 'vitest';

import {
  APPROVAL_ONLY_POLICY,
  gateFor,
} from '../../../src/platform/features/operator/policyGate.js';

describe('gateFor / APPROVAL_ONLY_POLICY', () => {
  it('requires approval for every kind under the v1 default (autoKinds empty)', () => {
    expect(APPROVAL_ONLY_POLICY.autoKinds).toEqual([]);
    expect(gateFor('redrive_workflow', APPROVAL_ONLY_POLICY)).toBe('approval');
    expect(gateFor('restart_session', APPROVAL_ONLY_POLICY)).toBe('approval');
  });

  it('only a kind explicitly in autoKinds runs auto', () => {
    const policy = { autoKinds: ['redrive_workflow'] as const };
    expect(gateFor('redrive_workflow', policy)).toBe('auto');
    expect(gateFor('restart_session', policy)).toBe('approval');
  });
});
