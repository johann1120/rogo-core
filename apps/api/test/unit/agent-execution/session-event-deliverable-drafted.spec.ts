// `deliverable.drafted` — a session's draft of its deliverable, before any
// submit (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4b).
// Every appended session event passes `sessionEventSchema`, so a kind the
// union does not know is dropped at the log.

import { sessionEventSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

const drafted = {
  id: 'evt-1',
  seq: 3,
  ticketId: 'cr-intake:11111111-1111-4111-8111-111111111111',
  turnId: 'turn-2',
  ts: '2026-09-27T10:00:00.000Z',
  actor: 'agent' as const,
  kind: 'deliverable.drafted' as const,
  refId: 'proposal',
  deliverableType: 'cr_intake_proposal',
  version: 2,
  changed: ['C1.requirements'],
};

describe('deliverable.drafted', () => {
  it('parses as a session event, with what changed since the last version', () => {
    const parsed = sessionEventSchema.parse(drafted);
    expect(parsed).toEqual(drafted);
  });

  it('takes a first draft, where nothing changed from a previous version', () => {
    expect(sessionEventSchema.safeParse({ ...drafted, version: 1, changed: [] }).success).toBe(
      true,
    );
  });

  it('is the agent’s, versioned from 1, and says what changed', () => {
    expect(sessionEventSchema.safeParse({ ...drafted, actor: 'owner' }).success).toBe(false);
    expect(sessionEventSchema.safeParse({ ...drafted, version: 0 }).success).toBe(false);
    expect(sessionEventSchema.safeParse({ ...drafted, changed: undefined }).success).toBe(false);
  });
});
