import type {
  RemediationAction,
  RemediationOutcome,
} from '../../../../platform/core/domain/remediation.js';
import type { IRemediation } from '../../../../platform/core/ports/Remediation.port.js';

// Records every applied action (so a test can assert the Operator executed on
// approval — and NOT before). `failNext` lets a test drive the failed-outcome path.
export class FakeRemediation implements IRemediation {
  readonly applied: RemediationAction[] = [];
  failNext = false;

  async apply(action: RemediationAction): Promise<RemediationOutcome> {
    this.applied.push(action);
    if (this.failNext) {
      this.failNext = false;
      return { ok: false, detail: `fake remediation failed for ${action.kind}` };
    }
    return { ok: true, detail: `fake applied ${action.kind} to ${action.changeRequestId}` };
  }
}
