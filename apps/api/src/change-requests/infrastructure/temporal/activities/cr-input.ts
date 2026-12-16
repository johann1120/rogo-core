import type { CrEvidenceRef } from '@rogo/api-schemas';
import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';
import type { CrInputReceipt } from '../../../core/ports/CrControlInputs.port.js';
import { withActivity } from './_correlation.js';

export interface InputIdentity {
  correlationId: string;
  changeRequestId: string;
  inputId: string;
}
export function makeCrInputFns(ports: Pick<WorkerPorts, 'crInputs'>) {
  return {
    loadCrInputFn: (input: InputIdentity & { source: CrEvidenceRef }) =>
      withActivity(input.correlationId, async () => {
        const row = await ports.crInputs.read(input.changeRequestId, input.inputId);
        if (
          row?.input.source.kind !== input.source.kind ||
          row.input.source.id !== input.source.id
        ) {
          throw new Error('CR input source does not match its durable row');
        }
        // A restart superseded it (activity-data-model Phase 6): it is never delivered to a run
        // (`deliverStoredCrInput` refuses it), so no run loads it.
        if (row.disposition === 'superseded_by_restart') {
          throw new Error('CR input was superseded by a restart');
        }
        return { data: row.data, disposition: row.disposition, receipt: row.receipt };
      }),
    markCrInputAppliedFn: (input: InputIdentity & { receipt: CrInputReceipt }) =>
      withActivity(input.correlationId, () =>
        ports.crInputs.record(input.changeRequestId, input.inputId, {
          ...input.receipt,
          applied: input.receipt.accepted,
        }),
      ),
  };
}
