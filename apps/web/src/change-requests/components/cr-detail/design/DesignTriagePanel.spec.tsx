// @vitest-environment jsdom
// The design triage's three agent lists — the depth verdict's `reason`, a
// scope proposal's `reason` and the restated request — as the card draws
// them: the summary (the first entry) as the line, the rest folded
// (_plans/reason-lists-headline-first.md). Payloads are plain objects, the
// shape `submit_design_triage` stores.

import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { expectFolded } from '../../../../shared/lib/__fixtures__/brief';
import { record } from '../../../../shared/lib/__fixtures__/snapshot';

import { DesignTriagePanel } from './DesignTriagePanel';

function payload(over: Record<string, unknown> = {}) {
  return {
    request: { restated: ['Add rate limiting to the public API.'] },
    verdict: {
      depth: 'full',
      confidence: 'high',
      reason: ['A stored shape moves: the quota table gains a column.'],
    },
    rigor: { readings: [], judgedWithoutDeclaredClass: false },
    questions: { forRequester: [], forDesign: [] },
    ...over,
  };
}

function panel(outputData: Record<string, unknown> | null) {
  return <DesignTriagePanel record={record({ activityType: 'design_triage', outputData })} />;
}

afterEach(cleanup);

describe('DesignTriagePanel', () => {
  it('says nothing was produced when there is no payload', () => {
    render(panel(null));
    expect(screen.queryByTestId('design-triage-panel')).toBeNull();
    expect(screen.getByText(/hasn.t produced one/)).toBeTruthy();
  });

  it('shows the depth and confidence chips', () => {
    render(panel({ payload: payload() }));
    expect(screen.getByText('full design')).toBeTruthy();
    expect(screen.getByText('high confidence')).toBeTruthy();
  });

  it('draws a one-fact verdict reason as a muted line', () => {
    render(panel({ payload: payload() }));
    const root = screen.getByTestId('design-triage-panel');
    const reason = within(root).getByText('A stored shape moves: the quota table gains a column.');
    expect(reason.className).toContain('text-muted-foreground');
  });

  it('draws a two-fact verdict reason as its summary, the other fact folded', () => {
    render(
      panel({
        payload: payload({
          verdict: {
            depth: 'full',
            confidence: 'medium',
            reason: ['A stored shape moves.', 'Two approaches are viable.'],
          },
        }),
      }),
    );
    const root = screen.getByTestId('design-triage-panel');
    const brief = expectFolded('A stored shape moves.', ['Two approaches are viable.'], root);
    expect(brief.className).toContain('text-muted-foreground');
  });

  it('draws a scope proposal’s reason under its verb, summary first, the rest folded', () => {
    render(
      panel({
        payload: payload({
          scopeProposal: {
            verb: 'defer',
            untilEvent: 'the billing rewrite lands',
            reason: ['The quota table is being replaced.', 'Building on it now is wasted work.'],
          },
        }),
      }),
    );
    expect(screen.getByText('Proposed: defer')).toBeTruthy();
    expectFolded('The quota table is being replaced.', ['Building on it now is wasted work.']);
  });

  it('folds the restated request, its summary first inside the fold, the rest behind Details', () => {
    const { container } = render(
      panel({
        payload: payload({
          request: { restated: ['Rate-limit the public API.', 'Per tenant, not per caller.'] },
        }),
      }),
    );
    const fold = [...container.querySelectorAll('details')].find((d) =>
      d.querySelector('summary')?.textContent.includes('What it understood the request to be'),
    );
    if (fold === undefined) throw new Error('no restated-request fold');
    expect(fold.hasAttribute('open')).toBe(false);
    expectFolded('Rate-limit the public API.', ['Per tenant, not per caller.'], fold);
  });
});
