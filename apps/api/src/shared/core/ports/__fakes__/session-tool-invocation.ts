// Runs one hosted session tool the way every adapter does — the handler with
// a per-call context, its return value as the result, a thrown error as the
// corrective error the model self-repairs from. Shared by the fake session
// runner and the fake headless runner so the two host the same seam.

import { errorMessage } from '@rogo/api-schemas/primitives';
import type {
  SessionToolContext,
  SessionToolDefinition,
  SessionToolServer,
} from '../../../../agent-execution/core/ports/session-tools.js';

// What invokeSessionTool observed — a result, or a handler error (the
// corrective channel a gate denial travels on too).
export type FakeToolInvocation =
  | { outcome: 'result'; value: unknown }
  | { outcome: 'error'; message: string };

// The tool a fake call names (_plans/mvp-rework/11-rogo-toolsets.md, R1): a `sessionTools` tool by
// its bare name (`submit_design`, as every existing spec calls it), a mounted toolset's tool by its
// wire name only (`mcp__rogo-cr__explain_cr`) — bare names collide across toolsets
// (`work_item_propose` is in `rogo` and `rogo-ops`).
export function findHostedTool(
  sessionTools: SessionToolServer | undefined,
  toolsets: readonly SessionToolServer[] | undefined,
  name: string,
): SessionToolDefinition | undefined {
  const own = sessionTools?.tools.find((t) => t.name === name);
  if (own !== undefined) return own;
  for (const server of toolsets ?? []) {
    const def = server.tools.find((t) => `mcp__${server.serverName}__${t.name}` === name);
    if (def !== undefined) return def;
  }
  return undefined;
}

export async function invokeSessionTool(
  server: SessionToolServer | undefined,
  name: string,
  input: Record<string, unknown>,
  ctx: SessionToolContext,
  toolsets?: readonly SessionToolServer[],
): Promise<FakeToolInvocation> {
  const def = findHostedTool(server, toolsets, name);
  if (!def) throw new Error(`no session tool named ${name}`);
  try {
    const value = await def.handler(input, ctx);
    return { outcome: 'result', value };
  } catch (error) {
    return { outcome: 'error', message: errorMessage(error) };
  }
}
