// `mountToolsets` (_plans/mvp-rework/11-rogo-toolsets.md, R5, "Mounting into a conversation"): the
// Rogo toolsets a conversation's session is handed at each open, first or resume.
//
//   candidates  every catalog tool a person may be offered (`personTools`), the same for every
//               purpose; a site Ask has its own list, a full-access Ask every tool
//   offered     `ConversationAccess.offeredTools` for the person whose action opened the session
//               (12: their grants ∩ the conversation's scope; `rogo-x` only with no customer)
//   mounted     one server per toolset, `serverName` = the toolset id, so the wire names are the
//               HTTP MCPs' (`mcp__rogo-cr__explain_cr`); each tool through 12's guard
//               (`guardedServer`): the caller of every call is the sender of the running turn
//               (`ConversationCallers.current`), the permission read again, the customer filled
//               in (strip, fill, then the full schema), subjects held to it, the answer redacted;
//               a refusal is a tool error through the toolset's own mapping, then redacted.
//
// The opener — whose grants decide what is offered — is the person whose action opens the session
// (a ticket's start route), else the latest delivered sender in the transcript, else the
// conversation's opener; nobody: nothing is mounted. A later writer with more grants gets more
// only at the next open; one with fewer is refused per call.

import { getLogger } from '../../../logger.js';
import { resolveSitePlace } from '../../../organization/core/grants/site-place.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import {
  getToolset,
  TOOLSET_IDS,
  type ToolsetId,
  toolsets,
  toolWireNameIn,
} from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { parseSiteSubject } from '../../../shared/core/domain/site-subject.js';
import { type AskAccessPolicy, askAccessPolicy } from '../assist/access-policy.js';
import { conversationTools } from '../assist/person-tools.js';
import { pictureServer, picturesGuidance } from '../assist/pictures.js';
import type { SiteActivityToolDeps } from '../assist/site-activity.js';
import {
  findSiteAskReads,
  SiteAskNotFound,
  type SiteAskPlace,
  type SiteAskRead,
  type SiteAskReads,
  type SiteAskSeen,
} from '../assist/site-ask-reads.js';
import { findSiteFiles, siteFileTool } from '../assist/site-files.js';
import { SITE_READS_SERVER, siteProductOf } from '../assist/site-tools.js';
import {
  SITE_ACT_TOOLS,
  type SiteControlFacts,
  type SiteProjectChooser,
  siteActTool,
  siteWorkTool,
} from '../assist/site-work-tool.js';
import { PeopleBook } from '../domain/model-redaction.js';
import type { IAgentSessionLog } from '../ports/AgentSessionLog.port.js';
import { type IConversationAccess, sessionViewer } from '../ports/ConversationAccess.port.js';
import type { ConversationCallers } from '../ports/ConversationCallers.port.js';
import { purposeById, type ToolRef } from '../ports/ConversationPurposes.port.js';
import { type ConversationView, getConversations } from '../ports/Conversations.port.js';
import {
  type ConversationToolsets,
  type MountedToolsets,
  type MountToolsetsInput,
  NOTHING_MOUNTED,
} from '../ports/ConversationToolsets.port.js';
import type { SessionToolDefinition, SessionToolServer } from '../ports/session-tools.js';
import { personOfBy, scopeCustomerOf } from './access.js';
import { guardedServer, offeredTools, ToolErrorForModel } from './tool-guard.js';

// How far back the room's people are read (their subs are replaced in free text, `redactForModel`).
const ROOM_TAIL = 500;

type ActivityReader = SiteActivityToolDeps['activity'];

export interface ConversationToolsetsDeps {
  coreActivity?: (conversation: ConversationView) => Promise<ActivityReader | null>;
  access: () => IConversationAccess;
  // Whose turn runs; none (a spec): every call is the opener's.
  callers?: () => ConversationCallers | undefined;
  log: () => IAgentSessionLog;
  // How long an act's card holds the model's call at most (11 A2); 10 minutes by default.
  cardWaitMs?: number;
}

function isToolsetId(value: string): value is ToolsetId {
  return (TOOLSET_IDS as readonly string[]).includes(value);
}

// The refs of the allow-list the catalog serves a person: a registered toolset, a row by that name,
// never a System's (`callers: 'systems'`).
function mountable(refs: readonly ToolRef[]): ToolRef[] {
  const registered = new Map(toolsets(true).map((toolset) => [toolset.id as string, toolset]));
  return refs.filter((ref) => {
    if (!isToolsetId(ref.toolset)) return false;
    const tool = registered.get(ref.toolset)?.tools.find((t) => t.name === ref.tool);
    return tool?.callers === 'any' && !tool.editorOnly && (tool.effect === 'read' || tool.card);
  });
}

