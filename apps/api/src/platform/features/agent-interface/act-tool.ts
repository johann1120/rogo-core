// The act tools' shared mechanism, for every agent interface (_plans/change-request-agent-interface.md
// 3.1, 3.4 and Phase 4; _plans/work-tracking-agent-interface.md 3.3–3.5). Plumbing like
// `platform/features/mcp/`: it imports approvals, the audit and the actor, never a domain. Each
// interface binds it to its own tool names, its policy and the fields its acted result names the
// subject by (`actToolsOf`), and declares each tool once with the bound `actTool`:
//
//   preflight?(caller, args)
//       The call-time refusal (a ticket no longer pending, a change request that cannot be
//       controlled): thrown before anything is gathered, decided or filed — by `run` and by the
//       catalog's `request` alike (11-rogo-toolsets A2), so a conversation files no card the HTTP
//       interface would refuse. Never asked at approve: the fingerprint and the service are.
//   gather(caller, args) → { subject, facts, policyFacts }
//       Reads the subject now. `facts` is the fingerprint an approval request is made on and an
//       approved run is compared against; `policyFacts` is what the interface's policy decides on.
//   admit?(args, gathered)
//       Throws the refusal a call is answered with before the policy is asked (a call the tool is
//       not for). Asked at the call alone, never at approve: there the fingerprint covers what it
//       checks (STALE when it moved).
//   act(args, { by, audit, executionId, gathered }) → { status, says, output, audited?, refusal?,
//       again? }
//       The mutation, through the service its route calls, with the action-audit context.
//       `audited: true` when the service already wrote the act's `agent` context on its own line;
//       otherwise the mechanism writes the act's one line, `agent.action_taken`. `refusal` is the
//       service's code for a refused or failed act, recorded on an approved request's outcome.
//       `again: true` on an act alone that found its facts moved (or no longer what its policy
//       decided on): the mechanism gathers and decides again, once, and that second decision
//       stands — acting alone, or filing the request. The first attempt writes no line.
//   effectOf?(args, execution) → ApprovalEffect
//       Whether an approved execution already took effect (recovery asks it); default `not_done`,
//       for a mutation that is idempotent by its execution id.
//   describe(args, facts) → the call in words, for the approval page and the `needs_approval`
//       summary; `facts` is the fingerprint the request was made on.
//   aloneExecutionId?(args, gathered) → the execution id an act alone runs under; default a new
//       uuid.
//
// Called by a System, the tool gathers, asks the policy and then either
//   - acts at once, as the operations System (`actorId` → `system:<id>`), with
//     `ActionAuditContext { decision: 'alone', requestedBy: 'system:<id>', approvedBy: null,
//     requestId: null, executionId }`, and answers what it did; or
//   - stores the call (`getApprovalService().request`) and answers `needs_approval` with the link,
//     plus the policy's reason.
// A person through a conversation (11-rogo-toolsets, A2) never acts alone: the catalog's `request`
// files every call, with `requestedBy` `via:<conversationId>:<sub>` and the stored `via`
// (`{ conversationId, model }`), and the conversation shows it as a card.
// A person in their editor is asked by the client before every act. The catalog's editor-only
// `perform` files the same request with `requestedBy` `via:editor:<client>:<sub>` and
// `via: { editor: client }`, then approves it immediately as that sub through the executor below.
// The audit is `decision: 'approval'`, `approvedBy: sub`; it is the person's action, including when
// the System policy would have asked for approval. Conversations still wait for a card click.
// Approved, the stored call runs through the tool's executor: it gathers again, compares the
// stored fingerprint (`assertFactsUnchanged`, STALE when it moved), and acts as the requester — the
// System, or the person through the model with the stored `via` — with `decision: 'approval'`, the
// approving person, the request id and the claim's execution id. A refusal or failure of the act is a failed request, nothing done, carrying the
// act's `refusal`. A refusal thrown while gathering again (the subject gone, or no longer the
// customer's) is a failed request too, nothing done and no audit line, carrying the code the
// interface's `gatherRefusalOf` names; an interface without one leaves the throw unclassified
// (the approval asks `effectOf`). The policy is not asked again: the person decided.

