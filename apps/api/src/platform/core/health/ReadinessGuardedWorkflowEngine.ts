import type {
  CrWorkflowInput,
  StartCrWorkflowResult,
} from '../../../change-requests/core/domain/inputs.js';
import type {
  IWorkflowEngine,
  WorkflowHealth,
  WorkflowRun,
  WorkflowSignalInput,
  WorkflowUpdateInput,
} from '../../../shared/core/ports/WorkflowEngine.port.js';
import { refuseIfSystemDown } from './guard.js';

// "Creating or starting a change request is refused while `down`"
// (`_plans/system-processing-status.md` Phase 4), at ONE seam.
//
// A decorator on the port rather than a line in the route handlers: there are
// already four start sites (`change-requests`, `dev-seeds`, `dev-assessment`,
// and whatever calls it next), and a fifth caller cannot forget a gate it
// cannot see. Everything else on the port passes straight through — `signal`,
// `cancel` and `query` steer work that is ALREADY running, and `down` never
// halts in-flight work.
export class ReadinessGuardedWorkflowEngine implements IWorkflowEngine {
  constructor(
    private readonly inner: IWorkflowEngine,
    private readonly version: string,
  ) {}

  async startCrWorkflow(input: CrWorkflowInput): Promise<StartCrWorkflowResult> {
    await refuseIfSystemDown(this.version);
    return this.inner.startCrWorkflow(input);
  }

  signal(input: WorkflowSignalInput): Promise<void> {
    return this.inner.signal(input);
  }

  update<T>(input: WorkflowUpdateInput): Promise<T> {
    return this.inner.update<T>(input);
  }

  query<T>(workflowId: string, name: string): Promise<T> {
    return this.inner.query<T>(workflowId, name);
  }

  cancel(workflowId: string): Promise<void> {
    return this.inner.cancel(workflowId);
  }

  health(workflowId: string): Promise<WorkflowHealth> {
    return this.inner.health(workflowId);
  }

  describeRun(workflowId: string): Promise<WorkflowRun | null> {
    return this.inner.describeRun(workflowId);
  }

  // Ends work that is already running, like `cancel`: never held by `down`.
  terminate(workflowId: string, reason: string, runId?: string): Promise<void> {
    return this.inner.terminate(workflowId, reason, runId);
  }
}