// The prompt line naming what is mounted (11: "the base adds one line naming the mounted toolsets").
function promptLineOf(offered: readonly ToolRef[]): string {
  const byToolset = new Map<string, string[]>();
  for (const ref of offered) {
    byToolset.set(ref.toolset, [...(byToolset.get(ref.toolset) ?? []), ref.tool]);
  }
  const named = [...byToolset].map(([toolset, tools]) => `${toolset} (${tools.join(', ')})`);
  return [
    `Rogo tools you may call for the person you are talking with: ${named.join('; ')}.`,
    'They answer for this conversation’s customer only, and only what that person may see.',
  ].join(' ');
}

function siteReadTool(
  read: SiteAskRead,
  conversationId: string,
  reader: { customerId: string; openedBy: string; productId: string | null },
  callerOf: () => string | null,
): SessionToolDefinition {
  return {
    name: read.name,
    description: read.description,
    inputSchema: reader.productId
      ? Object.fromEntries(Object.entries(read.inputSchema).filter(([key]) => key !== 'productId'))
      : read.inputSchema,
    handler: async (input) => {
      const sub = callerOf();
      if (sub !== reader.openedBy) throw new ToolErrorForModel('NOT_FOUND', 'Not found.');
      try {
        if (
          reader.productId &&
          input['productId'] !== undefined &&
          input['productId'] !== reader.productId
        )
          throw new SiteAskNotFound();
        const viewer = await sessionViewer(sub);
        return await read.run(
          { seen: (productId) => siteSeen(viewer, reader.customerId, productId) },
          reader.productId ? { ...input, productId: reader.productId } : input,
        );
      } catch (error) {
        if (error instanceof SiteAskNotFound)
          throw new ToolErrorForModel('NOT_FOUND', 'Not found.');
        getLogger().warn(
          { conversationId, tool: read.name, err: error },
          'conversation.site_read_failed',
        );
        throw new ToolErrorForModel('UNAVAILABLE', 'Not available right now.');
      }
    },
  };
}

async function siteSeen(
  viewer: Viewer,
  customerId: string,
  productId: string,
): Promise<SiteAskSeen> {
  const subject = viewer.sub === null ? null : parseSiteSubject(viewer.sub);
  if (subject === null) throw new SiteAskNotFound();
  const answer = await resolveSitePlace(
    viewer,
    { id: subject.siteId, customerId },
    { productId, project: undefined },
    'work.view',
    getOrgDirectory(),
  );
  if (answer.status !== 200) throw new SiteAskNotFound();
  const { place } = answer;
  return { place, personId: subject.personId, canControl: () => place.canControl(), viewer };
}

function siteReadsServer(
  conversation: ConversationView,
  callerOf: () => string | null,
  pictures: SessionToolServer,
): SessionToolServer | null {
  const reads = findSiteAskReads()?.tools() ?? [];
  const { customerId, openedBy } = conversation;
  if (reads.length === 0 || customerId === null || openedBy === null) return null;

  const siteFiles = findSiteFiles();
  const file =
    siteFiles === undefined ? null : siteFileTool(conversation, callerOf, () => siteFiles);
  return {
    serverName: SITE_READS_SERVER,
    tools: [
      ...reads.map((read) =>
        siteReadTool(
          read,
          conversation.id,
          { customerId, openedBy, productId: siteProductOf(conversation.ref) },
          callerOf,
        ),
      ),
      ...pictures.tools,
      ...(file === null ? [] : [file]),
    ],
  };
}

function siteControlFacts(
  customerId: string,
  productId: string,
  callerOf: () => string | null,
): SiteControlFacts {
  const seenWith = async <T>(
    read: (reads: SiteAskReads, place: SiteAskPlace, viewer: Viewer) => Promise<T | null>,
  ): Promise<T | null> => {
    const sub = callerOf();
    const reads = findSiteAskReads();
    if (sub === null || reads === undefined) return null;
    try {
      const viewer = await sessionViewer(sub);
      const seen = await siteSeen(viewer, customerId, productId);
      return await read(reads, seen.place, viewer);
    } catch (error) {
      if (error instanceof SiteAskNotFound) return null;
      throw error;
    }
  };
  return {
    versionOf: (requestId) =>
      seenWith((reads, place, viewer) => reads.controlsVersion(place, requestId, viewer)),
    proposalOf: (proposalId) =>
      seenWith((reads, place, viewer) => reads.proposalLabel(place, proposalId, viewer)),
  };
}