import {
  type ActPreview,
  type NeedsApprovalResult,
  reversibleActResultSchema,
} from '@rogo/api-schemas';
import type { ZodObject, z } from 'zod';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ActionAuditContext } from '../../../shared/core/domain/action-audit.js';
import {
  headlessRunIdOf,
  type PersonViaModelActor,
  type SystemActor,
  type ToolCaller,
} from '../../../shared/core/domain/actor.js';
import { inConversation, inEditor } from '../../../shared/core/domain/tool-caller.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import type { ApprovalSubject } from '../../core/agent-approvals/ApprovalRequests.port.js';
import { getApprovalService } from '../../core/agent-approvals/ApprovalService.js';
import { actRoute } from '../../core/agent-approvals/act-route.js';
import {
  type ApprovalEffect,
  type ApprovalExecution,
  ApprovalExecutionError,
  type ApprovalExecutor,
  assertFactsUnchanged,
} from '../../core/agent-approvals/executors.js';
import type {
  CatalogAct,
  CatalogActRequested,
  CatalogActVerdict,
} from '../../core/agent-toolsets/Toolsets.port.js';
import {
  type ActOutcome,
  aloneAudit,
  auditAct,
  describer,
  executorOf,
  fileAct,
  requesterOf,
  runsAtOnce,
} from './act-steps.js';

export { type ActOutcome, registerActToolExecutors } from './act-steps.js';

export type PolicyDecision = 'alone' | 'approval';

export interface PolicyVerdict {
  decision: PolicyDecision;
  // Why, in a sentence a model passes on.
  reason: string;
}

// Every act tool's arguments carry the agent's reason.
export interface ActArgs {
  reason: string;
}

export interface Gathered<PolicyFacts> {
  subject: ApprovalSubject;
  // The fingerprint an approval request is made on and an approved run is compared against.
  facts: Record<string, unknown>;
  policyFacts: PolicyFacts;
}

export interface ActContext<PolicyFacts> {
  // Who acts: the operations System that called the tool (or filed the request), or the person
  // through a model whose approved request it is (11-rogo-toolsets, A2).
  by: ToolCaller;
  audit: ActionAuditContext;
  executionId: string;
  // What `gather` read, right before the act.
  gathered: Gathered<PolicyFacts>;
}

export interface ActToolDefinition<Name extends string, PolicyFacts, S extends ZodObject> {
  personOnly?(args: z.infer<S>): boolean | Promise<boolean>;
  name: Name;
  description: string;
  input: S;
  preflight?(caller: ToolCaller, args: z.infer<S>, viewer: Viewer): Promise<void>;
  gather(caller: ToolCaller, args: z.infer<S>, viewer: Viewer): Promise<Gathered<PolicyFacts>>;
  admit?(args: z.infer<S>, gathered: Gathered<PolicyFacts>): void;
  act(args: z.infer<S>, context: ActContext<PolicyFacts>, viewer: Viewer): Promise<ActOutcome>;
  effectOf?(args: z.infer<S>, execution: ApprovalExecution): Promise<ApprovalEffect>;
  describe(args: z.infer<S>, facts: Record<string, unknown>): string;
  aloneExecutionId?(args: z.infer<S>, gathered: Gathered<PolicyFacts>): string;
}

// What the agent gets back when the tool acted alone, before the interface's subject fields.
export interface ActedAnswer {
  status: ActOutcome['status'];
  decision: 'alone';
  policy: string;
  says: string;
  executionId: string;
  output: unknown;
}

// What the agent gets back: the act (with the interface's subject fields), or the request.
export type ActAnswer<Extra> = (ActedAnswer & Extra) | (NeedsApprovalResult & { policy: string });

export interface ActTool<Name extends string, PolicyFacts, Extra> {
  readonly name: Name;
  readonly description: string;
  readonly input: ZodObject;
  // The tool as the MCP table runs it (args already parsed by `input`).
  run(system: SystemActor, args: never, viewer: Viewer): Promise<ActAnswer<Extra>>;
  // Its approval executor; one object per tool, so registering twice is a no-op.
  readonly executor: ApprovalExecutor;
  // The decision alone, for a caller that wants to know without acting.
  decide(
    caller: ToolCaller,
    args: never,
    viewer: Viewer,
  ): Promise<{ verdict: PolicyVerdict; gathered: Gathered<PolicyFacts> }>;
  // The tool as the toolset catalog holds it (_plans/mvp-rework/11-rogo-toolsets.md, R3, A2): the
  // policy's word and the request after the same preflight `run` makes. Conversations use the
  // request on their card; an editor's `perform` immediately approves it as the person after the
  // client's confirmation. Its args are raw (parsed by `input` here).
  readonly catalog: CatalogAct;
}

