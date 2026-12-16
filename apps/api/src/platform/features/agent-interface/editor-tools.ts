// What a person's own editor is offered (_plans/mvp-rework/14-skills-for-my-sessions.md, "The editor
// way in"): every catalog tool a person may meet, reads and acts — the four toolsets' rows that are
// not a System's (`callers: 'any'`, offerable in 12's `TOOL_ACCESS`). The route (`editor.routes.ts`)
// hands these to the guard, which reads the person's grants on every POST and every call. The
// editor asks before every act. Shared acts file and immediately approve the person's request
// (`act.perform`); card-less acts run directly as that person. Conversations keep their cards.
//
// One MCP server serves them all, so a name is one tool: a name two toolsets both offer is a boot
// error (`editorCandidates`). The proposal names shared by two full toolsets are offered from
// `rogo` only; their `rogo-ops` copies remain System-only.
//
// Cost notes: `dispatch_check { fresh: true }` fetches the repository, and `similar_work` is a model
// call per use; 12 classifies both as reads, so they stay.

import type { ToolCandidate } from '../../../agent-execution/core/conversations/tool-guard.js';
import type { Toolset } from '../../core/agent-toolsets/Toolsets.port.js';
import { accessOf, offerable } from '../../core/agent-toolsets/tool-access.js';

// The registered toolsets' tools a person may be offered, in catalog order. A name two toolsets
// both offer is a wiring mistake said at once.
export function editorCandidates(registered: readonly Toolset[]): ToolCandidate[] {
  const servedBy = new Map<string, Toolset['id']>();
  const out: ToolCandidate[] = [];
  for (const toolset of registered) {
    for (const tool of toolset.tools) {
      const access = accessOf(toolset.id, tool.name);
      if (tool.callers !== 'any' || access === undefined || !offerable(access)) continue;
      const first = servedBy.get(tool.name);
      if (first !== undefined) {
        throw new Error(`the editor serves ${tool.name} twice (${first}, ${toolset.id})`);
      }
      servedBy.set(tool.name, toolset.id);
      out.push({ toolset: toolset.id, tool });
    }
  }
  return out;
}
