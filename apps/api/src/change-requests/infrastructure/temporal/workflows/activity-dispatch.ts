// Workflow-isolate transport only. Entries live for one concrete preallocated activity call;
// the callbacks close over CrProgressState, which remains the sole accounting owner.
import {
  type ActivityInput,
  CancellationScope,
  type Next,
  type WorkflowOutboundCallsInterceptor,
} from '@temporalio/workflow';

interface DispatchObserver {
  group: string;
  prepare(call: Record<string, unknown>): Record<string, unknown>;
  scheduled(): void;
}
interface PendingDispatch extends DispatchObserver {
  settle(scheduled: boolean): void;
}
const pending = new Map<string, PendingDispatch>();
let installed = false;

export function installActivityDispatchObserver(): void {
  installed = true;
}
export function assertActivityDispatchObserver(): void {
  if (!installed) throw new Error('workflow gate dispatch observer is not configured');
}

export function registerActivityDispatch(recordId: string, observer: DispatchObserver) {
  if (pending.has(recordId)) throw new Error('activity dispatch identity is already registered');
  let settled = false;
  let resolve!: (scheduled: boolean) => void;
  const dispatched = new Promise<boolean>((done) => {
    resolve = done;
  });
  const settle = (scheduled: boolean) => {
    if (settled) return;
    settled = true;
    resolve(scheduled);
  };
  pending.set(recordId, { ...observer, settle });
  return {
    dispatched,
    notScheduled: () => {
      settle(false);
    },
    close: () => {
      pending.delete(recordId);
      settle(false);
      return ![...pending.values()].some((entry) => entry.group === observer.group);
    },
  };
}

export function observeActivitySchedule(
  input: ActivityInput,
  next: Next<WorkflowOutboundCallsInterceptor, 'scheduleActivity'>,
): Promise<unknown> {
  const call = input.args.at(0);
  if (
    input.activityType !== 'executeActivityFn' ||
    call === null ||
    typeof call !== 'object' ||
    Array.isArray(call)
  )
    return next(input);
  const record = call as Record<string, unknown>;
  const observer =
    typeof record['recordId'] === 'string' ? pending.get(record['recordId']) : undefined;
  if (observer === undefined) return next(input);
  if (CancellationScope.current().consideredCancelled) {
    observer.settle(false);
    return next(input);
  }
  try {
    const prepared = { ...input, args: [observer.prepare(record), ...input.args.slice(1)] };
    // The SDK's final handler queues synchronously for valid serializable inputs. Validate
    // conversion before invoking it; a converter refusal must not consume a review round.
    JSON.stringify(prepared.args);
    const result = next(prepared);
    observer.scheduled();
    observer.settle(true);
    return result;
  } catch (error) {
    observer.settle(false);
    throw error;
  }
}
