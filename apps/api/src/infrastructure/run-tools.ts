// The run tool table's entries, from every domain's `features/agent-tools/` (model-step-tools
// 1.1): the one list the composition root registers, and a spec builds its table from.

import type { RunToolEntry } from '../agent-execution/core/run-tools/RunTools.port.js';
import { RunToolTable } from '../agent-execution/core/run-tools/RunTools.port.js';
import type { CrRunFacts } from '../change-requests/core/run-tools/run-facts.js';
import { changeRequestRunTools } from '../change-requests/features/agent-tools/index.js';
import { governanceRunTools } from '../governance/features/agent-tools/index.js';
import { citationRunTools } from '../shared/features/agent-tools/citation.js';
import { gitRunTools } from '../shared/features/agent-tools/git.js';
import { searchRunTools } from '../shared/features/agent-tools/search.js';

// The run tools that are also a catalog row under the same name (two thin wrappers over one core
// function, model-step-tools 1.1). Every other run tool is run-only: never a catalog row, so never
// listed by the HTTP MCP, the editor or a conversation.
export const RUN_TOOLS_ALSO_IN_CATALOG: readonly string[] = [
  // The operator's `cr_record` row (`rogo-cr`), the same `readCrPart` (5.1).
  'cr_record',
];

export function runToolTable(): RunToolTable<CrRunFacts> {
  // Git's tools read only the facts every run shares (`GitRunFacts`), so they bind to a change
  // request's run as they would to any.
  return new RunToolTable<CrRunFacts>([
    ...(gitRunTools as readonly RunToolEntry<CrRunFacts>[]),
    ...(searchRunTools as readonly RunToolEntry<CrRunFacts>[]),
    ...(citationRunTools as readonly RunToolEntry<CrRunFacts>[]),
    // Governance's tools read the facts `GovernanceRunFacts` names, which a change request's run has.
    ...(governanceRunTools as readonly RunToolEntry<CrRunFacts>[]),
    ...changeRequestRunTools,
  ]);
}
