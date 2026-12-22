// Explicit person actions on the base transcript. The client identifies a stored
// row; it never supplies an inverse tool, inverse arguments, or captured text.

import {
  actPreviewSchema,
  actUndoSchema,
  type ConversationCaptureDestination,
  type SessionEvent,
} from '@rogo/api-schemas';
import { firstLine } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import {
  actToolNamed,
  type CatalogCaptureTarget,
  type CatalogTool,
  type ToolsetId,
  toolsets,
} from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { type PersonViaConversation, person } from '../../../shared/core/domain/actor.js';
import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import type { IAgentSessionLog } from '../ports/AgentSessionLog.port.js';
import { getAgentSessionLog } from '../ports/AgentSessionLog.port.js';
import { getConversationAccess } from '../ports/ConversationAccess.port.js';
import { ConversationRefusedError, type ConversationView } from '../ports/Conversations.port.js';
import { getSessionHost } from '../ports/SessionHost.port.js';
import { accessStatus } from './access.js';

const metadataSchema = z.object({
  undo: actUndoSchema.optional(),
  preview: actPreviewSchema.optional(),
});
const metadataOf = (result: unknown) => {
  const parsed = metadataSchema.safeParse(result);
  return parsed.success ? parsed.data : {};
};
const callerOf = (conv: ConversationView, sub: string): PersonViaConversation => ({
  kind: 'person_via_model',
  way: 'conversation',
  sub,
  conversationId: conv.id,
  customerId: conv.customerId,
  model: null,
});
export interface StoredActSource {
  refId: string;
  seq: number;
}
async function sourceEvent(
  log: IAgentSessionLog,
  key: string,
  source: StoredActSource,
): Promise<SessionEvent> {
  const [event] = await log.readSince(key, source.seq - 1, 1);
  if (
    event?.seq !== source.seq ||
    (event.id !== source.refId && (!('refId' in event) || event.refId !== source.refId))
  )
    throw new ConversationRefusedError('NOT_FOUND', 'No such message in this conversation.', 404);
  return event;
}
async function writable(conv: ConversationView, sub: string): Promise<void> {
  const decision = await getConversationAccess().canWrite(person(sub), conv);
  if (!decision.ok)
    throw new ConversationRefusedError(decision.code, decision.says, accessStatus(decision));
}
async function permitted(
  conv: ConversationView,
  sub: string,
  toolset: ToolsetId,
  tool: CatalogTool,
  args: Record<string, unknown>,
): Promise<void> {
  const decision = await getConversationAccess().canCallTool(
    person(sub),
    conv,
    { toolset, tool: tool.name },
    args,
  );
  if (!decision.ok)
    throw new ConversationRefusedError(decision.code, decision.says, accessStatus(decision));
}
async function permittedUndoReplay(
  conv: ConversationView,
  sub: string,
  toolset: ToolsetId,
  tool: CatalogTool,
  args: Record<string, unknown>,
): Promise<void> {
  const customerId = args['customerId'];
  if (
    typeof customerId !== 'string' ||
    (conv.customerId !== null && conv.customerId !== customerId)
  )
    throw new ConversationRefusedError('NOT_FOUND', 'Not found.', 404);
  const offered = await getConversationAccess().offeredTools(person(sub), { ...conv, customerId }, [
    { toolset, tool: tool.name },
  ]);
  if (!offered.some((candidate) => candidate.toolset === toolset && candidate.tool === tool.name))
    throw new ConversationRefusedError(
      'FORBIDDEN',
      'You don’t have permission to do that here.',
      403,
    );
}
async function existingUndo(
  log: IAgentSessionLog,
  key: string,
  refId: string,
  since: number,
): Promise<boolean> {
  let cursor = since;
  for (;;) {
    const page = await log.readSince(key, cursor, 500);
    if (page.some((event) => event.kind === 'act.completed' && event.refId === refId)) return true;
    if (page.length < 500) return false;
    const next = page.at(-1)?.seq ?? cursor;
    if (next <= cursor) throw new Error('Session log cursor did not advance');
    cursor = next;
  }
}
export async function undoConversationAct(
  conv: ConversationView,
  sub: string,
  source: StoredActSource,
  viewer: Viewer,
) {
  await writable(conv, sub);
  const log = getAgentSessionLog();
  const event = await sourceEvent(log, conv.sessionKey, source);
  if (event.kind !== 'act.completed' || event.undo === undefined)
    throw new ConversationRefusedError('NO_UNDO', 'This message has no saved Undo.', 409);
  // A persisted history row is already the answer, even when its inverse deleted the owner.
  const refId = `undo:${sha256(event.refId)}`;
  if (await existingUndo(log, conv.sessionKey, refId, event.seq)) return { refId, already: true };
  const named = actToolNamed(event.undo.tool);
  if (
    named === undefined ||
    named.tool.act?.reversible !== true ||
    named.tool.act.undo === undefined
  )
    throw new ConversationRefusedError('NO_UNDO', 'This action no longer supports Undo.', 409);
  const args = { ...event.undo.args, opId: refId };
  const caller = callerOf(conv, sub);
  let replayed: { output: unknown } | null = null;
  if (named.tool.act.replayUndo !== undefined) {
    await permittedUndoReplay(conv, sub, named.toolset, named.tool, args);
    replayed = await named.tool.act.replayUndo(caller, args, viewer);
  }
  let output: unknown;
  if (replayed === null) {
    await permitted(conv, sub, named.toolset, named.tool, args);
    output = await named.tool.act.undo(caller, args, viewer);
  } else output = replayed.output;
  await getSessionHost().emit(conv.sessionKey, {
    kind: 'act.completed',
    actor: 'system',
    refId,
    toolset: named.toolset,
    tool: named.tool.name,
    summary: `Undid ${event.summary}`.slice(0, 4000),
    undoOf: event.refId,
    ...metadataOf(output),
  });
  return { refId, already: false };
}
interface CaptureChoice extends CatalogCaptureTarget {
  id: string;
  toolset: ToolsetId;
  tool: CatalogTool;
}
async function captureChoices(
  conv: ConversationView,
  sub: string,
  viewer: Viewer,
): Promise<CaptureChoice[]> {
  if (conv.customerId === null) return [];
  const candidates = toolsets().flatMap((set) =>
    set.tools
      .filter((tool) => tool.capture !== undefined && tool.act?.reversible === true)
      .map((tool) => ({ toolset: set.id, tool })),
  );
  const offered = await getConversationAccess().offeredTools(
    person(sub),
    conv,
    candidates.map((candidate) => ({ toolset: candidate.toolset, tool: candidate.tool.name })),
  );
  const allowed = new Set(offered.map((ref) => `${ref.toolset}.${ref.tool}`));
  const choices: CaptureChoice[] = [];
  for (const candidate of candidates) {
    if (!allowed.has(`${candidate.toolset}.${candidate.tool.name}`)) continue;
    const destinations =
      (await candidate.tool.capture?.destinations(conv.customerId, viewer)) ?? [];
    for (const destination of destinations) {
      const id = sha256(
        canonicalJson({ toolset: candidate.toolset, tool: candidate.tool.name, destination }),
      );
      choices.push({ ...destination, ...candidate, id });
    }
  }
  return choices;
}
export async function conversationCaptureDestinations(
  conv: ConversationView,
  sub: string,
  viewer: Viewer,
): Promise<ConversationCaptureDestination[]> {
  await writable(conv, sub);
  const choices = await captureChoices(conv, sub, viewer);
  return choices.map(({ id, label }) => ({ id, label }));
}
export async function captureConversationMessage(
  conv: ConversationView,
  sub: string,
  source: StoredActSource & { destinationId: string },
  viewer: Viewer,
) {
  await writable(conv, sub);
  const event = await sourceEvent(getAgentSessionLog(), conv.sessionKey, source);
  if (event.kind !== 'owner.text' && event.kind !== 'agent.text')
    throw new ConversationRefusedError('NOT_CAPTUREABLE', 'Choose a text message to capture.', 422);
  const choices = await captureChoices(conv, sub, viewer);
  const choice = choices.find((option) => option.id === source.destinationId);
  if (choice?.tool.act === undefined)
    throw new ConversationRefusedError(
      'NOT_FOUND',
      'That capture destination is no longer available.',
      404,
    );
  const captureKey = `${event.id}:${choice.id}:${sub}`;
  const opId = `capture:${sha256(captureKey)}`;
  const args = {
    ...choice.args,
    [choice.textArg]: event.text,
    ...(choice.titleArg === undefined ? {} : { [choice.titleArg]: firstLine(event.text, 255) }),
    opId,
  };
  await permitted(conv, sub, choice.toolset, choice.tool, args);
  const caller = callerOf(conv, sub);
  const verdict = await choice.tool.act.decide(caller, args, viewer);
  if (verdict.decision !== 'alone')
    throw new ConversationRefusedError(
      'CAPTURE_NEEDS_APPROVAL',
      'This destination requires an approval.',
      409,
    );
  const output = await choice.tool.act.perform(caller, args, viewer);
  const refId = `capture:${sha256(opId)}`;
  await getSessionHost().emit(conv.sessionKey, {
    kind: 'act.completed',
    actor: 'system',
    refId,
    toolset: choice.toolset,
    tool: choice.tool.name,
    summary: `Captured as ${choice.label}`.slice(0, 4000),
    ...metadataOf(output),
  });
  return { refId, result: output };
}
