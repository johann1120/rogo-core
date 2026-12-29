// The toolset catalog's rows read in process for one caller (model-step-tools 10.1): what an
// `answer_*` row composes its block from in a conversation or the editor, each read held to the
// same guard a mounted tool is — offered only where the person's grants and the conversation's
// customer allow it (`offeredTools`), each call checked again (`checkToolCall`: the permission,
// the customer filled in, the subjects held to it), then the row's own `run`. A System runs the
// rows directly, under each row's own System rules, as its HTTP MCP would.
//
// Each answer is handed back as its JSON (dates as ISO strings), the shape the HTTP MCP serves
// and the answers' schemas read.

import {
  type CatalogTool,
  systemCall,
  type ToolsetId,
  toolsets,
} from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import type {
  PersonViaConversation,
  PersonViaEditor,
  PersonViaModelActor,
  ToolCaller,
} from '../../../shared/core/domain/actor.js';
import { checkToolCall, type GuardWay, offeredTools, type ToolCandidate } from './tool-guard.js';

// What an answer reads through (`AnswerReads`, change-requests' answers assembly).
export interface CatalogReads {
  call(tool: string, args: Record<string, unknown>): Promise<unknown>;
  readonly offered: ReadonlySet<string>;
}

// A read the caller is not offered: the code the answers name the tool by.
class CatalogReadNotOffered extends Error {
  readonly code = 'NOT_OFFERED';
  constructor(tool: string) {
    super(`The api does not offer ${tool} to you`);
    this.name = 'CatalogReadNotOffered';
  }
}

function wayOf(caller: PersonViaConversation | PersonViaEditor): GuardWay {
  return caller.way === 'conversation'
    ? {
        way: 'conversation',
        conversationId: caller.conversationId,
        customerId: caller.customerId,
        model: caller.model,
        ...(caller.access !== undefined && { access: caller.access }),
      }
    : { way: 'editor', client: caller.client };
}

// Each named row, from the first toolset that holds it.
function candidatesOf(names: readonly string[]): ToolCandidate[] {
  const sets = toolsets();
  return names.flatMap((name) => {
    for (const set of sets) {
      const tool = set.tools.find((one) => one.name === name);
      if (tool !== undefined) return [{ toolset: set.id, tool }];
    }
    return [];
  });
}

// The result as the wire carries it: serialized and read back, so a date is its ISO string and an
// absent field is gone — not a clone, which would keep the `Date`.
function wire(value: unknown): unknown {
  if (value === undefined) return null;
  const text = JSON.stringify(value);
  return JSON.parse(text) as unknown;
}

/** The catalog reads `names` may make for `caller`. */
export async function catalogReadsFor(
  caller: ToolCaller,
  names: readonly string[],
): Promise<CatalogReads> {
  const candidates = candidatesOf(names);
  const byName = new Map<string, { toolset: ToolsetId; tool: CatalogTool }>(
    candidates.map((candidate) => [candidate.tool.name, candidate]),
  );
  if (caller.kind === 'system') {
    return {
      offered: new Set(byName.keys()),
      call: async (name, args) => {
        const found = byName.get(name);
        if (found === undefined) throw new CatalogReadNotOffered(name);
        return wire(await found.tool.run(caller, args, systemCall(caller)));
      },
    };
  }
  if (caller.way === 'run') {
    return {
      offered: new Set(),
      call: (name) => Promise.reject(new CatalogReadNotOffered(name)),
    };
  }
  const way = wayOf(caller);
  const refs = await offeredTools(caller.sub, way, candidates);
  const offered = new Set(refs.map((ref) => ref.tool));
  return {
    offered,
    call: async (name, args) => {
      const found = byName.get(name);
      if (found === undefined || !offered.has(name)) throw new CatalogReadNotOffered(name);
      const checked = await checkToolCall(caller.sub, way, found.toolset, found.tool, args);
      const pinned: PersonViaModelActor =
        caller.way === 'conversation'
          ? { ...caller, customerId: caller.customerId ?? checked.customerId }
          : { ...caller, customerId: checked.customerId };
      return wire(await found.tool.run(pinned, checked.args, { viewer: checked.viewer }));
    },
  };
}