// What an interface binds the mechanism to.
export interface ActInterface<Name extends string, PolicyFacts, Extra> {
  policyOf(tool: Name, facts: PolicyFacts): PolicyVerdict;
  // The fields an acted answer names its subject by (the change request interface's
  // `changeRequestId`, the work tracking interface's `subject`).
  resultOf(subject: ApprovalSubject): Extra;
  // A throw of `gather` at approve that is a refusal, in the words and code its route answers;
  // null for anything else. Left out, every such throw is unclassified.
  gatherRefusalOf?(error: unknown): GatherRefusal | null;
}

export interface GatherRefusal {
  says: string;
  refusal: string;
}

export function actTool<Name extends string, PolicyFacts, Extra, S extends ZodObject>(
  bound: ActInterface<Name, PolicyFacts, Extra>,
  definition: ActToolDefinition<Name, PolicyFacts, S>,
): ActTool<Name, PolicyFacts, Extra> {
  type Args = z.infer<S> & ActArgs;
  const { name } = definition;

  const decide = async (caller: ToolCaller, args: Args, viewer: Viewer) => {
    const gathered = await definition.gather(caller, args, viewer);
    definition.admit?.(args, gathered);
    return { verdict: bound.policyOf(name, gathered.policyFacts), gathered };
  };

  const file = (
    by: ToolCaller,
    args: Args,
    gathered: Gathered<PolicyFacts>,
    verdict: PolicyVerdict,
  ) =>
    fileAct({
      name,
      by,
      subject: gathered.subject,
      args,
      facts: gathered.facts,
      reason: args.reason,
      policy: verdict.reason,
    });

  const actNow = async (
    by: ToolCaller,
    args: Args,
    gathered: Gathered<PolicyFacts>,
    policy: string,
    viewer: Viewer,
    { executionId, last }: { executionId?: string | undefined; last: boolean },
  ): Promise<(ActedAnswer & Extra) | 'again'> => {
    const audit = aloneAudit(name, by, args.reason, executionId);
    const outcome = await definition.act(
      args,
      { by, audit, executionId: audit.executionId, gathered },
      viewer,
    );
    if (outcome.again === true && !last) return 'again';
    auditAct(name, gathered.subject, audit, outcome);
    return {
      status: outcome.status,
      decision: 'alone',
      policy,
      says: outcome.says,
      ...bound.resultOf(gathered.subject),
      executionId: audit.executionId,
      output: outcome.output,
    };
  };

  // One decision and what follows it; `again` when the act alone asked to decide again.
  const attempt = async (
    system: SystemActor,
    args: Args,
    last: boolean,
    viewer: Viewer,
  ): Promise<ActAnswer<Extra> | 'again'> => {
    const { verdict, gathered } = await decide(system, args, viewer);
    if (actRoute({ way: 'system', decision: verdict.decision }) === 'request') {
      const { status, requestId, summary, approveUrl, policy } = await file(
        system,
        args,
        gathered,
        verdict,
      );
      return { status, requestId, summary, approveUrl, policy };
    }
    const executionId = definition.aloneExecutionId?.(args, gathered);
    return actNow(system, args, gathered, verdict.reason, viewer, { executionId, last });
  };

  const run = async (
    system: SystemActor,
    args: Args,
    viewer: Viewer,
  ): Promise<ActAnswer<Extra>> => {
    await definition.preflight?.(system, args, viewer);
    const first = await attempt(system, args, false, viewer);
    if (first !== 'again') return first;
    const second = await attempt(system, args, true, viewer);
    if (second === 'again') throw new Error('unreachable: the last attempt decides');
    return second;
  };

  // The catalog's handle: a System, or a person through a model (see `ActTool.catalog`).
  const catalog: CatalogAct = {
    ...(definition.personOnly !== undefined && {
      personOnly: async (_caller: ToolCaller, raw: unknown) =>
        definition.personOnly?.(definition.input.parse(raw ?? {})) ?? false,
    }),
    perform: async (by, raw, viewer: Viewer) => {
      const personOnly = (await catalog.personOnly?.(by, raw)) === true;
      if (runsAtOnce(by, { decision: 'approval', personOnly })) {
        const args = definition.input.parse(raw ?? {}) as Args;
        await definition.preflight?.(by, args, viewer);
        const { gathered } = await decide(by, args, viewer);
        return actNow(
          by,
          args,
          gathered,
          'This Ask has full access: the person authorized immediate audited acts.',
          viewer,
          { last: true },
        );
      }
      if (!inEditor(by)) throw new Error('unreachable: only an editor files and approves');
      const filed = await catalog.request(by, raw, viewer);
      const { request } = await getApprovalService().approve(filed.requestId, by.sub, viewer);
      return {
        status: request.status,
        decision: 'approval',
        requestId: request.id,
        executionId: request.executionId,
        ...bound.resultOf(request.subject),
        result: request.result,
      };
    },
    decide: async (caller, raw, viewer: Viewer) => {
      const { verdict } = await decide(caller, definition.input.parse(raw ?? {}) as Args, viewer);
      return verdict;
    },
    request: async (by, raw, viewer: Viewer): Promise<CatalogActRequested> => {
      const args = definition.input.parse(raw ?? {}) as Args;
      await definition.preflight?.(by, args, viewer);
      const { verdict, gathered } = await decide(by, args, viewer);
      return file(by, args, gathered, verdict);
    },
  };

  // Gathers again at approve; a refusal the interface classifies is the request's failure.
  const regather = async (
    by: ToolCaller,
    args: Args,
    viewer: Viewer,
  ): Promise<Gathered<PolicyFacts>> => {
    try {
      return await definition.gather(by, args, viewer);
    } catch (error) {
      const refused = bound.gatherRefusalOf?.(error) ?? null;
      if (refused === null) throw error;
      throw new ApprovalExecutionError(refused.says, undefined, refused.refusal);
    }
  };

  const argsOf = (raw: unknown): Args => definition.input.parse(raw) as Args;

  const executor = executorOf<Args>({
    name,
    parse: argsOf,
    describe: describer(name, definition.input, (args, facts) => definition.describe(args, facts)),
    actsAs: ({ request }) => requesterOf(request),
    requesters: 'neither a System nor a person through a model',
    run: async (args, by, audit, execution, viewer) => {
      const gathered = await regather(by, args, viewer);
      assertFactsUnchanged(execution.request.facts, gathered.facts);
      const { executionId } = execution;
      const outcome = await definition.act(args, { by, audit, executionId, gathered }, viewer);
      return { outcome, subject: gathered.subject };
    },
    effectOf: async (execution) => {
      if (definition.effectOf === undefined) return { status: 'not_done' };
      return definition.effectOf(argsOf(execution.request.args), execution);
    },
  });

  return {
    name,
    description: definition.description,
    input: definition.input,
    run: (system, args, viewer: Viewer) => run(system, args, viewer),
    executor,
    decide: (caller, args, viewer: Viewer) => decide(caller, args, viewer),
    catalog,
  };
}