function siteLabels(customerId: string, productId: string, callerOf: () => string | null) {
  return async (subject: { kind: 'area' | 'request'; id: string }): Promise<string | null> => {
    const sub = callerOf();
    const reads = findSiteAskReads();
    if (sub === null || reads === undefined) return null;
    try {
      const viewer = await sessionViewer(sub);
      const seen = await siteSeen(viewer, customerId, productId);
      return await reads.labelOf(seen.place, seen.personId, subject, viewer);
    } catch (error) {
      if (error instanceof SiteAskNotFound) return null;
      throw error;
    }
  };
}

function siteProjects(
  customerId: string,
  productId: string,
  callerOf: () => string | null,
): SiteProjectChooser {
  return async (draft) => {
    const sub = callerOf();
    const reads = findSiteAskReads();
    if (sub === null || reads === undefined)
      throw new ToolErrorForModel('UNAVAILABLE', 'Not available right now.');
    try {
      const viewer = await sessionViewer(sub);
      const seen = await siteSeen(viewer, customerId, productId);
      return await reads.projectsFor(seen.place, draft, viewer);
    } catch (error) {
      if (error instanceof SiteAskNotFound) throw new ToolErrorForModel('NOT_FOUND', 'Not found.');
      throw error;
    }
  };
}

function bindSiteWork(
  server: SessionToolServer,
  conversation: ConversationView,
  site: boolean,
  callerOf: () => string | null,
): SessionToolServer {
  const productId = site ? siteProductOf(conversation.ref) : null;
  const { customerId } = conversation;
  if (server.serverName !== 'product' || !productId || !customerId) return server;
  const labelOf = siteLabels(customerId, productId, callerOf);
  const controls = siteControlFacts(customerId, productId, callerOf);
  const choose = siteProjects(customerId, productId, callerOf);
  const place = { conversationId: conversation.id, customerId, productId };
  return {
    ...server,
    tools: server.tools.map((tool) => {
      if (tool.name === 'product_work_create' || tool.name === 'product_work_edit')
        return siteWorkTool(tool, customerId, productId, choose);
      if (SITE_ACT_TOOLS.has(tool.name)) return siteActTool(tool, place, labelOf, controls);
      return tool;
    }),
  };
}

function candidatesOf(policy: AskAccessPolicy): readonly ToolRef[] {
  if (policy.everyTool)
    return toolsets().flatMap((set) =>
      set.tools.map((tool) => ({ toolset: set.id, tool: tool.name })),
    );
  return mountable(conversationTools(policy.access));
}

function hiddenFromOpener(
  policy: AskAccessPolicy,
  opener: string,
  conversation: ConversationView,
): boolean {
  return policy.ownerOnly && opener !== conversation.openedBy;
}

function offersAct(offered: readonly ToolRef[]): boolean {
  return offered.some(
    (ref) =>
      getToolset(ref.toolset as ToolsetId).tools.find((tool) => tool.name === ref.tool)?.effect ===
      'act',
  );
}

function mountedResult(
  conversation: ConversationView,
  policy: AskAccessPolicy,
  servers: SessionToolServer[],
  offered: readonly ToolRef[],
  { reads, pictures, extra }: Awaited<ReturnType<typeof additionalServers>>,
): MountedToolsets {
  const named = [
    ...(reads?.tools.map((tool) => ({ toolset: SITE_READS_SERVER, tool: tool.name })) ?? []),
    ...offered,
    ...extra,
  ];
  if (extra.length > 0) servers.push(pictures);
  if (reads !== null) servers.unshift(reads);
  getLogger().info(
    {
      conversationId: conversation.id,
      purpose: conversation.purpose,
      ...(conversation.purpose === 'assist' && { access: policy.access }),
      tools: named.map((ref) => `${ref.toolset}.${ref.tool}`),
    },
    'conversation.toolsets.mounted',
  );
  return {
    toolsets: servers,
    allowedTools: named.map((ref) => toolWireNameIn(ref.toolset as ToolsetId, ref.tool)),
    promptLine: [
      promptLineOf(named),
      conversation.purpose !== 'assist' && offersAct(offered) ? policy.actLine : '',
      picturesGuidance(extra.map((ref) => ref.tool)),
    ]
      .filter(Boolean)
      .join(' '),
  };
}

async function activityFor(
  conversation: ConversationView,
  deps: ConversationToolsetsDeps,
): Promise<ActivityReader | null> {
  const { customerId, purpose, askAccess, ref } = conversation;
  if (purpose !== 'assist' || !customerId) return null;
  if (askAccess !== 'site') return (await deps.coreActivity?.(conversation)) ?? null;
  const productId = siteProductOf(ref);
  if (productId === null) return null;
  return async (sub, window) => {
    const viewer = await sessionViewer(sub);
    const shown = findSiteAskReads();
    if (!shown) throw new SiteAskNotFound();
    const seen = await siteSeen(viewer, customerId, productId);
    return shown.activity(seen.place, seen.personId, window, viewer);
  };
}

