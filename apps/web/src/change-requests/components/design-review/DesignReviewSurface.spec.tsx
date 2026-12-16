// @vitest-environment jsdom
// The design review's header opens the high-level design of the revision under
// review in one click (_plans/high-level-design/plan.md, 8.1), from the
// `highLevelDesign` the state route picks; a design without one has no button.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { designPayload } from '@/change-requests/components/high-level-design/__fixtures__/high-level-design';

import { DesignReviewSurface, redoStepWords } from './DesignReviewSurface';
import { initialReviewState } from './reviewReducer';
import type { DesignReviewStatePayload, HighLevelDesignSource } from './reviewTypes';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('@/dispatch/components/InputsCheck', () => ({ InputsCheck: () => null }));
vi.mock(
  '@/change-requests/components/high-level-design/HighLevelDesign',
  async () =>
    import('@/change-requests/components/high-level-design/__fixtures__/high-level-design-stub'),
);

const review = vi.hoisted(() => ({ current: null as DesignReviewStatePayload | null }));
vi.mock('./useDesignReview', () => ({
  useDesignReview: () => ({
    state: { ...initialReviewState(), review: review.current },
    loading: false,
    busy: false,
    setDisposition: vi.fn(),
    clearDisposition: vi.fn(),
    answerQuestion: vi.fn(),
    submitVerdict: vi.fn(),
    refresh: vi.fn(),
  }),
}));

// What `highLevelDesignOf` picks from a design payload.
const picked: HighLevelDesignSource = {
  highLevel: designPayload.highLevel,
  components: designPayload.components.map(({ key, name, change }) => ({ key, name, change })),
  goals: designPayload.goals,
  nonGoals: designPayload.nonGoals,
  decisions: designPayload.decisions.map(({ title, decision }) => ({ title, decision })),
  risks: [{ risk: 'Rounding drift', mitigation: 'Cents only' }],
};

function state(highLevelDesign: HighLevelDesignSource | null): DesignReviewStatePayload {
  return {
    revisionId: 2,
    priorRevisionId: 1,
    documents: [],
    sections: [],
    alternatives: [],
    traceability: { rows: [], notAddressed: [], derivedRequirements: [] },
    highLevelDesign,
    mustAnswer: [],
    verdict: null,
  };
}

function surface() {
  return (
    <DesignReviewSurface
      apiUrl="http://api.test"
      accessToken="t"
      crId="cr-1"
      crNumber={7}
      crTitle="Payments"
      ticketId="ticket-1"
    />
  );
}

afterEach(() => {
  cleanup();
});

describe('DesignReviewSurface — high-level design', () => {
  it('opens the revision under review’s high-level design from the header', () => {
    review.current = state(picked);
    render(surface());
    const open = screen.getByRole('button', { name: 'High-level design' });
    expect(open.closest('header')).not.toBeNull();
    fireEvent.click(open);
    const article = screen.getByRole('article', { name: 'High-level design' });
    expect(within(article).getByText(designPayload.highLevel.headline)).toBeTruthy();
    expect(within(article).getByText('P1 Payment recorder in Other')).toBeTruthy();
    expect(screen.getByText('CR-7’s high-level design')).toBeTruthy();
  });

  it('has no button for a design without one', () => {
    review.current = state(null);
    render(surface());
    expect(screen.getByRole('heading', { level: 1, name: 'Payments' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'High-level design' })).toBeNull();
  });
});

// _plans/mvp-rework/10-cr-orchestration.md, step 2: since the design split (07) a judgement names
// one of the two design steps; the page has no step table, so it names them in words.
describe('redoStepWords', () => {
  it('names both design steps, the plan and the implementation; a brief or none, nothing', () => {
    expect(redoStepWords('high_level_design')).toBe('the high-level design');
    expect(redoStepWords('detailed_design')).toBe('the detailed design');
    expect(redoStepWords('plan')).toBe('the plan');
    expect(redoStepWords('implementation')).toBe('the implementation');
    expect(redoStepWords('brief')).toBeNull();
    expect(redoStepWords(null)).toBeNull();
  });
});
