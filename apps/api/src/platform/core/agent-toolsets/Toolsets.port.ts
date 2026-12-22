import type { ActPreview } from '@rogo/api-schemas';
// The Rogo toolset catalog (_plans/mvp-rework/11-rogo-toolsets.md, R3): the four agent-interface
// toolsets — `rogo-cr`, `rogo-work`, `rogo` and `rogo-ops` — as one list of tools with one
// implementation each, read by every way in: the HTTP MCPs a System calls (each `mcp.routes.ts`),
// a conversation a person talks to (11's `mountToolsets`, R5) and a person's own editor (14).
//
// Core, beside `agent-approvals/` and `agent-signals/`, and like them it imports platform and
// shared only (`agent-toolsets-imports-no-domain`): the tool tables live in each domain's
// presentation ring, and the composition root (`wiring.ts`) registers each toolset here, so no
// core module imports a features table.
//
// What a row says and who owns it:
//   - `effect`, `card`, `callers`, `editorOnly` and `act` — this catalog (11).
//   - who may call it, in which scope, the customer it is pinned to, and what the model may see of
//     its answer — 12's `TOOL_ACCESS` (`tool-access.ts`, beside this port) and `redactForModel`,
//     keyed by the same toolset id and tool name. Not here.

import type { ZodRawShape } from 'zod';

import { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { SystemActor, ToolCaller } from '../../../shared/core/domain/actor.js';

export const TOOLSET_IDS = ['rogo-cr', 'rogo-work', 'rogo', 'rogo-ops', 'product'] as const;
export type ToolsetId = (typeof TOOLSET_IDS)[number];

// `read`: answers and changes nothing. `act`: changes something — through a conversation always
// as a request a person approves on a card. An editor asks before calling and acts as that person:
// through `perform` for a shared act, directly for an act with no card.
export type ToolEffect = 'read' | 'act';

// Who the row serves. `systems` reserves a row for Systems and refuses a person through a model
// (`SYSTEMS_ONLY`). The operations proposal aliases stay reserved; the editor reaches those names
// through `rogo`. `any` retains each System's existing customer boundary and policy.
export type ToolCallers = 'any' | 'systems';

// One row of a table's `TOOL_META`: exhaustive per toolset, so a tool without one does not compile.
export interface ToolMeta {
  readonly effect: ToolEffect;
  // Whether a conversation offers this act as a card. Shared acts have a handle; an editor uses
  // its `perform` method instead. Reads and acts available only to the editor have no card.
  readonly card: boolean;
  readonly callers: ToolCallers;
  // Keeps an editor's newly exposed read outside conversations, preserving their mounted lists.
  readonly editorOnly?: boolean;
}

// The policy's word on an act, shown on the card as `policy`.
export interface CatalogActVerdict {
  readonly decision: 'alone' | 'approval';
  readonly reason: string;
}

// What filing an act answers: the stored request (`needs_approval`), the call in words, where a
// person decides it, the policy's word, and when it expires.
export interface CatalogActRequested {
  readonly status: 'needs_approval';
  readonly requestId: string;
  readonly summary: string;
  readonly approveUrl: string;
  readonly policy: string;
  readonly expiresAt: Date;
  // False when an identical call's pending request was answered (the same card).
  readonly created: boolean;
  // The arguments as filed, when the act reshaped the call before filing it (`work_item_create`
  // keeps a field its kind does not take in the description): what the card shows. Never part of
  // the answer.
  readonly filedArgs?: Record<string, unknown>;
  readonly preview?: ActPreview;
}

// A shared act's request and execution handle: the platform's act mechanism
// (`platform/features/agent-interface/act-tool.ts`) implements it and the composition root hands it
// in, so this port names nothing in `features/`.
export interface CatalogAct {
  // Only explicitly reversible acts may run without a conversation card.
  readonly reversible?: boolean;
  // Explicit Undo of a verified stored inverse, never exposed as a model tool.
  undo?(caller: ToolCaller, args: unknown, viewer: Viewer): Promise<unknown>;
  // Only a fully receipted inverse may be replayed without resolving its now-deleted subject.
  // The base supplies a verified stored inverse and checks current customer-scoped tool grants.
  replayUndo?(
    caller: ToolCaller,
    args: unknown,
    viewer: Viewer,
  ): Promise<{ output: unknown } | null>;
  personOnly?(caller: ToolCaller, args: unknown): Promise<boolean>;
  // What the policy would say of this call; nothing is filed or done.
  decide(caller: ToolCaller, args: unknown, viewer: Viewer): Promise<CatalogActVerdict>;
  // Files the call as an approval request, whatever the policy says — after the same call-time
  // checks `run` makes, so a call the HTTP interface would refuse files nothing — and answers the
  // request. Nothing acts until a person approves it. A System, or a person through a conversation
  // (11, A2) or their own editor (14).
  request(caller: ToolCaller, args: unknown, viewer: Viewer): Promise<CatalogActRequested>;
  // The person's own editor, after the client's confirmation: file the same request and approve
  // it as that person at once, through the existing executor with decision `approval`.
  // Every other caller is refused. Conversations continue to use their approval card.
  perform(caller: ToolCaller, args: unknown, viewer: Viewer): Promise<unknown>;
}

export interface ToolCall {
  readonly viewer: Viewer;
  readonly signal?: AbortSignal;
}

export function systemCall(system: SystemActor, signal?: AbortSignal): ToolCall {
  const viewer = Viewer.system(system.customerId);
  return signal === undefined ? { viewer } : { viewer, signal };
}

export interface CatalogCaptureTarget {
  readonly label: string;
  readonly args: Record<string, unknown>;
  readonly textArg: string;
  readonly titleArg?: string;
}
export interface CatalogTool extends ToolMeta {
  readonly siteOnly?: boolean;
  readonly capture?: {
    destinations(customerId: string, viewer: Viewer): Promise<readonly CatalogCaptureTarget[]>;
  };
  readonly name: string;
  // The HTTP MCP's description, which a conversation shows the model too.
  readonly description: string;
  // The full input shape the HTTP MCP shows (12's guard strips `customerId` for a conversation
  // with a customer).
  readonly inputShape: ZodRawShape;
  // Keys outside the shape reach `run` rather than being stripped where the tool is registered
  // (`work_item_create`, `work_item_propose`).
  readonly looseInput?: boolean;
  // Parses `args` and runs the row. A System-only row refuses every personal caller. Shared card
  // acts use `act`; card-less acts run here for an editor only. `editorOnly` reads refuse a
  // conversation too. Systems retain the row's existing runner. `call` carries who the result is
  // read for (`viewer`) and the MCP call's abort signal, which only a tool that waits reads.
  run(caller: ToolCaller, args: unknown, call: ToolCall): Promise<unknown>;
  // Present on every act tool built on the shared act mechanism.
  readonly act?: CatalogAct;
}

// What a refused call tells the model or the client: the code and status the toolset's routes
// answer with, and a message (the HTTP shape, `stateless-server.ts`).
export interface ToolRefusal {
  readonly code: string;
  readonly status: number;
  readonly message: string;
  readonly details?: unknown;
}

export interface Toolset {
  readonly id: ToolsetId;
  readonly tools: readonly CatalogTool[];
  // The toolset's own mapping of what a tool threw — the one its `mcp.routes.ts` serves with.
  readonly errorOf: (error: unknown) => ToolRefusal;
}

// The tool's wire name as a harness shows it to the model, which is the HTTP MCP's too:
// `mcp__rogo-cr__explain_cr`.
export function toolWireNameIn(toolset: ToolsetId, tool: string): string {
  return `mcp__${toolset}__${tool}`;
}

// Conversation candidates: shared reads and card acts, excluding System-only and editor-only
// rows. A purpose's allow-list and the person's current grants decide which are mounted.
export function mountableTools(toolset: Toolset): CatalogTool[] {
  return toolset.tools.filter(
    (tool) => tool.callers === 'any' && !tool.editorOnly && (tool.effect === 'read' || tool.card),
  );
}

const _toolsets = new Map<ToolsetId, Toolset>();

// From the composition root and the integration harness, once per toolset; a second registration
// of the same id replaces the first (a harness re-wiring).
export function registerToolset(toolset: Toolset): void {
  const names = new Set<string>();
  for (const tool of toolset.tools) {
    if (names.has(tool.name)) {
      throw new Error(`toolset ${toolset.id} lists the tool ${tool.name} twice`);
    }
    names.add(tool.name);
  }
  _toolsets.set(toolset.id, toolset);
}

export function getToolset(id: ToolsetId): Toolset {
  const toolset = _toolsets.get(id);
  if (toolset === undefined) {
    throw new Error(`Toolset ${id} is not registered — wire it from the composition root first.`);
  }
  return toolset;
}

// The act tool an approval request names (`request.tool`, its executor's name): its toolset and
// row. The act tools' names are unique across toolsets (one approval-executor registry); undefined
// for a name no registered toolset acts by (a bot's own act, an unregistered toolset).
export function actToolNamed(name: string): { toolset: ToolsetId; tool: CatalogTool } | undefined {
  for (const toolset of toolsets(true)) {
    const tool = toolset.tools.find((t) => t.name === name && t.effect === 'act');
    if (tool !== undefined) return { toolset: toolset.id, tool };
  }
  return undefined;
}

export function toolsets(includeSite = false): Toolset[] {
  return TOOLSET_IDS.flatMap((id) => {
    const toolset = _toolsets.get(id);
    if (!toolset) return [];
    return includeSite
      ? [toolset]
      : [{ ...toolset, tools: toolset.tools.filter((tool) => !tool.siteOnly) }];
  });
}

export function resetToolsets(): void {
  _toolsets.clear();
}
