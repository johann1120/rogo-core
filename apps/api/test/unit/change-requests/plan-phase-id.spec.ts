import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { resolvePlanPhaseId } from '../../../src/change-requests/core/activities/plan-phase-id.js';
import { nullReleasePlanPayload } from '../../../src/change-requests/core/activities/release-plan/null-payload.js';
import { DOCUMENT_COMPLETION } from '../../../src/change-requests/core/doer-reviewer/completion-sources.js';
import { deliveryContract } from '../../../src/change-requests/core/doer-reviewer/contract.js';
import { writeDoerDelivery } from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import type {
  UpstreamDelivery,
  UpstreamReads,
} from '../../../src/change-requests/core/domain/prior-output.js';

function plan(recordId: string, phaseId: string): UpstreamDelivery {
  const payload = nullReleasePlanPayload('minimal');
  const first = payload.phases[0];
  if (first === undefined) throw new Error('fixture phase missing');
  first.id = phaseId;
  return {
    recordId,
    output: writeDoerDelivery(
      deliveryContract({ contractId: 'release_plan@1', side: 'doer', payloadSchema: z.unknown() }),
      { summary: 'Accepted plan', payload },
      { identity: { recordId, levelId: 'planner' } },
    ),
  };
}
const target = { phaseId: 'row-1', worktreePath: '/work', crDocsDir: '/work/docs' };
function readers() {
  return {
    readPhase: vi.fn(() => Promise.resolve({ phaseNumber: 1 })),
    readLegacyPlan: vi.fn(() => Promise.resolve(null)),
    onError: vi.fn(),
  };
}
function upstream(handed: UpstreamDelivery, sources: UpstreamDelivery[] = [handed]): UpstreamReads {
  return {
    levelDoers: new Set(['release_planner']),
    deliveries: new Map([['release_planner', handed]]),
    deliveriesById: new Map(sources.map((source) => [source.recordId, source])),
  };
}

describe('exact phase identity shared by completion hosts', () => {
  it('uses the accepted plan and authoritative row position without reading a mutable export', async () => {
    const ports = readers();
    expect(
      await resolvePlanPhaseId(target, ports, {
        completionPolicy: DOCUMENT_COMPLETION,
        upstreamReads: upstream(plan('accepted', 'P7')),
      }),
    ).toBe('P7');
    expect(ports.readPhase).toHaveBeenCalledWith('row-1');
    expect(ports.readLegacyPlan).not.toHaveBeenCalled();
  });

  it('a reviewer uses its producer’s exact older plan even when a newer plan is handed', async () => {
    const older = plan('older', 'P2');
    const newer = plan('newer', 'P9');
    const producer = {
      recordId: 'developer-1',
      output: writeDoerDelivery(
        deliveryContract({ contractId: 'developer@1', side: 'doer', payloadSchema: z.unknown() }),
        { summary: 'Report', payload: {} },
        {
          identity: { recordId: 'developer-1', levelId: 'developer' },
          upstream: [{ level: 'planner', recordId: 'older' }],
        },
      ),
    };
    const ports = readers();
    expect(
      await resolvePlanPhaseId(target, ports, {
        completionPolicy: DOCUMENT_COMPLETION,
        upstreamReads: upstream(newer, [older, newer, producer]),
        reviewed: { level: 'developer', recordId: producer.recordId },
      }),
    ).toBe('P2');
    expect(ports.readLegacyPlan).not.toHaveBeenCalled();
  });

  it('missing modern sources remain unknown instead of falling back to the export', async () => {
    const ports = readers();
    expect(
      await resolvePlanPhaseId(target, ports, { completionPolicy: DOCUMENT_COMPLETION }),
    ).toBeNull();
    expect(ports.onError).toHaveBeenCalledOnce();
    expect(ports.readLegacyPlan).not.toHaveBeenCalled();
  });

  it('explicit legacy inputs retain the plan-file reader', async () => {
    const ports = readers();
    expect(await resolvePlanPhaseId(target, ports)).toBeNull();
    expect(ports.readLegacyPlan).toHaveBeenCalledWith('/work', '/work/docs');
  });
});