const PERSON_POLICY: CatalogActVerdict = {
  decision: 'approval',
  reason: 'A person approves every act asked for in a conversation.',
};

export interface PersonActDefinition<S extends ZodObject> {
  readonly name: string;
  readonly input: S;
  readonly policy?: CatalogActVerdict;
  readonly reversible?: boolean;
  preview?(args: z.infer<S>): ActPreview | undefined;
  beforeUndo?(caller: ToolCaller, args: z.infer<S>): Promise<void>;
  replayUndo?(
    caller: ToolCaller,
    args: z.infer<S>,
    viewer: Viewer,
  ): Promise<{ output: unknown } | null>;
  // The runner the table already runs, for any caller.
  run(caller: ToolCaller, args: z.infer<S>, viewer: Viewer): Promise<unknown>;
  // What the request is about: a change request or a work item, as the approval page shows it.
  subjectOf(caller: ToolCaller, args: z.infer<S>, viewer: Viewer): Promise<ApprovalSubject>;
  // The fingerprint a conversation's request is filed on, read again at approve: facts that moved
  // refuse the approval STALE. Left out, the request carries none.
  gather?(caller: ToolCaller, args: z.infer<S>, viewer: Viewer): Promise<Record<string, unknown>>;
  // The call in words, for the card and the approval page; `facts` is the fingerprint it was filed
  // on, when the definition gathers one.
  describe(args: z.infer<S>, facts?: Record<string, unknown>): string;
  // The call as it is filed, when it is reshaped first (`work_item_create`'s "Other fields"): the
  // card, the stored request and the run all see these args. Left out, the parsed args.
  prepare?(args: z.infer<S>): z.infer<S>;
}

