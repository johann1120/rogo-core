// `explain_cr` says how fresh it is (_plans/cr-assist-tool-limits.md, Phase 4): the projection's
// `(generation, seq)` beside the live workflow's `getState`, read under a timeout; what `says`
// adds. On FakeWorkflowEngine: equal; behind on the same generation; a generation mismatch each
// way; a timeout; an error; a draft and a closed workflow.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type Freshness,
  freshnessOf,
  freshnessSentences,
  type WorkflowStatusResult,
} from '../../../src/change-requests/features/control.js';
import { FakeWorkflowEngine } from '../../../src/shared/core/ports/__fakes__/FakeWorkflowEngine.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import {
  getWorkflowEngine,
  registerWorkflowEngine,
  resetWorkflowEngine,
} from '../../../src/shared/core/ports/WorkflowEngine.port.js';

const CR = 'cr-fresh-1';
const WORKFLOW = `cr-${CR}`;
const AT = '2026-11-05T12:00:00.000Z';

let store: InMemoryStore;

beforeEach(() => {
  store = createInMemoryStore();
  registerWorkflowEngine(new FakeWorkflowEngine(store));
});

afterEach(() => {
  resetWorkflowEngine();
  vi.restoreAllMocks();
});

// The projection's status as `workflowStatus` returns it, at `(generation, seq)`.
function status(
  generation: number,
  seq: number,
  lifecycle: 'running' | 'terminal' | 'draft' = 'running',
): WorkflowStatusResult {
  return {
    workflowId: lifecycle === 'draft' ? null : WORKFLOW,
    generation,
    seq,
    updatedAt: AT,
    status: { state: { lifecycle: { kind: lifecycle } } },
  } as unknown as WorkflowStatusResult;
}

function live(generation: number, seq: number): void {
  store.workflowQueryResults.set(`${WORKFLOW}:getState`, { generation, seq, updatedAt: AT });
}

describe('freshnessOf', () => {
  it('equal: read, not behind, nothing said', async () => {
    live(1, 7);
    const fresh = await freshnessOf(CR, status(1, 7));
    expect(fresh).toEqual({
      projected: { generation: 1, seq: 7 },
      live: { generation: 1, seq: 7 },
      behind: false,
      projectedAt: AT,
      read: 'read',
    });
    expect(freshnessSentences(fresh)).toEqual([]);
  });

  it('behind on the same generation: said with both seqs', async () => {
    live(1, 9);
    const fresh = await freshnessOf(CR, status(1, 7));
    expect(fresh.behind).toBe(true);
    expect(freshnessSentences(fresh)).toEqual([
      'The projection is behind the live workflow (seq 7, live 9): read again shortly for its latest.',
    ]);
  });

  it('a generation mismatch, the live one newer: behind on `(generation, seq)` though its seq is lower', async () => {
    live(2, 1);
    const fresh = await freshnessOf(CR, status(1, 40));
    expect(fresh.behind).toBe(true);
    expect(freshnessSentences(fresh)).toEqual([
      'The projection is on generation 1 and the live workflow on 2: a redo or restart is under way, so read again shortly.',
    ]);
  });

  it('a generation mismatch, the projection newer: not behind, the mismatch said', async () => {
    live(1, 40);
    const fresh = await freshnessOf(CR, status(2, 1));
    expect(fresh.behind).toBe(false);
    expect(freshnessSentences(fresh)).toEqual([
      'The projection is on generation 2 and the live workflow on 1: a redo or restart is under way, so read again shortly.',
    ]);
  });

  it('a query that never answers: unreadable after the timeout, the projection kept', async () => {
    vi.spyOn(getWorkflowEngine(), 'query').mockReturnValue(
      new Promise(() => {
        // no worker polls
      }),
    );
    const fresh = await freshnessOf(CR, status(1, 7), 20);
    expect(fresh).toMatchObject({
      projected: { generation: 1, seq: 7 },
      live: null,
      behind: false,
      read: 'unreadable',
    });
    expect(freshnessSentences(fresh)).toEqual([
      'The live workflow could not be read (no answer in 20 ms): how fresh this read is cannot be said.',
    ]);
  });

  it('a query that fails: unreadable, its message said', async () => {
    vi.spyOn(getWorkflowEngine(), 'query').mockRejectedValue(new Error('connection refused'));
    const fresh = await freshnessOf(CR, status(1, 7));
    expect(fresh.read).toBe('unreadable');
    expect(freshnessSentences(fresh)).toEqual([
      'The live workflow could not be read (connection refused): how fresh this read is cannot be said.',
    ]);
  });

  it.each([
    ['a draft', status(0, 0, 'draft')],
    ['a closed workflow', status(1, 12, 'terminal')],
    ['no projection', null],
  ] as const)('%s: nothing live to ask — `none`, the engine never asked', async (_what, at) => {
    const query = vi.spyOn(getWorkflowEngine(), 'query');
    const fresh: Freshness = await freshnessOf(CR, at);
    expect(fresh.read).toBe('none');
    expect(fresh.live).toBeNull();
    expect(query).not.toHaveBeenCalled();
    expect(freshnessSentences(fresh)).toEqual([]);
  });
});
