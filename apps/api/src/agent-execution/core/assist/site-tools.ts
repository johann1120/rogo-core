import type { ToolRef } from '../ports/ConversationPurposes.port.js';

export const SITE_READS_SERVER = 'site';

const PRODUCT_WRITES = [
  'area_create',
  'area_rename',
  'area_reparent',
  'area_archive',
  'product_work_create',
  'idea_capture',
  'idea_edit',
  'note_add',
] as const;

export const SITE_ASK_TOOLS: readonly ToolRef[] = PRODUCT_WRITES.map((tool) => ({
  toolset: 'product',
  tool,
}));

export function onSiteList(toolset: string, tool: string): boolean {
  return SITE_ASK_TOOLS.some((ref) => ref.toolset === toolset && ref.tool === tool);
}
