// @vitest-environment jsdom
// Planning triage's payload has to be READABLE on the card — the step parks a
// "mark done" ticket in front of an owner, and a verdict button with nothing
// above it to judge is the bug this panel exists to fix.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { expectFolded } from '../../../../shared/lib/__fixtures__/brief';
import { record } from '../../../../shared/lib/__fixtures__/snapshot';

import { PlanningTriagePanel } from './PlanningTriagePanel';

const payload = {
  request: { restated: ['Add rate limiting to the public API.'] },
  designWasSkipped: false,
  phases: [
    {
      id: 'P1',
      goal: 'Token bucket behind one middleware',
      satisfies: ['R-1'],
      after: [],
      riskiestPart: 'Redis round-trip on every request',
      beyondCode: ['redis config'],
      revisitsRisks: ['RISK-2'],
      addressesConditions: [],
    },
    {
      id: 'P2',
      goal: 'Per-tenant quotas',
      satisfies: ['R-2'],
      after: [{ phaseId: 'P1', why: 'needs the middleware' }],
      beyondCode: [],
      revisitsRisks: [],
      addressesConditions: [],
    },
  ],
  thinnestSlice: { phaseId: 'P1', why: ['one endpoint end to end, riskiest part first'] },
  carriedQuestions: [
    { question: 'What limit for anonymous callers?', owner: 'requester', blocking: true },
    { question: 'Do we log throttled calls?', owner: 'operator', blocking: false },
  ],
};

function panel(outputData: Record<string, unknown> | null) {
  return <PlanningTriagePanel record={record({ activityType: 'planning_triage', outputData })} />;
}

describe('PlanningTriagePanel', () => {
  afterEach(cleanup);

  it('says nothing was produced when there is no payload', () => {
    render(panel(null));
    expect(screen.queryByTestId('planning-triage-panel')).toBeNull();
    expect(screen.getByText(/hasn.t produced one/)).toBeTruthy();
  });

  it('shows the phases, the thinnest slice and its why', () => {
    render(panel({ payload }));
    expect(screen.getByText('2 phases')).toBeTruthy();
    expect(screen.getByText('P1 ships first')).toBeTruthy();
    expect(screen.getByText('Token bucket behind one middleware')).toBeTruthy();
    expect(screen.getByText('Per-tenant quotas')).toBeTruthy();
    expect(screen.getByText(/one endpoint end to end/)).toBeTruthy();
    expect(screen.getByText('P1 (needs the middleware)')).toBeTruthy();
  });

  it('surfaces blocking carried questions and folds the rest', () => {
    render(panel({ payload }));
    expect(screen.getByText('Blocking questions for you (1)')).toBeTruthy();
    expect(screen.getByText('What limit for anonymous callers?')).toBeTruthy();
    expect(screen.getByText('Other carried questions (1)')).toBeTruthy();
  });

  it('names the uncovered requirements the contract computed', () => {
    render(panel({ payload, uncoveredRequirementIds: ['R-7'] }));
    expect(screen.getByText('R-7')).toBeTruthy();
    expect(screen.queryByText('Nothing left over.')).toBeNull();
  });

  it('shows a blocking-questions warning chip when a carried question blocks', () => {
    render(panel({ payload }));
    expect(screen.getByText('⚠ 1 blocking question')).toBeTruthy();
  });

  it('hides the blocking-questions chip when nothing blocks', () => {
    const noBlockers = { ...payload, carriedQuestions: [payload.carriedQuestions[1]] };
    render(panel({ payload: noBlockers }));
    expect(screen.queryByText(/blocking question/)).toBeNull();
  });

  it('shows a requirements-uncovered warning chip when the contract found some', () => {
    render(panel({ payload, uncoveredRequirementIds: ['R-7'] }));
    expect(screen.getByText('⚠ 1 requirement uncovered')).toBeTruthy();
  });

  it('hides the requirements-uncovered chip when nothing is uncovered', () => {
    render(panel({ payload }));
    expect(screen.queryByText(/requirements? uncovered/)).toBeNull();
  });

  it('draws a two-fact thinnest-slice why as its summary under the line, the rest folded', () => {
    const twoFacts = {
      ...payload,
      thinnestSlice: { phaseId: 'P1', why: ['One endpoint end to end.', 'Riskiest part first.'] },
    };
    render(panel({ payload: twoFacts }));
    expect(screen.getByText('P1 is the thinnest end-to-end slice')).toBeTruthy();
    const why = expectFolded('One endpoint end to end.', ['Riskiest part first.']);
    expect(why.parentElement?.closest('details')).toBeNull();
  });

  it('folds a two-fact restated request, its summary first inside the fold, the rest behind Details', () => {
    const twoFacts = {
      ...payload,
      request: { restated: ['Rate-limit the public API.', 'Per tenant, not per caller.'] },
    };
    render(panel({ payload: twoFacts }));
    const restated = expectFolded('Rate-limit the public API.', ['Per tenant, not per caller.']);
    expect(restated.parentElement?.closest('details')?.querySelector('summary')?.textContent).toBe(
      'What it understood the request to be',
    );
  });

  it('reads a submitted-but-unfinalized payload, and says so', () => {
    render(panel({ submitted: payload }));
    expect(screen.getByTestId('planning-triage-panel')).toBeTruthy();
    expect(screen.getByText(/not finalized/)).toBeTruthy();
  });
});
