// Which run an ending event is of (_plans/one-redo-always-available.md 1.8): the generation its id
// names, in both event id schemes, and nothing for an id that names none.

import { describe, expect, it } from 'vitest';

import { generationOfEventId } from '../../../src/run-insights/infrastructure/events/run-record/RunRecorderConsumer.js';

describe('generationOfEventId', () => {
  it.each([
    ['cr:abc:generation:0:seq:12:terminal', 0],
    ['cr:abc:generation:3:seq:4:terminal', 3],
    ['cr-abc:7', 0],
    ['cr-abc~g2:7', 2],
  ])('reads %s as generation %d', (id, generation) => {
    expect(generationOfEventId(id)).toBe(generation);
  });

  it.each([
    '',
    'evt-123',
    'cr:abc:generation:x:seq:1:terminal',
    'cr-abc~gx:7',
    'cr-abc:seven',
    'cr-abc:7:extra',
  ])('names no generation for %j', (id) => {
    expect(generationOfEventId(id)).toBeUndefined();
  });
});
