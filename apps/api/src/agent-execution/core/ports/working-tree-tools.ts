// The tools a run reads its working tree with where its harness has none of its own: Rogo's
// `read_file`, `search_files` and `list_files`, bound to the directory the run works in. Decided
// where a launch is built, from the harness's own declaration (`LaunchProfile.untranslatedTools`)
// and what the run is permitted — never by a contract, so every run that reads code is covered.

import type {
  SessionToolDefinition,
  SessionToolResponseLimit,
  SessionToolServer,
} from './session-tools.js';

/** The reading tools of Rogo's vocabulary a working-tree tool stands in for. */
export const WORKING_TREE_READS = ['Read', 'Grep', 'Glob'] as const;

/** The server the tools are served on when the run hosts no other. */
export const WORKING_TREE_SERVER = 'rogo_files';

/** The tools over one directory, built by the composition root. */
export type WorkingTreeTools = (
  cwd: string,
  limit?: SessionToolResponseLimit,
) => SessionToolDefinition[];

export interface ToolPermissions {
  // The built-in tools the run may use; null: all of them.
  readonly tools: readonly string[] | null;
  readonly disallowedTools: readonly string[];
}

/** Whether the run is permitted a reading tool its harness has no tool of its own for. */
export function needsWorkingTreeTools(
  untranslated: ReadonlyMap<string, string>,
  run: ToolPermissions,
): boolean {
  return WORKING_TREE_READS.some(
    (tool) =>
      untranslated.has(tool) &&
      (run.tools === null || run.tools.includes(tool)) &&
      !run.disallowedTools.includes(tool),
  );
}

/**
 * The run's server with the working-tree tools on it: beside its own tools, one it already mounts
 * under the same name kept; a server of their own when the run hosts none. A server that reads
 * files is no longer data only.
 */
export function withWorkingTreeTools(
  server: SessionToolServer | undefined,
  tools: readonly SessionToolDefinition[],
): SessionToolServer {
  if (server === undefined) return { serverName: WORKING_TREE_SERVER, tools: [...tools] };
  const own = new Set(server.tools.map((tool) => tool.name));
  const added = tools.filter((tool) => !own.has(tool.name));
  if (added.length === 0) return server;
  return {
    serverName: server.serverName,
    ...(server.responseLimit !== undefined && { responseLimit: server.responseLimit }),
    tools: [...server.tools, ...added],
  };
}