async function additionalServers(
  conversation: ConversationView,
  siteReads: boolean,
  callerOf: () => string | null,
  callers: ConversationCallers | undefined,
  deps: ConversationToolsetsDeps,
) {
  const pictures = pictureServer(
    conversation,
    siteReads ? callerOf : () => callers?.current(conversation.sessionKey) ?? null,
    {
      access: deps.access,
      activity: await activityFor(conversation, deps),
      emit: (sessionKey, name, payload) =>
        getConversations().emitPurposeEvent(sessionKey, name, payload),
    },
  );
  const reads = siteReads ? siteReadsServer(conversation, callerOf, pictures) : null;
  const extra = siteReads
    ? []
    : pictures.tools.map((tool) => ({ toolset: pictures.serverName, tool: tool.name }));
  return { reads, pictures, extra };
}

export class ConversationToolsetsService implements ConversationToolsets {
  constructor(private readonly deps: ConversationToolsetsDeps) {}

  async mount(input: MountToolsetsInput): Promise<MountedToolsets> {
    const { conversation, model } = input;
    const purpose = purposeById(conversation.purpose);
    const policy = askAccessPolicy(
      conversation.purpose === 'assist' ? conversation.askAccess : undefined,
    );
    const candidates = candidatesOf(policy);
    const siteReads = policy.access === 'site';
    if (purpose === undefined) return NOTHING_MOUNTED;

    const key = conversation.sessionKey;
    const callers = this.deps.callers?.();
    const opener = await this.openerOf(input, callers);
    if (opener === null || hiddenFromOpener(policy, opener, conversation)) return NOTHING_MOUNTED;
    const way = {
      way: 'conversation' as const,
      conversationId: conversation.id,
      customerId: await scopeCustomerOf(purpose.access, conversation),
      model,
      ...(conversation.purpose === 'assist' && { access: policy.access }),
    };
    const offered = policy.everyTool
      ? await offeredTools(
          opener,
          way,
          toolsets().flatMap((set) => set.tools.map((tool) => ({ toolset: set.id, tool }))),
        )
      : await this.deps
          .access()
          .offeredTools({ kind: 'person', sub: opener }, conversation, candidates);
    const callerOf = () => (callers === undefined ? opener : callers.current(key));
    const additional = await additionalServers(
      conversation,
      siteReads,
      callerOf,
      callers,
      this.deps,
    );
    const { reads, extra } = additional;
    if (offered.length === 0 && reads === null && extra.length === 0) return NOTHING_MOUNTED;

    const roomPeople = await this.roomPeople(key);
    const ctx = {
      way,
      // The sender of the running turn, read on every call; with no callers wired, the opener.
      callerOf,
      book: PeopleBook.rebuild(opener, roomPeople),
      roomPeople: () => roomPeople,
      ...(this.deps.cardWaitMs !== undefined && { cardWaitMs: this.deps.cardWaitMs }),
    };
    const servers: SessionToolServer[] = [];
    for (const id of TOOLSET_IDS) {
      if (!offered.some((ref) => ref.toolset === id)) continue;
      const server = guardedServer(getToolset(id), offered, ctx);
      servers.push(bindSiteWork(server, conversation, siteReads, callerOf));
    }
    return mountedResult(conversation, policy, servers, offered, additional);
  }

  // Whose grants decide the offer, and the running turn's sender until the first message is taken.
  private async openerOf(
    input: MountToolsetsInput,
    callers: ConversationCallers | undefined,
  ): Promise<string | null> {
    const key = input.conversation.sessionKey;
    const given = input.opener ?? null;
    if (given !== null && personOfBy(given) !== null) {
      callers?.consumed(key, given);
      return given;
    }
    if (callers !== undefined) return callers.restore(key, input.conversation.openedBy);
    const openedBy = input.conversation.openedBy;
    return openedBy !== null && personOfBy(openedBy) !== null ? openedBy : null;
  }

  // The people who wrote in the room, in order of their first message.
  private async roomPeople(key: string): Promise<string[]> {
    const events = await this.deps.log().readLatest(key, ROOM_TAIL);
    const people: string[] = [];
    for (const event of events) {
      if (event.kind !== 'owner.text' && event.kind !== 'owner.answer') continue;
      const by = event.by;
      if (by === undefined || personOfBy(by) === null || people.includes(by)) continue;
      people.push(by);
    }
    return people;
  }
}
