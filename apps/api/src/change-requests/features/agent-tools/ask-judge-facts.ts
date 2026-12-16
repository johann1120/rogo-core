// The ask judge's read-only facts (model-step-tools 10.3, and 10.2's `settings_read`): `cr_checks`,
// `base_checks`, `ask_history`, `system_status` and `settings_read`, served to the judge's own run as one CR-scoped, data-only
// server (`SubscriptionAskJudge` mounts it). With them the judge can tell an item only a person
// can settle — the base is red on its own, the box cannot reach a registry, the same task was
// asked and answered before — from one the run should settle itself, instead of judging from the
// items' words alone.
//
// Presentation only: each tool is one call into its owner (`cr-checks.ts`, `ask-history.ts`, the
// system status), bound to the change request the ask is about — the model names no id — and
// paged within the run's result ceiling. Each call shares the judge's cancellation: an aborted
// judge (its deadline, the asking step) refuses the call before it reads, and drops what it read.

import { z } from 'zod';

import {
  pagedResult,
  responseLimitOf,
} from '../../../agent-execution/core/ports/session-tool-pager.js';
import {
  type SessionToolDefinition,
  type SessionToolResponseLimit,
  type SessionToolServer,
  ToolCallRefusedError,
} from '../../../agent-execution/core/ports/session-tools.js';
import { askHistory } from '../../core/human-loop/asks/ask-history.js';
import type { IPersonAskStore } from '../../core/ports/PersonAsks.port.js';
import {
  type CrChecksDeps,
  crChecks,
  recordedBaseChecks,
} from '../../core/verification/cr-checks.js';

export const ASK_JUDGE_FACTS_SERVER = 'rogo_ask_judge';
export const ASK_JUDGE_FACT_TOOLS = [
  'cr_checks',
  'base_checks',
  'ask_history',
  'system_status',
  'settings_read',
] as const;

export interface AskJudgeFactsDeps {
  readonly checks: CrChecksDeps;
  readonly asks: Pick<IPersonAskStore, 'listForChangeRequest'>;
  // The stack's readiness, as `system_status` answers it.
  readonly systemStatus: () => Promise<unknown>;
  // A setting by key or words, at the change request's repository, with its frozen value
  // (`settings-read.ts`).
  readonly settings: (query: {
    key?: string | undefined;
    query?: string | undefined;
    changeRequestId: string;
  }) => Promise<unknown>;
  readonly responseLimit?: SessionToolResponseLimit;
}

// What one judge's server is bound to: the change request its ask is about, and the step asking.
export interface AskJudgeFactsScope {
  readonly changeRequestId: string;
  readonly activityType: string;
}

const PAGE = z
  .string()
  .max(20)
  .optional()
  .describe('Only to read on: the `next` an earlier answer to the same input returned.');

/** The judge's server for one ask, its every call held to `signal`. */
export function askJudgeFactsServer(
  deps: AskJudgeFactsDeps,
  scope: AskJudgeFactsScope,
  signal: AbortSignal,
): SessionToolServer {
  const limit = deps.responseLimit ?? responseLimitOf(null);
  const tool = (
    name: (typeof ASK_JUDGE_FACT_TOOLS)[number],
    description: string,
    inputSchema: z.ZodRawShape,
    read: (input: Record<string, unknown>) => Promise<unknown>,
  ): SessionToolDefinition => ({
    name,
    description,
    inputSchema: { ...inputSchema, page: PAGE },
    handler: async (input) => {
      signal.throwIfAborted();
      const result = await read(input);
      signal.throwIfAborted();
      return pagedResult(result, limit, typeof input['page'] === 'string' ? input['page'] : null);
    },
  });
  return {
    serverName: ASK_JUDGE_FACTS_SERVER,
    dataOnly: true,
    responseLimit: limit,
    tools: [
      tool(
        'cr_checks',
        "This change request's recorded checks: each local verification run, newest first, every command that did not pass with its failing tests and output, and whether each failure is red on the base too — the base's own red, not the change's.",
        {},
        () => crChecks(scope.changeRequestId, deps.checks),
      ),
      tool(
        'base_checks',
        "What the repository's own checks found on this change request's base before any code was written: passed, red (each red check and its output), unavailable (and why), running or not run.",
        {},
        () => recordedBaseChecks(scope.changeRequestId, deps.checks),
      ),
      tool(
        'ask_history',
        'The asks this change request made of the person before, newest first: the step, each item, how it was judged and how the person answered. `activityType` narrows to one step (`this` for the step asking now).',
        { activityType: z.string().trim().min(1).max(100).optional() },
        (input) => {
          const asked = input['activityType'];
          const step = typeof asked === 'string' ? asked : undefined;
          return askHistory(deps.asks, scope.changeRequestId, {
            activityType: step === 'this' ? scope.activityType : step,
          });
        },
      ),
      tool(
        'system_status',
        'Whether this stack can process work: the overall status and every readiness check, with what is wrong (subscriptions, the worker, the model routes).',
        {},
        () => deps.systemStatus(),
      ),
      tool(
        'settings_read',
        'A Rogo setting by its `key`, or found by words (`query`: "lint timeout", "rounds"): its value in force and the value this change request froze at its start, and where a person changes it — whether a limit the agent hits is a setting only a person can raise.',
        {
          key: z.string().trim().min(1).max(200).optional(),
          query: z.string().trim().min(2).max(200).optional(),
        },
        (input) => {
          const key = typeof input['key'] === 'string' ? input['key'] : undefined;
          const query = typeof input['query'] === 'string' ? input['query'] : undefined;
          if (key === undefined && query === undefined)
            throw new ToolCallRefusedError('Name a setting by `key`, or find one by `query`.');
          return deps.settings({ key, query, changeRequestId: scope.changeRequestId });
        },
      ),
    ],
  };
}
