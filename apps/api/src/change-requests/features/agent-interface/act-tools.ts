// The change request agent interface's act tools (_plans/change-request-agent-interface.md, 3.1,
// 3.4, and the base Phase 4 builds its gated tools on), on the mechanism every agent interface
// shares (`platform/features/agent-interface/act-tool.ts`, whose header says how an act tool is
// declared, decided, acted alone and approved). Bound here to this interface's tool names, its
// policy (`policy.ts`) and its acted answer, which names the change request (`changeRequestId`).

import type { ActToolResult, ReadOrActResult } from '@rogo/api-schemas';
import type { ZodObject, z } from 'zod';

import type { ApprovalSubject } from '../../../platform/core/agent-approvals/ApprovalRequests.port.js';
import {
  type ActInterface,
  type ActContext as SharedActContext,
  type ActTool as SharedActTool,
  type ActToolDefinition as SharedActToolDefinition,
  type Gathered as SharedGathered,
  actTool as sharedActTool,
  registerActToolExecutors as sharedRegisterActToolExecutors,
} from '../../../platform/features/agent-interface/act-tool.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ToolCaller } from '../../../shared/core/domain/actor.js';
import { hasFullAskAccess } from '../../../shared/core/domain/ask-access.js';
import {
  type PolicyFacts,
  type PolicyToolName,
  policyOf,
  type ReadOrActToolName,
} from './policy.js';

export type { ActArgs, ActOutcome } from '../../../platform/features/agent-interface/act-tool.js';

export type Gathered = SharedGathered<PolicyFacts>;
export type ActContext = SharedActContext<PolicyFacts>;
export type ActToolDefinition<S extends ZodObject> = SharedActToolDefinition<
  PolicyToolName,
  PolicyFacts,
  S
>;

// What an acted answer names beside the act: the change request.
interface CrSubjectFields {
  changeRequestId: string;
}

export type ActTool = SharedActTool<PolicyToolName, PolicyFacts, CrSubjectFields>;

// What the agent gets back: the act, or the request.
export type ActAnswer = ActToolResult;

const CR_INTERFACE: ActInterface<PolicyToolName, PolicyFacts, CrSubjectFields> = {
  policyOf,
  resultOf: (subject: ApprovalSubject) => ({ changeRequestId: subject.id }),
};

export function actTool<S extends ZodObject>(definition: ActToolDefinition<S>): ActTool {
  return sharedActTool(CR_INTERFACE, definition);
}

// Registers each act tool's approval executor on the process's registry — from the composition
// root and the integration harness, never at import (the harness clears the registry between
// specs). A tool whose own executor is already registered is skipped; another executor under its
// name throws, as the registry does.
export function registerActToolExecutors(tools: readonly ActTool[]): void {
  sharedRegisterActToolExecutors(tools);
}

// ── a tool with a `mode` (_plans/dispatcher-keeps-work-moving.md, 4.1–4.3) ───────────────────────
//
// `next_to_run` and `unblock_cr` read or act through one tool. The policy decides on the mode
// (`policyOf`, `READ_OR_ACT_TOOL_NAMES`): a read acts alone — it runs at once for any caller and
// answers `{ status: 'read', policy, result }`; an act always needs a person's approval — the call
// is filed through the act mechanism (`act`, built with `actTool`), from a System as its `run`
// files it, from a person through a model as the catalog's `request` files it, and answered
// `needs_approval` with the link. Approved, the act tool's executor gathers again, compares the
// fingerprint and acts. The catalog holds the row as a read (no card): a conversation or an editor
// reads freely, and an act is a request a person approves on its page.

export interface ReadOrActTool {
  readonly name: ReadOrActToolName;
  readonly description: string;
  // The act, its approval executor registered with the other act tools'.
  readonly act: ActTool;
  run(caller: ToolCaller, args: never, viewer: Viewer): Promise<ReadOrActResult>;
}

export interface ReadOrActDefinition<S extends ZodObject> {
  readonly name: ReadOrActToolName;
  readonly description: string;
  readonly input: S;
  // The read, for any caller; nothing is sent.
  read(caller: ToolCaller, args: z.infer<S>, viewer: Viewer): Promise<unknown>;
  // The act, as an act tool declares it (its name and input are this tool's).
  readonly act: Omit<ActToolDefinition<S>, 'name' | 'description' | 'input'>;
}

export function readOrActTool<S extends ZodObject>(
  definition: ReadOrActDefinition<S>,
): ReadOrActTool {
  const act = actTool({
    ...definition.act,
    name: definition.name,
    description: definition.description,
    input: definition.input,
  });
  const run = async (
    caller: ToolCaller,
    args: z.infer<S>,
    viewer: Viewer,
  ): Promise<ReadOrActResult> => {
    const mode = (args as { mode?: unknown }).mode === 'act' ? 'act' : 'read';
    const verdict = policyOf(definition.name, { cr: null, mode });
    if (verdict.decision === 'alone') {
      return {
        status: 'read',
        policy: verdict.reason,
        result: await definition.read(caller, args, viewer),
      };
    }
    if (hasFullAskAccess(caller)) {
      return act.catalog.perform(caller, args, viewer) as Promise<ReadOrActResult>;
    }
    if (caller.kind === 'system') return act.run(caller, args as never, viewer);
    const filed = await act.catalog.request(caller, args, viewer);
    return {
      status: 'needs_approval',
      requestId: filed.requestId,
      summary: filed.summary,
      approveUrl: filed.approveUrl,
      policy: filed.policy,
    };
  };
  return {
    name: definition.name,
    description: definition.description,
    act,
    run: (caller, args, viewer: Viewer) => run(caller, args, viewer),
  };
}
