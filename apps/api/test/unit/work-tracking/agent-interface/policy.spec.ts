// The work tracking agent interface's policy (_plans/work-tracking-agent-interface.md, 3.1): only
// `mark_done` acts alone, and only on a work item ready to close whose change requests all
// completed and whose "Done when" lines are all covered; every other case of every tool needs a
// person's approval — a Request whose first change request failed and whose replacement completed
// included.

import type { CrStatus } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  type ChangeRequestFacts,
  WORK_ACT_TOOL_NAMES,
  type WorkItemFacts,
} from '../../../../src/work-tracking/core/agent-interface/facts.js';
import { workPolicyOf } from '../../../../src/work-tracking/features/agent-interface/policy.js';

let next = 0;

function cr(status: CrStatus, covers: string[] = []): ChangeRequestFacts {
  next += 1;
  return {
    id: `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`,
    displayNumber: `CR-${String(next)}`,
    title: `Change ${String(next)}`,
    repositoryId: 'repo',
    repositoryName: 'repo',
    status,
    state: null,
    dispatcherPause: null,
    started: status !== 'draft',
    updatedAt: '2026-10-01T00:00:00.000Z',
    completedAt: status === 'completed' ? '2026-10-01T00:00:00.000Z' : null,
    prUrl: null,
    position: next,
    wave: null,
    covers: covers.map((text, index) => ({ id: `DW${String(index + 1)}`, text })),
    after: [],
    readiness: { kind: 'ready', since: '2026-10-01T00:00:00.000Z' },
    predecessors: [],
    planVersion: null,
    planMoved: [],
  };
}

// A Request, In Progress, ready to close: one completed change request covering its one line.
function facts(overrides: Partial<WorkItemFacts> = {}): WorkItemFacts {
  return {
    id: '00000000-0000-4000-8000-0000000000aa',
    customerId: '00000000-0000-4000-8000-0000000000bb',
    kind: 'request',
    number: 7,
    displayNumber: 'RQ-7',
    title: 'Reopen a closed change request',
    status: 'in_progress',
    cancelReason: null,
    updatedAt: '2026-10-01T00:00:00.000Z',
    reopenedAt: null,
    changeRequests: [cr('completed', ['It reopens'])],
    danglingChangeRequestIds: [],
    doneWhen: [{ id: 'DW1', text: 'It reopens' }],
    uncovered: [],
    readyToClose: true,
    planVersion: null,
    lastMovement: '2026-10-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('the work tracking policy', () => {
  describe('mark_done', () => {
    it('acts alone when ready to close, every change request completed, every line covered', () => {
      const verdict = workPolicyOf('mark_done', facts());
      expect(verdict).toEqual({ decision: 'alone', reason: expect.stringContaining('RQ-7') });
    });

    it('acts alone on an Epic whose change requests all completed and cover every line', () => {
      const verdict = workPolicyOf(
        'mark_done',
        facts({
          kind: 'epic',
          displayNumber: 'E-7',
          changeRequests: [cr('completed', ['A']), cr('completed', ['B'])],
          doneWhen: [
            { id: 'DW1', text: 'A' },
            { id: 'DW2', text: 'B' },
          ],
        }),
      );
      expect(verdict.decision).toBe('alone');
    });

    it('needs approval when it is not ready to close', () => {
      for (const changed of [
        facts({ readyToClose: false }),
        facts({ readyToClose: false, status: 'done' }),
        facts({ readyToClose: false, changeRequests: [] }),
        facts({ readyToClose: false, changeRequests: [cr('implementation')] }),
      ]) {
        const verdict = workPolicyOf('mark_done', changed);
        expect(verdict.decision).toBe('approval');
        expect(verdict.reason).toMatch(/not ready to close/);
      }
    });

    it('needs approval when a change request failed or was cancelled', () => {
      for (const status of ['failed', 'cancelled'] as const) {
        const verdict = workPolicyOf(
          'mark_done',
          facts({ changeRequests: [cr('completed', ['It reopens']), cr(status)] }),
        );
        expect(verdict.decision).toBe('approval');
        expect(verdict.reason).toContain(status);
      }
    });

    it('needs approval for a Request whose first change request failed and whose replacement completed', () => {
      const verdict = workPolicyOf(
        'mark_done',
        facts({ changeRequests: [cr('failed'), cr('completed', ['It reopens'])] }),
      );
      expect(verdict.decision).toBe('approval');
    });

    it('needs approval when a "Done when" line is uncovered', () => {
      const verdict = workPolicyOf(
        'mark_done',
        facts({
          doneWhen: [
            { id: 'DW1', text: 'It reopens' },
            { id: 'DW2', text: 'It says who' },
          ],
          uncovered: [{ id: 'DW2', text: 'It says who' }],
        }),
      );
      expect(verdict).toEqual({
        decision: 'approval',
        reason: expect.stringContaining('1 “Done when” line'),
      });
    });
  });

  it('every other tool needs approval, whatever the facts', () => {
    const closable = facts();
    expect(workPolicyOf('mark_done', closable).decision).toBe('alone');
    for (const tool of WORK_ACT_TOOL_NAMES.filter((name) => name !== 'mark_done')) {
      for (const f of [closable, facts({ readyToClose: false, changeRequests: [] })]) {
        const verdict = workPolicyOf(tool, f);
        expect(verdict.decision, tool).toBe('approval');
        expect(verdict.reason, tool).toMatch(/always needs approval/);
      }
    }
  });

  it('is pure: the same facts give the same decision', () => {
    const f = facts();
    expect(workPolicyOf('mark_done', f)).toEqual(workPolicyOf('mark_done', f));
  });
});
