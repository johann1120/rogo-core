// @vitest-environment jsdom
// The round's failed list on the gate cycles tab (obligation-list-review-and-scoped-revision
// 2.2): a rejected cycle lists every entry the round handed the next doer, drawn as the doer's
// ledger draws them; an approved cycle, and a cycle from before the failed list, show none.

import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CrSnapshot } from '../../lib/snapshotTypes';
import {
  designTwoHanded,
  failedSnapshot,
  L3_REASON,
  L3_TO_HOLD,
  PERSON_COMMENT,
  ROUND_ONE,
  SECURITY_REASON,
  UPSTREAM_REASON,
  VERIFY_OUTPUT,
} from './__fixtures__/failedList';
import { GATE_ID, gateSnapshot, OBLIGATION } from './__fixtures__/gateCycle';
import { GateCycleView } from './GateCycleView';
import { gatesWithCycles } from './gateCycleModel';

afterEach(cleanup);

function renderCycle(snap: CrSnapshot, cycle: number) {
  render(
    <GateCycleView
      snapshot={snap}
      gates={gatesWithCycles(snap)}
      pick={{ gateKey: GATE_ID, cycle }}
      onPick={vi.fn()}
      onSelect={vi.fn()}
      onSelectMember={vi.fn()}
    />,
  );
}

function entries(source: string): HTMLElement[] {
  return screen.getAllByTestId('gate-failed-entry').filter((e) => e.dataset['source'] === source);
}

describe('GateCycleView — the failed list', () => {
  it('shows a blocked planned step with its exact base delivery and declared file scope', () => {
    const plan = {
      source: 'plan',
      phaseId: 'P-payment',
      stepId: 'S2',
      deliveryRecordId: 'developer-base',
      reason: 'The payment handler remains unwritten.',
      files: ['src/payment.ts'],
    };
    const snap = failedSnapshot();
    snap.crActivityRecords = snap.crActivityRecords.map((record) =>
      record.id === designTwoHanded.id
        ? {
            ...record,
            outputData: { ...record.outputData, reviseFailedList: [...ROUND_ONE, plan] },
          }
        : record,
    );
    renderCycle(snap, 1);
    const [entry] = entries('plan');
    expect(entry?.textContent).toContain('planned step');
    expect(entry?.textContent).toContain('P-payment.S2');
    expect(entry?.textContent).toContain('developer-base');
    expect(entry?.textContent).toContain('src/payment.ts');
    expect(entry?.textContent).toContain('Complete this planned step');
  });

  it('lists every entry of a rejected cycle, each drawn by its source', () => {
    renderCycle(failedSnapshot(), 1);
    const section = screen.getByTestId('gate-failed-list');
    expect(section.dataset['from']).toBe('revise_record');
    expect(within(section).getByTestId('gate-failed-list-count').textContent).toBe(
      '5 entries handed to the next doer',
    );

    const disputes = entries('reviewer');
    expect(disputes).toHaveLength(3);
    const [l3, security, upstream] = disputes;
    expect(within(l3 ?? section).getByTestId('failed-obligation').textContent).toBe(
      `Solution Architect · ${OBLIGATION}`,
    );
    expect(within(l3 ?? section).getByTestId('failed-reason').textContent).toBe(L3_REASON);
    expect(within(l3 ?? section).getByTestId('failed-to-hold').textContent).toBe(
      `To hold: ${L3_TO_HOLD}`,
    );
    expect(security?.textContent).toContain(SECURITY_REASON);
    expect(upstream?.textContent).toContain('plan.migration#1');
    expect(upstream?.textContent).toContain(UPSTREAM_REASON);

    const [verifier] = entries('verifier');
    const output = within(verifier ?? section).getByTestId('failed-output');
    expect(output.hasAttribute('open')).toBe(false);
    expect(output.textContent).toContain(VERIFY_OUTPUT);
    expect(within(verifier ?? section).getByTestId('failed-files').textContent).toBe(
      'src/harness.spec.ts',
    );

    const [person] = entries('person');
    expect(within(person ?? section).getByTestId('failed-comment').textContent).toBe(
      PERSON_COMMENT,
    );
  });

  it('names each dispute’s rule by its title beside the obligation id', () => {
    renderCycle(failedSnapshot(), 1);
    const [l3, security, upstream] = entries('reviewer');
    // The id line stays as it was; the title sits beside it, split from the doer's ledger.
    expect(within(l3 ?? document.body).getByTestId('failed-obligation').textContent).toBe(
      `Solution Architect · ${OBLIGATION}`,
    );
    expect(within(l3 ?? document.body).getByTestId('failed-obligation-title').textContent).toBe(
      'A harness adds no compose service',
    );
    expect(
      within(security ?? document.body).getByTestId('failed-obligation-title').textContent,
    ).toBe('A harness adds no compose service');
    // No record of the release planner carries a ledger: the id alone.
    expect(within(upstream ?? document.body).queryByTestId('failed-obligation-title')).toBeNull();
  });

  it('says when it shows only the reviewers’ own disputes, before the revise record', () => {
    renderCycle(failedSnapshot(false), 1);
    const section = screen.getByTestId('gate-failed-list');
    expect(section.dataset['from']).toBe('reviewers');
    expect(screen.getAllByTestId('gate-failed-entry')).toHaveLength(3);
  });

  it('shows nothing for an approved cycle', () => {
    renderCycle(failedSnapshot(), 2);
    expect(screen.queryByTestId('gate-failed-list')).toBeNull();
  });

  it('shows nothing for a cycle from before the failed list', () => {
    renderCycle(gateSnapshot(), 1);
    expect(screen.getByTestId('gate-cycle-decision').textContent).toBe('revise');
    expect(screen.queryByTestId('gate-failed-list')).toBeNull();
  });
});
