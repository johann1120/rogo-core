// A card for a tool that acts as the person who calls it (_plans/cr-assist-all-tools.md): the
// runner every caller already uses — a System's, the person's editor's — kept as it is, and a
// conversation's call filed as an approval request, its card. Approved, the stored call runs the
// same runner as the person through the model the request stored (`requesterOf`), with the act's
// one audit line. A definition may allow a reversible act with stored Undo; the default asks for approval. No fingerprint
// by default: the runner reads its subject itself at approve and refuses as its route does — a
// refusal is the failed request's, carrying the route's code. A definition that names `gather`
// (`plan_file`, _plans/plans-in-rogo-work-units.md 5.7) files its request on that fingerprint and
// is refused STALE at approve when it moved (`assertFactsUnchanged`), as the HTTP act tools are.
//
// The editor's `perform` runs the runner directly, as the card-less row did: the client asked the
// person already. Recovery of an interrupted execution finds nothing done (`not_done`) and runs
// the call again; the runners create or ask, so a crash between the call and its record can repeat
// it once.

import { randomUUID } from 'node:crypto';

import {
  type ActPreview,
  type ApprovalSubject,
  reversibleActResultSchema,
} from '@rogo/api-schemas';
import type { ZodObject, z } from 'zod';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ActionAuditContext } from '../../../shared/core/domain/action-audit.js';
import { actorId, type ToolCaller } from '../../../shared/core/domain/actor.js';
import { hasFullAskAccess } from '../../../shared/core/domain/ask-access.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { getApprovalService } from '../../core/agent-approvals/ApprovalService.js';
import {
  ApprovalExecutionError,
  type ApprovalExecutor,
  assertFactsUnchanged,
} from '../../core/agent-approvals/executors.js';
import type { CatalogAct, CatalogActVerdict } from '../../core/agent-toolsets/Toolsets.port.js';
import { auditAct, requesterOf, viaOf } from './act-tool.js';

const POLICY: CatalogActVerdict = {
  decision: 'approval',
  reason: 'A person approves every act asked for in a conversation.',
};

