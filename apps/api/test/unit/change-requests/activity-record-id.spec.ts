// `activityRecordIdFor` (audit-pipeline Phase 2): the ONE derivation of an
// ActivityRecord id from Temporal identity, shared by the executor wrapper
// (which persists it) and the audit interceptor (which emits it). Same
// inputs, same id — across attempts, across processes, by construction.

import { describe, expect, it } from 'vitest';

import {
  activityRecordIdFor,
  deterministicUuid,
} from '../../../src/change-requests/infrastructure/temporal/activity-record-id.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function idOf(workflowId: string, activityId: string): string | null {
  return activityRecordIdFor({ activityId, workflowExecution: { workflowId, runId: 'r' } });
}

describe('activityRecordIdFor', () => {
  it('keeps retries stable while continue-as-new uses a fresh activity namespace', () => {
    const info = { activityId: '42', workflowExecution: { workflowId: 'cr-abc' } };
    expect(activityRecordIdFor(info, 2, 0)).toBe(activityRecordIdFor(info, 2));
    expect(activityRecordIdFor(info, 2, 1)).toBe(deterministicUuid('cr-abc~g2~e1/42'));
    expect(activityRecordIdFor(info, 2, 1)).not.toBe(activityRecordIdFor(info, 2));
    expect(activityRecordIdFor(info, 2, 1)).not.toBe(activityRecordIdFor(info, 2, 2));
    expect(activityRecordIdFor(info, 2, 1)).toBe(activityRecordIdFor(info, 2, 1));
  });
  it('is the deterministic uuid of workflowId/activityId — the id the executor persists', () => {
    const id = activityRecordIdFor({
      activityId: '42',
      workflowExecution: { workflowId: 'cr-abc', runId: 'run-1' },
    });
    expect(id).toBe(deterministicUuid('cr-abc/42'));
    expect(id).toMatch(UUID);
  });

  it('is the same on attempt 2 and on a new run of the same workflow', () => {
    // Temporal's `attempt` is not an input: the same activityId on attempt 2
    // (or on a new run of the workflow) derives the same id.
    const first = activityRecordIdFor({
      activityId: '42',
      workflowExecution: { workflowId: 'cr-abc', runId: 'run-1' },
    });
    const retry = activityRecordIdFor({
      activityId: '42',
      workflowExecution: { workflowId: 'cr-abc', runId: 'run-2' },
    });
    expect(retry).toBe(first);
  });

  it('differs per activity and per workflow', () => {
    expect(idOf('cr-abc', '42')).not.toBe(idOf('cr-abc', '43'));
    expect(idOf('cr-abc', '42')).not.toBe(idOf('cr-xyz', '42'));
  });

  it('is null when there is no workflow identity to derive from', () => {
    expect(activityRecordIdFor({ activityId: '42' })).toBeNull();
  });
});
