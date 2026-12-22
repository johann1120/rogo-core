// The approval executors (_plans/change-request-agent-interface.md, 2.2–2.4): how an approved
// request's call runs. Approvals import no domain (`agent-approvals-imports-no-domain`), so each
// agent interface registers its own gated tools here, from the composition root
// (`registerApprovalExecutor(tool, executor)`), and an approve runs the stored call through it.
//
// An executor, given the stored request, its execution id and the approving person:
//   - `run`: re-reads the subject and compares the request's `facts` with it right next to its
//     mutation, throwing `ApprovalStaleError` when they differ (nothing is done); otherwise runs
//     the mutation, passing `executionId` so a repeat can find and reuse its outcome, and returns
//     what it did (JSON). A failure part-way throws `ApprovalExecutionError` saying what happened.
//   - `effectOf`: whether the mutation for `executionId` already happened — what recovery asks
//     after an interrupted execution, before running it again.
//   - `describe`: the call in words, for the approval page and the `needs_approval` summary.

import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ApprovalRequest } from './ApprovalRequests.port.js';

export interface ApprovalExecution {
  readonly request: ApprovalRequest;
  // The claim's durable id: the mutation records it, `effectOf` looks it up.
  readonly executionId: string;
  // The person who approved.
  readonly approvedBy: string;
}

// What `effectOf` found for an execution id.
export type ApprovalEffect =
  // The mutation completed; `output` is what `run` would have returned.
  | { readonly status: 'done'; readonly output?: unknown }
  // Nothing happened: recovery runs the call.
  | { readonly status: 'not_done' }
  // Part of it happened and it cannot be finished safely: recorded as `failed` with `effect`.
  | { readonly status: 'partial'; readonly effect: unknown; readonly message: string };

export interface ApprovalExecutor {
  describe(request: Pick<ApprovalRequest, 'tool' | 'subject' | 'args' | 'facts'>): string;
  run(execution: ApprovalExecution, viewer: Viewer): Promise<unknown>;
  effectOf(execution: ApprovalExecution): Promise<ApprovalEffect>;
}

// The subject moved since the request was made: the call was not run.
export class ApprovalStaleError extends Error {
  readonly code = 'STALE' as const;
  constructor(
    readonly expected: Record<string, unknown>,
    readonly actual: Record<string, unknown>,
    message = 'The subject changed since the request was made; nothing was done.',
  ) {
    super(message);
    this.name = 'ApprovalStaleError';
  }
}

// The call failed; `effect` says what, if anything, happened before it stopped (undefined: nothing);
// `code`, the service's refusal as its route names it, recorded on the request as `refusal`.
export class ApprovalExecutionError extends Error {
  constructor(
    message: string,
    readonly effect?: unknown,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ApprovalExecutionError';
  }
}

// The facts an executor compares: every key of `expected` must equal the subject's now (JSON
// equality, key order ignored). Keys the request did not record are not compared. Throws
// `ApprovalStaleError` with both when any differs.
export function assertFactsUnchanged(
  expected: Record<string, unknown>,
  actual: Record<string, unknown>,
): void {
  const now = new Map(Object.entries(actual));
  const pairs = Object.entries(expected).map(([key, value]) => ({
    key,
    value,
    seen: now.get(key) ?? null,
  }));
  if (pairs.some(({ value, seen }) => canonicalJson(value) !== canonicalJson(seen))) {
    throw new ApprovalStaleError(
      expected,
      Object.fromEntries(pairs.map(({ key, seen }) => [key, seen])),
    );
  }
}

// JSON with object keys sorted: the same value always gives the same text.
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value !== null && typeof value === 'object') {
    const members = Object.entries(value as Record<string, unknown>)
      .filter(([, inner]) => inner !== undefined)
      .toSorted(([a], [b]) => a.localeCompare(b, 'en'))
      .map(([key, inner]) => [JSON.stringify(key), canonicalJson(inner)].join(':'));
    return `{${members.join(',')}}`;
  }
  return value === undefined ? 'null' : JSON.stringify(value);
}

export class ApprovalExecutorRegistry {
  private readonly executors = new Map<string, ApprovalExecutor>();

  // One executor per tool name; a second registration of a name throws.
  register(tool: string, executor: ApprovalExecutor): void {
    if (this.executors.has(tool)) {
      throw new Error(`An approval executor for '${tool}' is already registered.`);
    }
    this.executors.set(tool, executor);
  }

  get(tool: string): ApprovalExecutor | undefined {
    return this.executors.get(tool);
  }

  tools(): string[] {
    return [...this.executors.keys()].toSorted((a, b) => a.localeCompare(b, 'en'));
  }

  clear(): void {
    this.executors.clear();
  }
}

// The process's registry, which the wired ApprovalService runs from.
const registry = new ApprovalExecutorRegistry();

export function approvalExecutors(): ApprovalExecutorRegistry {
  return registry;
}

export function registerApprovalExecutor(tool: string, executor: ApprovalExecutor): void {
  registry.register(tool, executor);
}

export function resetApprovalExecutors(): void {
  registry.clear();
}
