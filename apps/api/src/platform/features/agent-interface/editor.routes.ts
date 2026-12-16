// The editor way in (_plans/mvp-rework/14-skills-for-my-sessions.md, 3.3): `POST /api/agent-tools/mcp`,
// the Rogo tools a person reaches from their own Claude Code or Codex session through the `rogo-mcp`
// bridge: reads and acts as that person, with the client asking before every act. Shared acts file
// and immediately approve the person's request; card-less acts run directly. Conversations keep
// their approval cards, and Systems keep their existing policies and boundaries. One
// stateless MCP server per POST, on the helpers the System routes are served with
// (`stateless-server.ts`).
//
//   Who      a person only: the route declares no `allowsSystems()`, so `guardSystems` refuses
//            every System `SYSTEM_NOT_ALLOWED`. The caller is 11's `person via editor`,
//            `via:editor:<client>:<sub>`, the client from the `x-rogo-client` header (one of
//            `editorClientSchema`; missing or unknown → 400 `VALIDATION_FAILED`).
//   What     every tool a person may meet (`editor-tools.ts`) of the catalog's toolsets, offered by 12's
//            guard in its editor form (the person's grants, read per POST) and checked again on
//            every call (customer pinned per call, subjects held, result through `redactForModel`).
//   Log      `editor_tools.call` `{ tool, personId, actor, ms, ok }` per call; a 5xx under
//            `agent_tools.failed`.

import { editorClientSchema } from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';

import {
  callGuarded,
  exposedShape,
  type GuardContext,
  type GuardWay,
  offeredTools,
  ToolErrorForModel,
  ToolRefusedError,
} from '../../../agent-execution/core/conversations/tool-guard.js';
import { PeopleBook } from '../../../agent-execution/core/domain/model-redaction.js';
import { getLogger } from '../../../logger.js';
import { actorId, type PersonViaEditor } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { getToolset, type ToolRefusal, toolsets } from '../../core/agent-toolsets/Toolsets.port.js';
import { type StatelessTool, serve, statelessServer } from '../mcp/stateless-server.js';
import { actorOf } from '../middleware/actor.js';

import { editorCandidates } from './editor-tools.js';

export const editorToolsRouter: ExpressRouter = Router();

// What the guard's refusal answers with, as the System routes' statuses would.
const STATUS_OF: ReadonlyMap<string, number> = new Map([
  ['FORBIDDEN', 403],
  ['NOT_FOUND', 404],
  ['VALIDATION_FAILED', 400],
  ['UNAVAILABLE', 503],
  ['INTERNAL', 500],
]);

// A guarded call's failure, as a tool error the client reads: the guard's refusal, or the toolset's
// own refusal the guard already mapped and redacted.
export function editorRefusalOf(error: unknown): ToolRefusal {
  if (error instanceof ToolRefusedError) {
    return { code: error.code, status: STATUS_OF.get(error.code) ?? 403, message: error.message };
  }
  if (error instanceof ToolErrorForModel) {
    const prefix = `${error.code}: `;
    const message = error.message.startsWith(prefix)
      ? error.message.slice(prefix.length)
      : error.message;
    return { code: error.code, status: STATUS_OF.get(error.code) ?? 400, message };
  }
  return { code: 'INTERNAL', status: 500, message: 'The tool failed; it is logged.' };
}

// The offered tools against the registered catalog: from the composition root once, so a name two
// toolsets both offer stops the boot instead of the first POST.
export function checkEditorTools(): void {
  editorCandidates(toolsets());
}

function clientOf(header: string | undefined): PersonViaEditor['client'] {
  const parsed = editorClientSchema.safeParse(header);
  if (!parsed.success) {
    throw new HttpError(
      400,
      'VALIDATION_FAILED',
      `x-rogo-client must be one of ${editorClientSchema.options.join(', ')}`,
      undefined,
      { retriable: false },
    );
  }
  return parsed.data;
}

editorToolsRouter.post('/mcp', async (req, res) => {
  const actor = actorOf(req);
  // `guardSystems` refuses a System before this runs; the narrowing is for the type.
  if (actor.kind !== 'person') throw new HttpError(403, 'SYSTEM_NOT_ALLOWED', 'A person only');
  const client = clientOf(req.header('x-rogo-client'));
  const { sub } = actor;
  const caller: PersonViaEditor = { kind: 'person_via_model', way: 'editor', sub, client };
  const way: GuardWay = { way: 'editor', client };
  const candidates = editorCandidates(toolsets());
  const refs = await offeredTools(sub, way, candidates);
  const offered = new Set(refs.map((ref) => `${ref.toolset}/${ref.tool}`));
  // One book per POST: the names a result gives other people, `you` for the caller.
  const ctx: GuardContext = { way, callerOf: () => sub, book: new PeopleBook(sub) };
  const tools: StatelessTool<PersonViaEditor>[] = candidates
    .filter(({ toolset, tool }) => offered.has(`${toolset}/${tool.name}`))
    .map(({ toolset, tool }) => ({
      name: tool.name,
      description: tool.description,
      inputShape: exposedShape(toolset, tool, way),
      ...(tool.looseInput === true && { looseInput: true }),
      run: (_caller: PersonViaEditor, args: unknown, signal?: AbortSignal) =>
        callGuarded(
          getToolset(toolset),
          tool,
          (args ?? {}) as Record<string, unknown>,
          signal === undefined ? ctx : { ...ctx, signal },
        ),
    }));
  const server = statelessServer<PersonViaEditor>({
    name: 'rogo-editor',
    system: caller,
    tools,
    errorOf: editorRefusalOf,
    failedEvent: 'agent_tools.failed',
    onCall: ({ tool, ms, ok, code }) => {
      getLogger().info(
        {
          tool,
          personId: sub,
          actor: actorId(caller),
          ms,
          ok,
          ...(code !== undefined && { code }),
        },
        'editor_tools.call',
      );
    },
  });
  await serve(server, req, res);
});
