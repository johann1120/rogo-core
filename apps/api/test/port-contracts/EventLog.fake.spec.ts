import { describe, expect, it } from 'vitest';
import { FakeEventLog } from '../../src/shared/core/ports/__fakes__/FakeEventLog.js';
import { streamForEvent } from '../../src/shared/core/ports/EventLog.port.js';
import { describeEventLogContract } from './EventLog.contract.js';

describeEventLogContract('FakeEventLog', () => Promise.resolve({ log: new FakeEventLog() }));

describe('event stream naming', () => {
  it('names CR and platform streams identically to the database migration', () => {
    expect(
      streamForEvent({
        changeRequestId: 'cr-1',
        entityType: 'activity_record',
        entityId: 'activity-1',
      }),
    ).toBe('cr/cr-1');
    expect(
      streamForEvent({ changeRequestId: null, entityType: 'provider', entityId: 'provider-1' }),
    ).toBe('platform/provider/provider-1');
    expect(streamForEvent({ changeRequestId: '', entityType: null, entityId: null })).toBe(
      'platform/workflow/global',
    );
  });
});
