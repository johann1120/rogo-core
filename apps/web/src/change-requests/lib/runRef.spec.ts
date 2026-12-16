import { describe, expect, it } from 'vitest';

import { runRefOf } from './runRef';

describe('runRefOf', () => {
  it('reads the change request and the first record off an object ref', () => {
    expect(runRefOf({ changeRequestId: 'cr_1', activityRecordId: 'ar_1', extra: 1 })).toEqual({
      changeRequestId: 'cr_1',
      activityRecordId: 'ar_1',
    });
  });

  it('is null for a null or non-object ref', () => {
    expect(runRefOf(null)).toBeNull();
    expect(runRefOf([])).toBeNull();
    expect(runRefOf('cr_1')).toBeNull();
    expect(runRefOf(7)).toBeNull();
  });

  it('is null when a field is missing', () => {
    expect(runRefOf({ changeRequestId: 'cr_1' })).toBeNull();
    expect(runRefOf({ activityRecordId: 'ar_1' })).toBeNull();
    expect(runRefOf({})).toBeNull();
  });

  it('is null when a field is not a string', () => {
    expect(runRefOf({ changeRequestId: 1, activityRecordId: 'ar_1' })).toBeNull();
    expect(runRefOf({ changeRequestId: 'cr_1', activityRecordId: null })).toBeNull();
  });
});
