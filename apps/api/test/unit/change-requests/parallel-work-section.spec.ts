import { describe, expect, it } from 'vitest';
import {
  renderParallelWork,
  withParallelWork,
} from '../../../src/change-requests/core/pipeline/parallel-work-section.js';
import type { ParallelWork } from '../../../src/change-requests/core/ports/ParallelWork.port.js';

// The value, or a failed spec when it is absent.
function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}

const work: ParallelWork[] = [
  {
    changeRequestId: 'cr16',
    displayNumber: 'CR-16',
    title: 'Payment capture',
    degree: 3,
    reason: 'Shares the capture contract',
    changes: 'Capture payments with receipts.',
    files: ['payments/capture.ts'],
    prUrl: 'https://example.test/pull/16',
  },
];

describe('parallel work in design requirements', () => {
  it('renders what overlaps, its files, PR and the score reason', () => {
    expect(renderParallelWork(work)).toContain('CR-16: Payment capture');
    expect(renderParallelWork(work)).toContain('`payments/capture.ts`');
    expect(renderParallelWork(work)).toContain('https://example.test/pull/16');
    expect(renderParallelWork(work)).toContain('Shares the capture contract');
  });
  it('shows unknown overlap explicitly without inventing a degree', () => {
    const content = renderParallelWork([
      {
        ...must(work[0]),
        degree: null,
        status: 'pending',
        reason: 'Overlap is not yet known; avoid assuming this work is disjoint.',
      },
    ]);
    expect(content).toContain('Overlap pending: Overlap is not yet known');
    expect(content).not.toContain('Overlap degree');
  });
  it('refreshes only its own section, retaining the brief and carried work', () => {
    const brief =
      '# Requirements\n\nKeep receipts.\n\n## Before you begin: what this comes after\n\nCR-9 landed.\n';
    const first = withParallelWork(brief, work);
    expect(withParallelWork(first, work)).toBe(first);
    expect(withParallelWork(first, [])).toBe(brief.trimEnd());
    expect(withParallelWork(first, [{ ...must(work[0]), title: 'New design' }])).toContain(
      'New design',
    );
    expect(withParallelWork(first, [{ ...must(work[0]), title: 'New design' }])).not.toContain(
      'Payment capture',
    );
  });
});
