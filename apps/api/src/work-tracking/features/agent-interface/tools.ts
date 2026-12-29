// The work tracking agent interface's tool table (_plans/work-tracking-agent-interface.md, 2.4),
// built as the change request interface's is (`change-requests/features/agent-interface/tools.ts`):
// every read tool by name, its description written for a model, and its arguments parsed by its
// schema before it runs. The read tools are in `read-tools.ts`, each a thin call to a service;
// the act tools (3.3, 3.4) in `act-tools.ts`, each acting alone when the policy allows, else
// filing an approval request.

import {
  WORK_ACT_TOOL_INPUTS,
  WORK_READ_TOOL_INPUTS,
  WORK_SIGNAL_TOOL_INPUTS,
  type WorkReadToolName,
  type WorkSignalToolName,
} from '@rogo/api-schemas';
import type { ZodObject } from 'zod';

import type {
  CatalogTool,
  ToolMeta,
  Toolset,
} from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import {
  catalogTool,
  rowOf,
  type TableEntry,
} from '../../../platform/features/mcp/catalog-tool.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ToolCaller } from '../../../shared/core/domain/actor.js';
import type { WorkActToolName } from '../../core/agent-interface/facts.js';
import { WORK_ACT_TOOLS } from './act-tools.js';
import {
  explainWorkItem,
  listWorkItems,
  readyToClose,
  similarWorkTool,
  staleWork,
  whatsBlocked,
  workChain,
} from './read-tools.js';
import { RECENT_WORK_SIGNALS_TOOL } from './signal-tools.js';

export type { OperationsSystem } from './read-tools.js';

export type WorkToolName = WorkReadToolName | WorkActToolName | WorkSignalToolName;

// One tool as the catalog and the HTTP MCP hold it (`run` parses its arguments).
export interface WorkAgentTool extends CatalogTool {
  readonly name: WorkToolName;
}

// Every read runs for any caller: the operations System over HTTP, a person through a model.
const TOOLS: Record<
  WorkReadToolName,
  {
    description: string;
    run: (caller: ToolCaller, args: never, viewer: Viewer) => Promise<unknown>;
  }
> = {
  list_work_items: {
    description:
      'One customer’s work items, filtered by kind, status and text (a number like `B-17`, or words of a title), most recently updated first. Each with its change requests counted by status, a sentence, and its next action.',
    run: listWorkItems,
  },
  explain_work_item: {
    description:
      'One work item put together, by `id` or `number`: what is needed in full (`sections`), what its form settled, its proposed approach (`guidance`), its “Done when” lines, its change requests in wave order with status and readiness, what an ended predecessor is, the “Done when” lines nothing covers, whether it is ready to close, whether its plan moved a started change request, and the proposal it was filed from. Its next action names a tool here, a `rogo-cr` tool for a change request’s run, or nothing when it is moving.',
    run: explainWorkItem,
  },
  work_chain: {
    description:
      'Its place in the chain, by `id` or `number`: the work items it comes after and that come after it, each with status and its change requests counted, and its change requests in order with what each comes after and its readiness; plan moves only for a started change request.',
    run: workChain,
  },
  whats_blocked: {
    description:
      'The customer’s drafts that cannot start on their own: those whose predecessor failed or was cancelled (a person starts it anyway or cancels it), and those that wait on a work item with no change request linked.',
    run: whatsBlocked,
  },
  ready_to_close: {
    description:
      'The customer’s open work items whose change requests are all closed, at least one completed, each with the “Done when” lines no change request covers.',
    run: readyToClose,
  },
  stale_work: {
    description:
      'In Progress work items none of whose change requests moved in `days` (default 7), with the last one that did, and In Progress ones with no change request.',
    run: staleWork,
  },
  similar_work: {
    description:
      'The customer’s open work items that look like one already in the list (`id`) or a draft not filed yet (`kind`, `title`, `description`, `projectIds`, `functionalAreas`), each with the model’s reason: the work item form’s “Already in the list?” aid. Every call is a model call and costs one; the answer is a suggestion, never a decision.',
    run: similarWorkTool,
  },
};

// Each tool's row in the toolset catalog (_plans/mvp-rework/11-rogo-toolsets.md, R3). Every shared
// act here keeps its conversation card. Exhaustive: a new tool does not compile without its row.
const READ: ToolMeta = { effect: 'read', card: false, callers: 'any' };
const ACT: ToolMeta = { effect: 'act', card: true, callers: 'any' };

export const WORK_TOOL_META: Record<WorkToolName, ToolMeta> = {
  list_work_items: READ,
  explain_work_item: READ,
  work_chain: READ,
  whats_blocked: READ,
  ready_to_close: READ,
  stale_work: READ,
  similar_work: READ,
  recent_work_signals: READ,
  mark_done: ACT,
  set_status: ACT,
  edit_work_item: ACT,
  start_anyway: ACT,
  order_after: ACT,
  remove_order: ACT,
  link_change_request: ACT,
  unlink_change_request: ACT,
  convert_to_epic: ACT,
  work_item_delete: ACT,
  work_item_duplicate: ACT,
};

// Every tool, its arguments parsed by its schema before it runs.
export function workAgentTools(): WorkAgentTool[] {
  const inputs = new Map<string, ZodObject>(
    Object.entries({
      ...WORK_READ_TOOL_INPUTS,
      ...WORK_ACT_TOOL_INPUTS,
      ...WORK_SIGNAL_TOOL_INPUTS,
    }),
  );
  const all: Record<string, TableEntry> = {
    ...TOOLS,
    ...WORK_ACT_TOOLS,
    // `recent_work_signals` (4.7): its entry parses its own arguments; parsed here, it runs once.
    [RECENT_WORK_SIGNALS_TOOL.name]: {
      description: RECENT_WORK_SIGNALS_TOOL.description,
      run: RECENT_WORK_SIGNALS_TOOL.run,
    },
  };
  return Object.entries(all).map(([key, tool]) => {
    const name = key as WorkToolName;
    const schema = inputs.get(name);
    if (schema === undefined) throw new Error(`no input schema for ${name}`);
    return { ...catalogTool(name, rowOf(WORK_TOOL_META, name, 'meta row'), tool, schema), name };
  });
}

// The `rogo-work` toolset for the catalog, with the domain-error mapping its MCP route serves with.
export function workToolset(errorOf: Toolset['errorOf']): Toolset {
  return { id: 'rogo-work', tools: workAgentTools(), errorOf };
}
