// One scripted tool call, made as a harness's tool host makes it: the tool found on the run's own
// server, its input checked against the tool's schema first (as the SDK checks it), the handler's
// return value its result, a thrown error its refusal.
//
// Shared by the two scripted runners — the headless one (`ScriptedHeadlessRunner`, the e2e doer and
// reviewer runs) and the hosted one (`ScriptedAgentSessionRunner`, the e2e conversations) — so a
// script's `tool` step means the same in both. Each runner hands its own context: the headless one
// has no viewer and no owner, the hosted one puts events on its stream and blocks on the person.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

import type {
  SessionToolContext,
  SessionToolDefinition,
  SessionToolServer,
} from '../../../../core/ports/session-tools.js';

// The tool's wire name, as a harness names it to the model (`mcp__<server>__<tool>`).
export function scriptToolWireName(server: SessionToolServer, tool: string): string {
  return `mcp__${server.serverName}__${tool}`;
}

// The server's tool a script names, by its bare name (`submit_design`) or its wire name. Undefined
// when the run hosts no such tool.
export function findScriptTool(
  server: SessionToolServer | undefined,
  name: string,
): SessionToolDefinition | undefined {
  if (server === undefined) return undefined;
  return server.tools.find(
    (tool) => tool.name === name || scriptToolWireName(server, tool.name) === name,
  );
}

// The tools a run hosts, for a message that names what it could have called: the run's own by bare
// name, a mounted toolset's by wire name.
export function hostedToolNames(
  server: SessionToolServer | undefined,
  toolsets: readonly SessionToolServer[] = [],
): string {
  const names = [
    ...(server?.tools.map((tool) => tool.name) ?? []),
    ...toolsets.flatMap((set) => set.tools.map((tool) => scriptToolWireName(set, tool.name))),
  ];
  return names.length === 0 ? '(none)' : names.join(', ');
}

// A hosted session's tool a script names (_plans/mvp-rework/11-rogo-toolsets.md, R1): the session's
// own (`sessionTools`) by bare or wire name, a mounted Rogo toolset's by wire name only
// (`mcp__rogo-work__explain_work_item`) — bare names collide across toolsets. With the server it is
// on, for the wire name the session shows.
export function findSessionScriptTool(
  sessionTools: SessionToolServer | undefined,
  toolsets: readonly SessionToolServer[] | undefined,
  name: string,
): { server: SessionToolServer; def: SessionToolDefinition } | undefined {
  const own = findScriptTool(sessionTools, name);
  if (own !== undefined && sessionTools !== undefined) return { server: sessionTools, def: own };
  for (const server of toolsets ?? []) {
    const def = server.tools.find((tool) => scriptToolWireName(server, tool.name) === name);
    if (def !== undefined) return { server, def };
  }
  return undefined;
}

export interface ScriptToolAnswer {
  // The result as the model would read it: a string as is, anything else as JSON.
  readonly text: string;
  // A schema failure, a thrown handler or a result carrying `isError: true`.
  readonly isError: boolean;
}

export async function callScriptTool(
  def: SessionToolDefinition,
  input: Record<string, unknown>,
  context: SessionToolContext,
): Promise<ScriptToolAnswer> {
  const parsed = z.object(def.inputSchema).safeParse(input);
  if (!parsed.success) return { text: parsed.error.message, isError: true };
  try {
    const result = await def.handler(parsed.data, context);
    const text = typeof result === 'string' ? result : JSON.stringify(result);
    const refused =
      typeof result === 'object' &&
      result !== null &&
      'isError' in result &&
      result.isError === true;
    return { text, isError: refused };
  } catch (error) {
    return { text: errorMessage(error), isError: true };
  }
}