export interface PersonAct {
  readonly name: string;
  readonly catalog: CatalogAct;
  readonly executor: ApprovalExecutor;
}

function undoneBy(by: ToolCaller): void {
  if (!inConversation(by))
    throw new HttpError(403, 'PERSON_ONLY', 'Undo is a person’s action in a conversation.');
}

export function personAct<S extends ZodObject>(definition: PersonActDefinition<S>): PersonAct {
  type Args = z.infer<S>;
  const { name } = definition;
  const policy = definition.policy ?? PERSON_POLICY;
  const reversible = definition.reversible === true;
  if (policy.decision === 'alone' && !reversible)
    throw new Error(`${name}: an alone act must declare reversible:true`);
  const parse = (raw: unknown): Args => definition.input.parse(raw ?? {});
  const prepared = (raw: unknown): Args => {
    const parsed = parse(raw);
    return definition.prepare === undefined ? parsed : definition.prepare(parsed);
  };

  const actNow = async (
    by: ToolCaller,
    args: Args,
    viewer: Viewer,
    { reason, before }: { reason: string; before?: () => Promise<void> },
  ): Promise<unknown> => {
    const subject = await definition.subjectOf(by, args, viewer);
    await before?.();
    const output = await definition.run(by, args, viewer);
    if (before === undefined && policy.decision === 'alone')
      reversibleActResultSchema.parse(output);
    const says = definition.describe(args);
    auditAct(name, subject, aloneAudit(name, by, reason), { status: 'done', says, output });
    return output;
  };

  const catalog: CatalogAct = {
    reversible,
    decide: () => Promise.resolve(policy),
    ...(reversible && {
      undo: async (by: ToolCaller, raw: unknown, viewer: Viewer) => {
        undoneBy(by);
        const args = prepared(raw);
        return actNow(by, args, viewer, {
          reason: 'The person chose Undo.',
          before: async () => definition.beforeUndo?.(by, args),
        });
      },
    }),
    ...(reversible &&
      definition.replayUndo !== undefined && {
        replayUndo: async (by: ToolCaller, raw: unknown, viewer: Viewer) => {
          undoneBy(by);
          return definition.replayUndo?.(by, prepared(raw), viewer) ?? null;
        },
      }),
    request: async (by, raw, viewer: Viewer) => {
      const args = prepared(raw);
      const subject = await definition.subjectOf(by, args, viewer);
      const facts = (await definition.gather?.(by, args, viewer)) ?? {};
      return fileAct({
        name,
        by,
        subject,
        args,
        facts,
        reason: definition.describe(args, facts),
        policy: policy.reason,
        preview: definition.preview?.(args),
        filedArgs: definition.prepare === undefined ? undefined : args,
      });
    },
    perform: async (by, raw, viewer: Viewer) => {
      if (!runsAtOnce(by, { decision: policy.decision, reversible }))
        return definition.run(by, parse(raw), viewer);
      const args = prepared(raw);
      return actNow(by, args, viewer, { reason: definition.describe(args) });
    },
  };

  const executor = executorOf<Args>({
    name,
    parse,
    describe: describer(name, definition.input, (args, facts) => definition.describe(args, facts)),
    actsAs: approverOf,
    requesters: 'not a person through a model',
    run: async (args, by, _audit, { request }, viewer) => {
      if (definition.gather !== undefined)
        assertFactsUnchanged(request.facts, await definition.gather(by, args, viewer));
      return {
        outcome: await outcomeOf(by, args, request.facts, viewer),
        subject: request.subject,
      };
    },
    effectOf: () => Promise.resolve({ status: 'not_done' }),
  });

  const outcomeOf = async (
    by: ToolCaller,
    args: Args,
    facts: Record<string, unknown>,
    viewer: Viewer,
  ): Promise<ActOutcome> => {
    const says = definition.describe(args, facts);
    try {
      return { status: 'done', says, output: await definition.run(by, args, viewer) };
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      return { status: 'refused', says: error.message, output: null, refusal: error.code };
    }
  };

  return { name, catalog, executor };
}

function approverOf({ request, approvedBy }: ApprovalExecution): PersonViaModelActor | null {
  const by = requesterOf(request);
  if (by?.kind !== 'system') return by;
  const runId = headlessRunIdOf(by);
  return runId === null ? null : { kind: 'person_via_model', way: 'run', sub: approvedBy, runId };
}