export interface PersonCardActDefinition<S extends ZodObject> {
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

export interface PersonCardAct {
  readonly name: string;
  readonly catalog: CatalogAct;
  readonly executor: ApprovalExecutor;
}

export function personCardAct<S extends ZodObject>(
  definition: PersonCardActDefinition<S>,
): PersonCardAct {
  const { name } = definition;
  const policy = definition.policy ?? POLICY;
  if (policy.decision === 'alone' && definition.reversible !== true)
    throw new Error(`${name}: an alone act must declare reversible:true`);
  const parse = (raw: unknown): z.infer<S> => definition.input.parse(raw ?? {});

  const catalog: CatalogAct = {
    reversible: definition.reversible === true,
    decide: () => Promise.resolve(policy),
    ...(definition.reversible === true && {
      undo: async (by: ToolCaller, raw: unknown, viewer: Viewer) => {
        if (by.kind !== 'person_via_model' || by.way !== 'conversation')
          throw new HttpError(403, 'PERSON_ONLY', 'Undo is a person’s action in a conversation.');
        const parsed = parse(raw);
        const args = definition.prepare === undefined ? parsed : definition.prepare(parsed);
        const subject = await definition.subjectOf(by, args, viewer);
        await definition.beforeUndo?.(by, args);
        const output = await definition.run(by, args, viewer);
        auditAct(
          name,
          subject,
          {
            tool: name,
            decision: 'alone',
            reason: 'The person chose Undo.',
            requestedBy: actorId(by),
            approvedBy: null,
            requestId: null,
            executionId: randomUUID(),
            via: { conversationId: by.conversationId, model: by.model },
          },
          { status: 'done', says: definition.describe(args), output },
        );
        return output;
      },
    }),
    ...(definition.reversible === true &&
      definition.replayUndo !== undefined && {
        replayUndo: async (by: ToolCaller, raw: unknown, viewer: Viewer) => {
          if (by.kind !== 'person_via_model' || by.way !== 'conversation')
            throw new HttpError(403, 'PERSON_ONLY', 'Undo is a person’s action in a conversation.');
          const parsed = parse(raw);
          const args = definition.prepare === undefined ? parsed : definition.prepare(parsed);
          return definition.replayUndo?.(by, args, viewer) ?? null;
        },
      }),
    request: async (by, raw, viewer: Viewer) => {
      const parsed = parse(raw);
      const args = definition.prepare === undefined ? parsed : definition.prepare(parsed);
      const subject = await definition.subjectOf(by, args, viewer);
      const facts = (await definition.gather?.(by, args, viewer)) ?? {};
      const via = viaOf(by);
      const { result, request, created } = await getApprovalService().request({
        subject,
        tool: name,
        args: { ...args },
        facts,
        reason: definition.describe(args, facts),
        requestedBy: actorId(by),
        ...(via !== null && { via }),
      });
      const preview = definition.preview?.(args);
      return {
        status: 'needs_approval',
        requestId: result.requestId,
        summary: result.summary,
        approveUrl: result.approveUrl,
        policy: policy.reason,
        ...(preview !== undefined && { preview }),
        expiresAt: request.expiresAt,
        created,
        ...(definition.prepare !== undefined && { filedArgs: { ...args } }),
      };
    },
    perform: async (by, raw, viewer: Viewer) => {
      if (
        hasFullAskAccess(by) ||
        (by.kind === 'person_via_model' &&
          by.way === 'conversation' &&
          policy.decision === 'alone' &&
          definition.reversible === true)
      ) {
        const parsed = parse(raw);
        const args = definition.prepare === undefined ? parsed : definition.prepare(parsed);
        const subject = await definition.subjectOf(by, args, viewer);
        const output = await definition.run(by, args, viewer);
        if (policy.decision === 'alone') reversibleActResultSchema.parse(output);
        const via = viaOf(by);
        auditAct(
          name,
          subject,
          {
            tool: name,
            decision: 'alone',
            ...(hasFullAskAccess(by) && { access: 'full' as const }),
            reason: definition.describe(args),
            requestedBy: actorId(by),
            approvedBy: null,
            requestId: null,
            executionId: randomUUID(),
            ...(via !== null && { via }),
          },
          { status: 'done', says: definition.describe(args), output },
        );
        return output;
      }
      if (by.kind !== 'person_via_model' || by.way !== 'editor') {
        throw new HttpError(
          403,
          'EDITOR_ONLY',
          'Only a person in their own editor performs an act.',
        );
      }
      return definition.run(by, parse(raw), viewer);
    },
  };

  const executor: ApprovalExecutor = {
    describe: (request) => {
      const parsed = definition.input.safeParse(request.args);
      return parsed.success ? definition.describe(parsed.data, request.facts) : name;
    },
    run: async (execution, viewer: Viewer) => {
      const by = requesterOf(execution.request);
      if (by === null || by.kind === 'system') {
        throw new ApprovalExecutionError(
          `The request was filed by ${execution.request.requestedBy}, not a person through a model; nothing was done.`,
        );
      }
      const args = parse(execution.request.args);
      if (definition.gather !== undefined) {
        assertFactsUnchanged(execution.request.facts, await definition.gather(by, args, viewer));
      }
      const audit: ActionAuditContext = {
        tool: name,
        decision: 'approval',
        reason: execution.request.reason,
        requestedBy: execution.request.requestedBy,
        approvedBy: execution.approvedBy,
        requestId: execution.request.id,
        executionId: execution.executionId,
        ...(execution.request.via !== null && { via: execution.request.via }),
      };
      const says = definition.describe(args, execution.request.facts);
      let output: unknown;
      try {
        output = await definition.run(by, args, viewer);
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        auditAct(name, execution.request.subject, audit, {
          status: 'refused',
          says: error.message,
          output: null,
          refusal: error.code,
        });
        throw new ApprovalExecutionError(error.message, undefined, error.code);
      }
      auditAct(name, execution.request.subject, audit, { status: 'done', says, output });
      return { status: 'done', says, output };
    },
    effectOf: () => Promise.resolve({ status: 'not_done' }),
  };

  return { name, catalog, executor };
}
