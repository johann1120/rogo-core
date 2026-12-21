import type { CrStatus, WorkItemStatus } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import type {
  TicketChangeRequest,
  TicketWorkStatus,
} from '../../../src/product/core/ports/TicketWork.port.js';
import { developmentStatusOf } from '../../../src/product/core/tickets/development-status.js';

function cr(status: CrStatus, over: Partial<TicketChangeRequest> = {}): TicketChangeRequest {
  return { status, stage: null, waitingForYou: false, prUrl: null, ...over };
}

function work(
  status: WorkItemStatus,
  changeRequests: readonly TicketChangeRequest[] = [],
): TicketWorkStatus {
  return {
    workItem: { id: 'wi-1', displayNumber: 'BUG-1', status, link: 'http://web.test/wi' },
    changeRequests,
  };
}

const PR = 'https://github.com/acme/portal/pull/7';

describe('developmentStatusOf', () => {
  it('a work item nobody started, with no change request, is Queued', () => {
    expect(developmentStatusOf(work('todo'))).toBe('Queued');
  });

  it('in-progress work with no change request yet is Designing', () => {
    expect(developmentStatusOf(work('in_progress'))).toBe('Designing');
  });

  it('a draft change request waiting its turn is Queued', () => {
    expect(developmentStatusOf(work('in_progress', [cr('draft')]))).toBe('Queued');
  });

  it.each<[CrStatus, TicketChangeRequest['stage']]>([
    ['requirements', null],
    ['design', 'architect'],
    ['design_review', 'architect'],
    ['design', 'design'],
    ['planning', 'design'],
    ['plan_review', 'design'],
  ])('the design and plan stages are Designing (%s at %s)', (status, stage) => {
    expect(developmentStatusOf(work('in_progress', [cr(status, { stage })]))).toBe('Designing');
  });

  it('implementation is Building, by its status or by its stage', () => {
    expect(
      developmentStatusOf(work('in_progress', [cr('implementation', { stage: 'code' })])),
    ).toBe('Building');
    expect(developmentStatusOf(work('in_progress', [cr('implementation')]))).toBe('Building');
    expect(developmentStatusOf(work('todo', [cr('planning', { stage: 'code' })]))).toBe('Building');
  });

  it('the final review and an open pull request are In review', () => {
    expect(developmentStatusOf(work('in_progress', [cr('final_review', { stage: 'code' })]))).toBe(
      'In review',
    );
    expect(
      developmentStatusOf(
        work('in_progress', [cr('implementation', { stage: 'code', prUrl: PR })]),
      ),
    ).toBe('In review');
  });

  it.each<[CrStatus, boolean]>([
    ['implementation', true],
    ['design_review', true],
    ['blocked', false],
    ['stepped_in', false],
    ['paused', false],
  ])('a change request a person has to act on is Waiting on someone (%s)', (status, waiting) => {
    expect(
      developmentStatusOf(
        work('in_progress', [cr(status, { stage: 'code', waitingForYou: waiting, prUrl: PR })]),
      ),
    ).toBe('Waiting on someone');
  });

  it('a terminal work item wins over whatever its change requests say', () => {
    const busy = [cr('implementation', { stage: 'code', waitingForYou: true }), cr('draft')];
    expect(developmentStatusOf(work('done', busy))).toBe('Done');
    expect(developmentStatusOf(work('canceled', busy))).toBe('Canceled');
    expect(developmentStatusOf(work('done'))).toBe('Done');
  });

  it('mixed change requests: waiting first, then the least advanced one in flight', () => {
    const design = cr('design', { stage: 'architect' });
    const build = cr('implementation', { stage: 'code' });
    const review = cr('final_review', { stage: 'code', prUrl: PR });
    const waiting = cr('blocked');
    const draft = cr('draft');
    const done = cr('completed', { prUrl: PR });
    expect(developmentStatusOf(work('in_progress', [review, build, design, waiting]))).toBe(
      'Waiting on someone',
    );
    expect(developmentStatusOf(work('in_progress', [review, build, design, done]))).toBe(
      'Designing',
    );
    expect(developmentStatusOf(work('in_progress', [review, build, draft, done]))).toBe('Building');
    expect(developmentStatusOf(work('in_progress', [review, draft, done]))).toBe('In review');
    expect(developmentStatusOf(work('in_progress', [draft, done]))).toBe('Queued');
  });

  it('every change request landed and the work item still open is In review', () => {
    expect(developmentStatusOf(work('in_progress', [cr('completed', { prUrl: PR })]))).toBe(
      'In review',
    );
  });

  it('failed and cancelled change requests count for nothing', () => {
    const gone = [cr('failed', { stage: 'code', prUrl: PR }), cr('cancelled')];
    expect(developmentStatusOf(work('todo', gone))).toBe('Queued');
    expect(developmentStatusOf(work('in_progress', gone))).toBe('Designing');
    expect(developmentStatusOf(work('in_progress', [...gone, cr('implementation')]))).toBe(
      'Building',
    );
  });
});
