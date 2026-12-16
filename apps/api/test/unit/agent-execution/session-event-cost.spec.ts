// `usage.tick` has to be able to say "not priced".
//
// The SSE schema is the gate every appended session event passes
// (`PrismaAgentSessionLog.append` → `sessionEventSchema.parse`). A dsh run on
// a keyed route that reports no cost produces `costUsd: null`, and a schema
// that only allowed `number | undefined` would throw on the first such event
// and drop the whole tick. `_plans/audit-step-tokens-cost-and-time.md`.

import { sessionEventSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

const tick = (costUsd?: number | null) => ({
  id: 'evt-1',
  seq: 1,
  ticketId: '11111111-1111-4111-8111-111111111111',
  turnId: 'turn-1',
  ts: new Date().toISOString(),
  kind: 'usage.tick' as const,
  actor: 'system' as const,
  scope: 'session' as const,
  inputTokens: 100,
  outputTokens: 7,
  ...(costUsd !== undefined && { costUsd }),
});

describe('usage.tick cost', () => {
  it('accepts a null cost — the run was billed, the provider did not say how much', () => {
    const parsed = sessionEventSchema.parse(tick(null));
    expect(parsed).toMatchObject({ kind: 'usage.tick', costUsd: null });
  });

  it('still accepts a real figure, a genuine zero, and no figure at all', () => {
    expect(sessionEventSchema.parse(tick(0.0042))).toMatchObject({ costUsd: 0.0042 });
    expect(sessionEventSchema.parse(tick(0))).toMatchObject({ costUsd: 0 });
    expect(sessionEventSchema.parse(tick())).toMatchObject({ kind: 'usage.tick' });
  });

  it('still rejects a negative charge', () => {
    expect(() => sessionEventSchema.parse(tick(-1))).toThrow();
  });
});
