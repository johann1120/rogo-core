// @vitest-environment jsdom
// The change request's high-level design, from its header's More menu
// (_plans/high-level-design/plan.md, 8.1): the latest design the architect
// submitted — finalized or accepted, never a draft, never a panel member's —
// and no menu item for a design without one.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { designPayload } from '@/change-requests/components/high-level-design/__fixtures__/high-level-design';

import { panelMember, record } from '../../../shared/lib/__fixtures__/snapshot';
import type { ActivityRecordRow } from '../../lib/snapshotTypes';
import { latestDesignPayload, useCrHighLevelDesign } from './CrHighLevelDesign';
import { CrMoreActions } from './CrMoreActions';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock(
  '@/change-requests/components/high-level-design/HighLevelDesign',
  async () =>
    import('@/change-requests/components/high-level-design/__fixtures__/high-level-design-stub'),
);

const older = { ...designPayload, highLevel: { ...designPayload.highLevel, headline: 'Older.' } };

function design(id: string, outputData: Record<string, unknown> | null) {
  return record({ id, activityType: 'solution_architect', outputData });
}

afterEach(() => {
  cleanup();
});

describe('latestDesignPayload', () => {
  it('is the last design that carries a payload, finalized or accepted', () => {
    expect(
      latestDesignPayload([
        design('d1', { payload: older }),
        design('d2', { submitted: designPayload }),
      ]),
    ).toBe(designPayload);
  });

  it('keeps the submitted design while a redo runs, and never reads a draft', () => {
    const running = design('d2', { draft: { highLevel: { headline: 'Half written' } } });
    expect(latestDesignPayload([design('d1', { payload: designPayload }), running])).toBe(
      designPayload,
    );
    expect(latestDesignPayload([running])).toBeNull();
  });

  it('reads only the design step, and never a panel member’s run', () => {
    expect(
      latestDesignPayload([
        record({ id: 'r', activityType: 'design_review_l1', outputData: { payload: older } }),
        panelMember('m1', null, {
          activityType: 'solution_architect',
          outputData: { payload: older },
        }),
      ]),
    ).toBeNull();
  });
});

// The header as CrLiveView wires it: the hook's model into the More menu.
function Header({
  records,
  crNumber,
  areaLabel,
}: {
  readonly records: readonly ActivityRecordRow[];
  readonly crNumber: number;
  readonly areaLabel: (id: string) => string;
}) {
  return (
    <CrMoreActions
      crId="cr-1"
      crNumber={crNumber}
      api={{ apiUrl: 'https://api', accessToken: 't' }}
      highLevelDesign={useCrHighLevelDesign(records, areaLabel)}
      redoLabel={null}
      onRedo={undefined}
      restart={null}
      onDeleted={vi.fn()}
    />
  );
}

describe('the header’s High-level design', () => {
  it('opens the latest design’s high-level design, its areas by name', () => {
    render(
      <Header
        records={[design('d1', { payload: designPayload })]}
        crNumber={7}
        areaLabel={(id) => (id === 'billing' ? 'Billing' : id)}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'More ▾' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'High-level design' }));
    const article = screen.getByRole('article', { name: 'High-level design' });
    expect(within(article).getByText(designPayload.highLevel.headline)).toBeTruthy();
    expect(within(article).getByText('P1 Payment recorder in Billing')).toBeTruthy();
    expect(screen.getByText('CR-7’s high-level design')).toBeTruthy();
  });
});
