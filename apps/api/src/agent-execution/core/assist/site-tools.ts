import type { ToolRef } from '../ports/ConversationPurposes.port.js';

export const SITE_READS_SERVER = 'site';

const PRODUCT_WRITES = [
  'area_create',
  'area_rename',
  'area_reparent',
  'area_archive',
  'product_work_create',
  'product_work_edit',
  'note_add',
  'site_file_attach',
  'site_file_detach',
  'site_note_add',
  'site_note_remove',
  'site_request_start',
  'site_request_hold',
  'site_request_resume',
  'site_request_cancel',
  'site_request_release',
  'site_request_close',
  'site_proposal_accept',
  'site_proposal_decline',
] as const;

export const SITE_ASK_TOOLS: readonly ToolRef[] = PRODUCT_WRITES.map((tool) => ({
  toolset: 'product',
  tool,
}));

export function onSiteList(toolset: string, tool: string): boolean {
  return SITE_ASK_TOOLS.some((ref) => ref.toolset === toolset && ref.tool === tool);
}

export function siteProductOf(ref: unknown): string | null {
  if (ref === null || typeof ref !== 'object') return null;
  const value = new Map<string, unknown>(Object.entries(ref)).get('siteProductId');
  return typeof value === 'string' && value !== '' ? value : null;
}
