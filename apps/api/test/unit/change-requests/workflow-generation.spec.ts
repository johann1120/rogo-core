// A restarted run's generation (_plans/change-request-agent-interface.md 4.4): the scope its event
// ids and activity record ids are derived under. Absent, every id is exactly what it was.

import { describe, expect, it } from 'vitest';

import {
  EXECUTION_EPOCH_ARG,
  executionEpochOfArg,
  GENERATION_ARG,
  generationOf,
  generationOfArg,
  generationScope,
} from '../../../src/change-requests/core/domain/workflow-generation.js';
import {
  activityRecordIdFor,
  deterministicUuid,
} from '../../../src/change-requests/infrastructure/temporal/activity-record-id.js';

const INFO = { activityId: '7', workflowExecution: { workflowId: 'cr-abc', runId: 'r1' } };

describe('workflow generation', () => {
  it('reads a continue-as-new epoch without changing first-run identities', () => {
    expect(executionEpochOfArg({ [EXECUTION_EPOCH_ARG]: 2 })).toBe(2);
    for (const value of [0, -1, 1.5, '1', null, undefined]) {
      expect(executionEpochOfArg({ [EXECUTION_EPOCH_ARG]: value })).toBeUndefined();
    }
    expect(executionEpochOfArg(null)).toBeUndefined();
  });
  it('no generation: the workflow id itself, and the record id it always was', () => {
    const none = generationOf(null);
    expect(generationScope('cr-abc', none)).toBe('cr-abc');
    expect(activityRecordIdFor(INFO)).toBe(deterministicUuid('cr-abc/7'));
    expect(activityRecordIdFor(INFO, none)).toBe(activityRecordIdFor(INFO));
  });

  it('a generation scopes both: `cr-<id>~g<n>`', () => {
    expect(generationScope('cr-abc', 2)).toBe('cr-abc~g2');
    expect(activityRecordIdFor(INFO, 1)).toBe(deterministicUuid('cr-abc~g1/7'));
    expect(activityRecordIdFor(INFO, 1)).not.toBe(activityRecordIdFor(INFO));
    expect(activityRecordIdFor(INFO, 1)).not.toBe(activityRecordIdFor(INFO, 2));
  });

  it('only a positive integer is a generation, on the memo or an activity argument', () => {
    expect(generationOf(1)).toBe(1);
    for (const value of [0, -1, 1.5, '1', null, undefined]) {
      expect(generationOf(value)).toBeUndefined();
    }
    expect(generationOfArg({ [GENERATION_ARG]: 3, changeRequestId: 'x' })).toBe(3);
    expect(generationOfArg({ changeRequestId: 'x' })).toBeUndefined();
    expect(generationOfArg([{ [GENERATION_ARG]: 3 }])).toBeUndefined();
    expect(generationOfArg('cr-abc')).toBeUndefined();
  });
});
