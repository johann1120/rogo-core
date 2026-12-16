import { hashDefinitions } from '../domain/definition-snapshot.js';
import { currentRunRecordsOf } from '../domain/run-history-scope.js';
import {
  routesDesignCorrections,
  upstreamProducersOfGate,
} from '../pipeline/legacy-row-declarations.js';
import type { IActivityRecordRepository } from '../ports/ActivityRecordRepository.port.js';
import type { IChangeRequestService } from '../ports/ChangeRequestService.port.js';
import {
  type CorrectionDelivery,
  DesignCorrectionRefusedError,
  type EscapedDesignEntry,
} from './design-correction.js';
import { materializeDesignDelivery } from './exact-design-delivery.js';
import { outstandingEscapesOf } from './outstanding-escapes.js';

export interface CaptureAcceptedDesignDeliveriesInput {
  changeRequestId: string;
  definitionHash: string;
  deliveries: Pick<CorrectionDelivery, 'stepKey' | 'activityType' | 'recordId'>[];
}
export type CaptureAcceptedDesignDeliveriesResult =
  // `escapes`: the design gates' outstanding escapes (verified-review-cycle 7.2,
  // `outstanding-escapes.ts`); absent when there are none.
  | { ok: true; deliveries: CorrectionDelivery[]; escapes?: EscapedDesignEntry[] }
  | { ok: false; reason: string };
export interface CaptureDesignDeliveryPorts {
  changeRequests: Pick<IChangeRequestService, 'readDefinition'>;
  activityRecords: Pick<IActivityRecordRepository, 'listForChangeRequest'>;
}

// Read-only and retry-safe. Authority refusals are explicit; transport failures remain retryable.
export async function captureAcceptedDesignDeliveries(
  input: CaptureAcceptedDesignDeliveriesInput,
  ports: CaptureDesignDeliveryPorts,
): Promise<CaptureAcceptedDesignDeliveriesResult> {
  const recorded = await ports.changeRequests.readDefinition(input.changeRequestId);
  if (
    recorded?.hash !== input.definitionHash ||
    hashDefinitions({ cr: recorded.cr, phase: recorded.phase }) !== recorded.hash
  )
    return {
      ok: false,
      reason:
        'accepted delivery definition is missing, corrupt, or differs from the frozen workflow',
    };
  // The accepted deliveries are the current run's (activity-data-model 5.1); the identities still
  // pick them.
  const records = await currentRunRecordsOf(input.changeRequestId, {
    records: ports.activityRecords,
  });
  try {
    const seen = new Set<string>();
    const deliveries = input.deliveries.map((identity) => {
      if (seen.has(identity.stepKey))
        throw new DesignCorrectionRefusedError('accepted delivery owner is duplicated');
      seen.add(identity.stepKey);
      return materializeDesignDelivery(identity, {
        changeRequestId: input.changeRequestId,
        definition: recorded,
        records,
      });
    });
    // The design gates' escapes are those of the doers a routing gate builds on — its frozen row's
    // upstream (plan-review-on-the-shared-doer-reviewer-base 5.3) — never the routing gate's own.
    const upstream = new Set(
      recorded.cr.steps.flatMap((step) =>
        step.kind === 'gate_cycle' && routesDesignCorrections(step.config)
          ? upstreamProducersOfGate(step.config)
          : [],
      ),
    );
    const escapes = outstandingEscapesOf(
      records,
      new Set(
        deliveries.map((delivery) => delivery.activityType).filter((type) => upstream.has(type)),
      ),
    );
    return { ok: true, deliveries, ...(escapes.length > 0 && { escapes }) };
  } catch (error) {
    if (error instanceof DesignCorrectionRefusedError) return { ok: false, reason: error.reason };
    throw error;
  }
}
