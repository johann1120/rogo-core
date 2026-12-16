import { describe, expect, it } from 'vitest';

import {
  changeRequest,
  childStep,
  definition,
  record,
  snapshot,
  ticket,
} from '../../shared/lib/__fixtures__/snapshot';
import { surfaceFor } from './surfaceFor';

const reviewTicket = ticket({
  id: 't-review',
  activityType: 'design_review_l1',
  kind: 'human',
  status: 'pending',
});

describe('surfaceFor', () => {
  it('is the design review while the L1 human ticket is open', () => {
    const s = snapshot({
      changeRequest: changeRequest({ status: 'design' }),
      workflowDefinition: definition([]),
      openTickets: [reviewTicket],
    });
    expect(surfaceFor(s)).toBe('design-review');
  });

  // mvp-rework 07 (design split): the detailed design's L1 review opens the same surface; the
  // server reads which design from the ticket's activity.
  it('is the design review while a detailed design review L1 human ticket is open', () => {
    const s = snapshot({
      changeRequest: changeRequest({ status: 'design_review' }),
      workflowDefinition: definition([]),
      openTickets: [ticket({ ...reviewTicket, activityType: 'detailed_design_review_l1' })],
    });
    expect(surfaceFor(s)).toBe('design-review');
  });

  it('is the pipeline for a higher level’s review ticket', () => {
    const s = snapshot({
      changeRequest: changeRequest({ status: 'design_review' }),
      workflowDefinition: definition([]),
      openTickets: [ticket({ ...reviewTicket, activityType: 'detailed_design_review_l3' })],
    });
    expect(surfaceFor(s)).toBe('pipeline');
  });

  it('is the pipeline when no review is open', () => {
    const s = snapshot({
      changeRequest: changeRequest({ status: 'design' }),
      workflowDefinition: definition([]),
    });
    expect(surfaceFor(s)).toBe('pipeline');
  });

  it('is the pipeline when the review ticket is not a pending human one', () => {
    const s = snapshot({
      changeRequest: changeRequest({ status: 'design' }),
      workflowDefinition: definition([]),
      openTickets: [ticket({ ...reviewTicket, kind: 'user_session' })],
    });
    expect(surfaceFor(s)).toBe('pipeline');
  });

  // A CR made before stage 2's chunk 4c carries an intake step in its frozen
  // definition. The intake is no surface any more, so even a draft of one
  // lands on the pipeline.
  it('is the pipeline for a CR whose definition still has the old intake step', () => {
    const s = snapshot({
      changeRequest: changeRequest({ status: 'draft' }),
      workflowDefinition: definition([childStep({ config: { workflowKind: 'request_intake' } })]),
      crActivityRecords: [record({ activityType: 'request_intake', outputData: null })],
    });
    expect(surfaceFor(s)).toBe('pipeline');
  });
});
