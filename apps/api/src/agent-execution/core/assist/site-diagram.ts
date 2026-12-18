import {
  SITE_DIAGRAM_SOURCE_MAX,
  type SiteDiagram,
  type SiteDiagramKind,
  siteDiagramSchema,
} from '@rogo/site-api';
import { z } from 'zod';
import { getLogger } from '../../../logger.js';
import { ToolErrorForModel } from '../conversations/tool-guard.js';
import type { ConversationView } from '../ports/Conversations.port.js';
import type { SessionToolDefinition } from '../ports/session-tools.js';
import { SITE_DIAGRAM_EVENT } from './site-filter.js';

export const SITE_DIAGRAM_TOOL = 'site_draw_diagram';

const KINDS = new Map<string, SiteDiagramKind>([
  ['flowchart', 'flowchart'],
  ['graph', 'flowchart'],
  ['sequencediagram', 'sequence'],
  ['statediagram', 'state'],
  ['statediagram-v2', 'state'],
  ['classdiagram', 'class'],
  ['erdiagram', 'er'],
  ['timeline', 'timeline'],
  ['mindmap', 'mindmap'],
  ['journey', 'journey'],
  ['gantt', 'gantt'],
]);

const input = z.object({
  title: z.string().trim().min(1).max(80).describe('A short title for the picture.'),
  source: z
    .string()
    .min(1)
    .describe(
      'Mermaid source. Start with flowchart, sequenceDiagram, stateDiagram-v2, classDiagram, erDiagram, timeline, mindmap, journey or gantt. Plain text labels only.',
    ),
});

export class SiteDiagramRefused extends Error {}

function contentLines(source: string): string[] {
  return source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('%%'));
}

function kindOf(source: string): SiteDiagramKind {
  const first = contentLines(source)[0]?.split(/\s+/)[0]?.toLowerCase() ?? '';
  const kind = KINDS.get(first);
  if (kind === undefined)
    throw new SiteDiagramRefused(
      'The first line must name the diagram: flowchart, sequenceDiagram, stateDiagram-v2, classDiagram, erDiagram, timeline, mindmap, journey or gantt.',
    );
  return kind;
}

function withoutAnnotations(line: string): string {
  return line.replaceAll(/<<[^<>]*>>/g, '').replaceAll(/<br\s*\/?>/gi, '');
}

export function checkDiagram(title: string, source: string): SiteDiagram {
  if (source.length > SITE_DIAGRAM_SOURCE_MAX)
    throw new SiteDiagramRefused(
      `The source is longer than ${String(SITE_DIAGRAM_SOURCE_MAX)} characters; draw less.`,
    );
  if (/%%\s*\{/.test(source))
    throw new SiteDiagramRefused('Leave out %%{init} and %%{config} directives.');
  const lines = source.split(/\r?\n/);
  if (lines.some((line) => /^\s*click\s/i.test(line) || /\bhref\b|javascript:/i.test(line)))
    throw new SiteDiagramRefused('Leave out click, href and links; the picture is not clickable.');
  if (lines.some((line) => /<\/?[a-z]/i.test(withoutAnnotations(line))))
    throw new SiteDiagramRefused('Use plain text labels; no HTML.');
  return siteDiagramSchema.parse({ title, kind: kindOf(source), source });
}

export interface SiteDiagramToolDeps {
  emit: (sessionKey: string, name: string, payload: SiteDiagram) => Promise<void>;
}

export function siteDiagramTool(
  conversation: ConversationView,
  callerOf: () => string | null,
  deps: SiteDiagramToolDeps,
): SessionToolDefinition {
  return {
    name: SITE_DIAGRAM_TOOL,
    description:
      'Draw a picture for the person with Mermaid: a flow, steps, who talks to whom, states, a timeline or a mind map. They see the drawing and the title, and can download it. Plain text labels only; no styling directives, links or HTML.',
    inputSchema: input.shape,
    handler: async (raw) => {
      if (!conversation.openedBy || callerOf() !== conversation.openedBy)
        throw new ToolErrorForModel('NOT_FOUND', 'Not found.');
      const parsed = input.safeParse(raw);
      if (!parsed.success) throw new ToolErrorForModel('INVALID', 'Give a title and the source.');
      let diagram: SiteDiagram;
      try {
        diagram = checkDiagram(parsed.data.title, parsed.data.source);
      } catch (error) {
        if (error instanceof SiteDiagramRefused)
          throw new ToolErrorForModel('INVALID', error.message);
        throw error;
      }
      try {
        await deps.emit(conversation.sessionKey, SITE_DIAGRAM_EVENT, diagram);
      } catch (error) {
        getLogger().warn(
          { conversationId: conversation.id, err: error },
          'conversation.site_diagram_failed',
        );
        throw new ToolErrorForModel('UNAVAILABLE', 'Not available right now.');
      }
      return { shown: true, kind: diagram.kind };
    },
  };
}
