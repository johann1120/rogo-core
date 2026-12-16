// The change request header's way to its retrospectives (the header's More menu): the page at
// `/change-requests/<id>/retrospectives`.

import { describe, expect, it } from 'vitest';

import { retrospectivesHref } from './retrospectivesHref';

describe('retrospectivesHref', () => {
  it('names the change request’s Retrospectives page', () => {
    expect(retrospectivesHref('cr-7')).toBe('/change-requests/cr-7/retrospectives');
  });
});
