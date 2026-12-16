// @vitest-environment jsdom
// The review summary's coverage line (_plans/mvp-rework/07-design-split.md, 7.8): a high-level
// design's verification is the detailed design's, and the card says where to read it.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { ReviewSummaryCard } from './ReviewSummaryCard';
import type { Traceability } from './reviewTypes';

afterEach(cleanup);

const TRACEABILITY: Traceability = {
  rows: [{ requirementId: 'R1', components: ['Entry point'], verification: [] }],
  notAddressed: [],
  derivedRequirements: [],
};

function renderCard(traceability: Traceability) {
  render(
    <ReviewSummaryCard
      sections={[]}
      revisionId={1}
      priorRevisionId={null}
      reviewable={[]}
      traceability={traceability}
    />,
  );
}

describe('ReviewSummaryCard — coverage', () => {
  it('says where a high-level design’s verification is', () => {
    renderCard({ ...TRACEABILITY, verificationIn: 'detailed-design.md#Verification' });
    expect(screen.getByTestId('verification-in').textContent).toContain(
      'in detailed-design.md#Verification',
    );
  });

  it('says nothing of it for a whole design', () => {
    renderCard(TRACEABILITY);
    expect(screen.queryByTestId('verification-in')).toBeNull();
    expect(screen.getByTestId('coverage').textContent).toContain('1/1');
  });
});
