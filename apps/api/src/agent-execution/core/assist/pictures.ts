import type { PersonActor } from '../../../shared/core/domain/actor.js';
import {
  agentFileOwner,
  askConversationOwner,
} from '../../../work-tracking/core/ports/Attachments.port.js';
import { personOfBy } from '../conversations/access.js';
import { ToolErrorForModel } from '../conversations/tool-guard.js';
import type { IConversationAccess } from '../ports/ConversationAccess.port.js';
import {
  type ConversationImageFiles,
  findConversationImageFiles,
} from '../ports/ConversationImageFiles.port.js';
import type { ConversationView } from '../ports/Conversations.port.js';
import type { SessionToolServer } from '../ports/session-tools.js';
import { type PictureStorage, storedPicture } from './picture-upload.js';
import {
  SITE_ACTIVITY_TOOL,
  type SiteActivityToolDeps,
  siteActivityTool,
} from './site-activity.js';
import { SITE_DIAGRAM_TOOL, siteDiagramTool } from './site-diagram.js';
import {
  comparisonTool,
  SITE_COMPARISON_TOOL,
  SITE_IMAGE_OWNER,
  SITE_IMAGE_TOOL,
  siteImageTool,
} from './site-images.js';
import { SITE_MOCKUP_TOOL, siteMockupTool } from './site-mockup.js';

interface PictureDeps extends PictureStorage {
  activity?: SiteActivityToolDeps['activity'] | null;
  access: () => Pick<IConversationAccess, 'canWrite'>;
  images?: () => ConversationImageFiles | undefined;
}

function writerOf(
  conversation: ConversationView,
  callerOf: () => string | null,
  deps: PictureDeps,
  site: boolean,
) {
  return async (): Promise<PersonActor> => {
    const sub = callerOf();
    const caller = sub ? personOfBy(sub) : null;
    if (
      !caller ||
      ((site || conversation.purpose === 'target_chat') && sub !== conversation.openedBy)
    )
      throw new ToolErrorForModel('NOT_FOUND', 'Not found.');
    if (!site) {
      const decision = await deps.access().canWrite(caller, conversation.id);
      if (!decision.ok) throw new ToolErrorForModel(decision.code, decision.says);
    }
    return caller;
  };
}

export function pictureServer(
  conversation: ConversationView,
  callerOf: () => string | null,
  deps: PictureDeps,
): SessionToolServer {
  const server: SessionToolServer = { serverName: 'pictures', tools: [] };
  const { purpose, type, customerId, id } = conversation;
  const ask = purpose === 'assist';
  const target = purpose === 'target_chat' && (type === 'work_item' || type === 'form');
  if (!ask && !target) return server;
  const site = ask && conversation.askAccess === 'site';
  if (site && (!customerId || !conversation.openedBy)) return server;
  const writer = writerOf(conversation, callerOf, deps, site);
  const diagram = siteDiagramTool(conversation, writer, { emit: deps.emit, download: site });
  const comparison = comparisonTool(conversation, writer, deps.emit);
  if (!ask || customerId === null) {
    server.tools.push(comparison, diagram);
    return server;
  }
  const image = siteImageTool(
    conversation,
    writer,
    storedPicture(conversation, customerId, deps, () =>
      site ? { kind: SITE_IMAGE_OWNER, id } : askConversationOwner(id),
    ),
    deps.images ?? findConversationImageFiles,
  );
  const mockup = siteMockupTool(
    writer,
    storedPicture(conversation, customerId, deps, (fileId) =>
      site ? agentFileOwner(id, fileId) : askConversationOwner(id),
    ),
    site
      ? 'It appears in the conversation; it returns the fileId, which site_file_attach can keep with a request.'
      : 'It appears in the conversation.',
  );
  server.tools.push(image, comparison, mockup, diagram);
  if (deps.activity)
    server.tools.push(
      siteActivityTool(
        conversation,
        writer,
        site ? ' Call it after site_work_activity and your short summary.' : '',
        { activity: deps.activity, emit: deps.emit },
      ),
    );
  return server;
}

const guidance = new Map([
  [
    SITE_ACTIVITY_TOOL,
    'Use site_show_activity to chart who worked on this product over a time window.',
  ],
  [
    SITE_DIAGRAM_TOOL,
    'Draw solution architecture with site_draw_diagram as a Mermaid flowchart or sequence diagram.',
  ],
  [
    SITE_MOCKUP_TOOL,
    'For a UI change, read the real screen in the code, then call site_show_mockup with a realistic before and after HTML document. Ask for missing details when the current layout is unknown.',
  ],
  [SITE_COMPARISON_TOOL, 'Use site_show_comparison for a quick before and after sketch.'],
  [SITE_IMAGE_TOOL, 'Use site_show_image for an image file in the code.'],
]);
export function picturesGuidance(mountedNames: readonly string[]) {
  const lines = [...guidance]
    .filter(([name]) => mountedNames.includes(name))
    .map(([, line]) => line);
  return lines.length === 0
    ? ''
    : ['You can make pictures: never say you cannot draw.', ...lines].join(' ');
}
