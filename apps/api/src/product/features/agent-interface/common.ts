import type { ApprovalSubject, ProductSubjectRef, SubjectKind } from '@rogo/api-schemas';
import { type ZodObject, z } from 'zod';
import { registerApprovalExecutor } from '../../../platform/core/agent-approvals/executors.js';
import type { CatalogTool } from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import { personAct } from '../../../platform/features/agent-interface/act-tool.js';
import { catalogTool } from '../../../platform/features/mcp/catalog-tool.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ToolCaller } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { getProductReceipts } from '../../core/ports/ProductReceipts.port.js';
import { productReply } from '../product/http-errors.js';

export interface SubjectArgs {
  subjectKind: SubjectKind;
  productId?: string | undefined;
  projectId?: string | undefined;
  areaId?: string | undefined;
  ideaId?: string | undefined;
}
export interface DestinationArgs {
  toKind: SubjectKind;
  toProductId?: string | undefined;
  toProjectId?: string | undefined;
  toAreaId?: string | undefined;
  toIdeaId?: string | undefined;
}
export function refOf(args: SubjectArgs): ProductSubjectRef {
  const id = new Map<SubjectKind, string | undefined>([
    ['product', args.productId],
    ['project', args.projectId],
    ['area', args.areaId],
    ['idea', args.ideaId],
  ]).get(args.subjectKind);
  if (id === undefined)
    throw new HttpError(400, 'SUBJECT_REQUIRED', `Name the ${args.subjectKind}Id.`);
  return { kind: args.subjectKind, id };
}
export function destinationOf(args: DestinationArgs) {
  return refOf({
    subjectKind: args.toKind,
    ...(args.toProductId === undefined ? {} : { productId: args.toProductId }),
    ...(args.toProjectId === undefined ? {} : { projectId: args.toProjectId }),
    ...(args.toAreaId === undefined ? {} : { areaId: args.toAreaId }),
    ...(args.toIdeaId === undefined ? {} : { ideaId: args.toIdeaId }),
  });
}
export function argsOf(ref: ProductSubjectRef) {
  return { subjectKind: ref.kind, [`${ref.kind}Id`]: ref.id };
}
export function personOf(caller: ToolCaller): string {
  if (caller.kind === 'system')
    throw new HttpError(403, 'PERSON_ONLY', 'A person captures and edits product work.');
  return caller.sub;
}
export function writeOf<T extends { customerId: string; opId: string }>(
  caller: ToolCaller,
  args: T,
) {
  return { ...args, by: personOf(caller) };
}
export function reversible(
  result: unknown,
  tool: string,
  args: Record<string, unknown>,
  preview?: { before: string; after: string },
) {
  return { result, undo: { tool, args }, ...(preview === undefined ? {} : { preview }) };
}
const undoScopeSchema = z.object({ customerId: z.uuid(), opId: z.string().min(1) });
function undoIntent(caller: ToolCaller, name: string, args: unknown) {
  const { customerId, opId } = undoScopeSchema.parse(args);
  return {
    customerId,
    opId: `${opId}:undo-intent`,
    by: personOf(caller),
    context: { tool: name, args },
  };
}
interface ActOptions<A> {
  alone?: boolean;
  replayReceipt?: string;
  inverse?: (caller: ToolCaller, args: unknown, viewer: Viewer) => Promise<unknown>;
  describe?: (args: A) => string;
}
export function act<S extends ZodObject>(
  name: string,
  description: string,
  input: S,
  run: (caller: ToolCaller, args: z.infer<S>, viewer: Viewer) => Promise<unknown>,
  subjectOf: (args: z.infer<S>) => ApprovalSubject,
  { alone = false, replayReceipt, inverse, describe }: ActOptions<z.infer<S>> = {},
): { tool: CatalogTool; register: () => void } {
  const handle = personAct<S>({
    name,
    input,
    reversible: true,
    ...(replayReceipt === undefined
      ? {}
      : {
          beforeUndo: async (caller, args) => {
            await productReply(async () => {
              const intent = undoIntent(caller, name, args);
              await getProductReceipts().remember(intent, { tool: name });
            });
          },
          replayUndo: (caller, args, viewer) =>
            productReply(async () => {
              const intent = undoIntent(caller, name, args);
              const { opId } = undoScopeSchema.parse(args);
              const [authorized, completed] = await Promise.all([
                getProductReceipts().get(intent.customerId, intent.opId),
                getProductReceipts().get(intent.customerId, opId),
              ]);
              if (authorized === null || completed?.command !== replayReceipt) return null;
              // The immutable intent verifies tool, normalized args, actor and customer. The actual
              // service then verifies its own command/payload receipt before replaying any result.
              await getProductReceipts().remember(intent, authorized.answer);
              return { output: await run(caller, args, viewer) };
            }),
        }),
    ...(alone
      ? {
          policy: {
            decision: 'alone' as const,
            reason: 'A reversible product edit; Undo keeps the previous value.',
          },
        }
      : {}),
    run: (caller, args, viewer) => productReply(() => run(caller, args, viewer)),
    subjectOf: (_caller, args) => Promise.resolve(subjectOf(args)),
    describe: describe ?? (() => name.replaceAll('_', ' ')),
  });
  return {
    tool: catalogTool(
      name,
      { effect: 'act', card: true, callers: 'any' },
      {
        description,
        run,
        catalog: inverse ? { ...handle.catalog, undo: inverse } : handle.catalog,
      },
      input,
    ),
    register: () => {
      registerApprovalExecutor(name, handle.executor);
    },
  };
}

export async function rememberBefore<T>(
  caller: ToolCaller,
  args: { customerId: string; opId: string },
  read: () => Promise<T>,
): Promise<T> {
  const input = {
    customerId: args.customerId,
    opId: `${args.opId}:before`,
    by: personOf(caller),
    context: args,
  };
  const prior = await getProductReceipts().get(input.customerId, input.opId);
  return (await getProductReceipts().remember(
    input,
    prior === null ? await read() : prior.answer,
  )) as T;
}
