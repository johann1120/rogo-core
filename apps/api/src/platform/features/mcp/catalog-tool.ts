// One table row as the toolset catalog holds it (_plans/mvp-rework/11-rogo-toolsets.md, R3): the
// HTTP MCP's name, description and shape, the table's `TOOL_META` row, and a `run` that takes any
// caller. Shared by the four tables (`rogo-cr`, `rogo-work`, `rogo`, `rogo-ops`) so each says the
// same caller rules: reads run where offered; shared card acts use `CatalogAct`, with a card in
// conversations and immediate self-approval in an editor. A card-less act runs directly for an
// editor only, after its client's confirmation. System-only rows and editor-only reads refuse
// other personal callers before parsing. Each System retains its existing runner and policy.

import type { ZodObject } from 'zod';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { SystemActor, ToolCaller } from '../../../shared/core/domain/actor.js';
import { hasFullAskAccess } from '../../../shared/core/domain/ask-access.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import type { CatalogAct, CatalogTool, ToolMeta } from '../../core/agent-toolsets/Toolsets.port.js';
import type { StatelessTool } from './stateless-server.js';

// A table's entry: its description and its runner, and on an act tool built on the shared act
// mechanism, the catalog's handle. A runner exposed to a person takes `ToolCaller` and preserves
// its System path; rows reserved for Systems keep their own System type.
export interface TableEntry {
  readonly description: string;
  readonly run: (
    caller: never,
    args: never,
    viewer: Viewer,
    signal?: AbortSignal,
  ) => Promise<unknown>;
  readonly catalog?: CatalogAct;
}

// Whether a person through a model may call the row's `run`.
export function servesPeople(meta: ToolMeta, caller: ToolCaller): boolean {
  if (hasFullAskAccess(caller)) return true;
  return (
    meta.callers === 'any' &&
    (!meta.editorOnly || (caller.kind === 'person_via_model' && caller.way === 'editor')) &&
    (meta.effect === 'read' ||
      (!meta.card && caller.kind === 'person_via_model' && caller.way === 'editor'))
  );
}

// The refusal for a System-only row, a disallowed direct act, or an editor-only read in a conversation.
export function systemsOnly(tool: string, meta: ToolMeta): HttpError {
  const why =
    meta.effect === 'act' && meta.callers === 'any'
      ? `${tool} acts only through a request a person approves`
      : `${tool} is for a System`;
  return new HttpError(403, 'SYSTEMS_ONLY', why, undefined, { retriable: false });
}

export function catalogTool(
  name: string,
  meta: ToolMeta,
  entry: TableEntry,
  schema: ZodObject,
): CatalogTool {
  const runner = entry.run as (
    caller: ToolCaller | SystemActor,
    args: unknown,
    viewer: Viewer,
    signal?: AbortSignal,
  ) => Promise<unknown>;
  return {
    name,
    description: entry.description,
    inputShape: schema.shape,
    // A loose schema (`z.looseObject`) lets keys outside its shape through to the runner.
    ...(schema.def.catchall !== undefined && { looseInput: true }),
    ...meta,
    run: async (caller, args, call) => {
      if (caller.kind !== 'system' && !servesPeople(meta, caller)) throw systemsOnly(name, meta);
      return runner(caller, schema.parse(args ?? {}), call.viewer, call.signal);
    },
    ...(entry.catalog !== undefined && { act: entry.catalog }),
  };
}

export function systemTools<S extends SystemActor>(
  tools: readonly CatalogTool[],
  viewer: Viewer,
): StatelessTool<S>[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputShape: tool.inputShape,
    ...(tool.looseInput === true && { looseInput: true }),
    run: (system: S, args: unknown, signal?: AbortSignal) =>
      tool.run(system, args, signal === undefined ? { viewer } : { viewer, signal }),
  }));
}

// A table's row by a name read from another table (a tool's meta, its input schema); a name with no
// row is a wiring mistake, said at once.
export function rowOf<T>(table: Readonly<Record<string, T>>, name: string, what: string): T {
  const row = new Map(Object.entries(table)).get(name);
  if (row === undefined) throw new Error(`no ${what} for ${name}`);
  return row;
}
