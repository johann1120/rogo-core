// @vitest-environment jsdom
// An Epic's plan: each of the analyst's lists — `goals`, every `quality`
// list, `rollout` — shows its summary (the first entry) as the line with the
// rest folded (_plans/reason-lists-headline-first.md). A plain plan object;
// `part` is a bare region so each part can be found by its title.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  epicHighLevel,
  proposalEpicPlan,
} from '@/change-requests/components/high-level-design/__fixtures__/high-level-design';
import { expectFolded } from '@/shared/lib/__fixtures__/brief';

import { EpicPlanView, type EpicPlanViewProps } from './EpicPlanView';
import { type AreaLabelOf, areaLabelOf, rawAreaLabel } from './intake-areas';

afterEach(cleanup);

vi.mock(
  '@/change-requests/components/high-level-design/HighLevelDesign',
  async () =>
    import('@/change-requests/components/high-level-design/__fixtures__/high-level-design-stub'),
);

const plan: EpicPlanViewProps['plan'] = {
  goals: ['Refunds settle in minor units.', 'Every refund keeps its audit trail.'],
  nonGoals: ['Partial refunds.'],
  quality: {
    security: ['Only finance can refund.', 'Every refund is signed.'],
    operations: ['A failed refund retries once.'],
    cost: ['No new service.'],
  },
  rollout: ['Ship behind a flag.', 'Backfill old refunds.'],
  components: [
    {
      key: 'K1',
      name: 'Refund writer',
      role: 'Writes refunds.',
      repositoryId: 'repo-1',
      functionalAreaId: 'refunds',
      change: 'new',
      implementedBy: ['C1'],
    },
  ],
};

function part(_anchor: string, title: string, body: ReactNode) {
  return (
    <section key={title} aria-label={title}>
      {body}
    </section>
  );
}

function view(areaLabel: AreaLabelOf = rawAreaLabel) {
  render(
    <EpicPlanView
      plan={plan}
      workItemRef="E-7"
      part={part}
      repositoryName={(id) => id}
      areaLabel={areaLabel}
      titleOf={(key) => key}
    />,
  );
}

describe('EpicPlanView — the analyst’s lists', () => {
  it('draws two goals as the summary with the other folded; non-goals stay a plain list', () => {
    view();
    const goals = screen.getByRole('region', { name: 'Goals and non-goals' });
    expectFolded('Refunds settle in minor units.', ['Every refund keeps its audit trail.'], goals);
    expect(within(goals).getByText('Partial refunds.').closest('details')).toBeNull();
  });

  it('draws each quality list as its summary, the rest folded', () => {
    view();
    const quality = screen.getByRole('region', { name: 'Quality' });
    expectFolded('Only finance can refund.', ['Every refund is signed.'], quality);
    expect(within(quality).getByText('A failed refund retries once.').dataset['slot']).toBe(
      'brief',
    );
  });

  it('draws two rollout facts as the summary with the other folded', () => {
    view();
    const rollout = screen.getByRole('region', { name: 'Rollout and migration' });
    expectFolded('Ship behind a flag.', ['Backfill old refunds.'], rollout);
  });
});

function fa(id: string, name: string, parent: string | null, depth: number) {
  return {
    id,
    name,
    purpose: '',
    features: [],
    dirs: [],
    parent,
    depth,
    crossCutting: false,
    formerly: [],
  };
}

// functional-area-hierarchy 4.5: a component's functional area by its path in the code map.
describe('EpicPlanView — a component’s functional area', () => {
  it('names it by its path, the id and repository on hover', () => {
    view(
      areaLabelOf([
        {
          repositoryId: 'repo-1',
          repositoryName: 'ledgerly-api',
          hasCodeMap: true,
          areas: [fa('payments', 'Payments', null, 0), fa('refunds', 'Refunds', 'payments', 1)],
          warnings: [],
          refreshedAt: '2026-10-10T00:00:00.000Z',
        },
      ]),
    );
    const components = screen.getByRole('region', { name: 'Components' });
    const where = within(components).getByText('repo-1 › Payments › Refunds');
    expect(where.title).toContain('(refunds) in ledgerly-api');
  });

  it('keeps the id while the code map is not there', () => {
    view();
    const components = screen.getByRole('region', { name: 'Components' });
    expect(within(components).getByText('repo-1 › refunds')).toBeTruthy();
  });
});

// Decision 1.8 (functional-area-hierarchy): approving an Epic starts nothing — its change requests
// stay drafts that the Dispatcher or a person starts. Pin flipped from "Design starts on approval."
describe('EpicPlanView — the implementation plan', () => {
  it('says approving starts nothing for the first wave, and that a later one waits for it', () => {
    render(
      <EpicPlanView
        plan={{
          ...plan,
          waves: [
            { changeRequests: ['C1'], why: 'The writer first.' },
            { changeRequests: ['C2'], why: 'Then the screen.' },
          ],
        }}
        workItemRef="E-7"
        part={part}
        repositoryName={(id) => id}
        areaLabel={rawAreaLabel}
        titleOf={(key) => key}
      />,
    );
    const waves = screen.getByRole('region', { name: 'Implementation plan' });
    const [first, second] = within(waves).getAllByRole('listitem');
    expect(first?.textContent).toContain(
      'The writer first. Approving starts nothing: these stay drafts until the Dispatcher or a person starts them.',
    );
    expect(first?.textContent).not.toContain('Design starts on approval');
    expect(second?.textContent).toContain('Then the screen. Waits for the wave before to merge.');
  });
});

// high-level-design 8.3: the plan's high-level design heads it, as the part `plan.highLevel`.
describe('EpicPlanView — the high-level design', () => {
  const withHld = proposalEpicPlan as unknown as EpicPlanViewProps['plan'];

  function anchored(over: Partial<EpicPlanViewProps> = {}) {
    const anchors: string[] = [];
    render(
      <EpicPlanView
        plan={withHld}
        workItemRef="E-7"
        part={(anchor, title, body) => {
          anchors.push(anchor);
          return part(anchor, title, body);
        }}
        repositoryName={(id) => id}
        areaLabel={rawAreaLabel}
        titleOf={(key) => `Title ${key}`}
        {...over}
      />,
    );
    return anchors;
  }

  it('is the first part, with its headline, and opens in one click; waves named by title', () => {
    const anchors = anchored();
    expect(anchors[0]).toBe('plan.highLevel');
    const hld = screen.getByRole('region', { name: 'High-level design' });
    expect(within(hld).getByText(epicHighLevel.headline)).toBeTruthy();
    fireEvent.click(within(hld).getByRole('button', { name: 'High-level design' }));
    const members = within(screen.getByRole('article', { name: 'High-level design' })).getByRole(
      'list',
      { name: 'Wave members' },
    );
    expect(
      within(members)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['C1: Title C1', 'C2: Title C2']);
    expect(screen.getByText('E-7’s high-level design')).toBeTruthy();
  });

  it('is not there for a plan without one, or where the caller shows it already', () => {
    expect(anchored({ plan })).not.toContain('plan.highLevel');
    cleanup();
    expect(anchored({ withHighLevel: false })).not.toContain('plan.highLevel');
    expect(screen.queryByRole('button', { name: 'High-level design' })).toBeNull();
  });
});
