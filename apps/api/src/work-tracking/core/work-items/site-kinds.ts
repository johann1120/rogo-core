import type { WorkItemKind } from '@rogo/api-schemas';
import type { RequestKind } from '../ports/RequestReads.port.js';

export const SITE_KIND_OF = {
  initiative: null,
  epic: 'request',
  request: 'request',
  bug: 'bug',
  tech_debt: 'request',
} as const satisfies Record<WorkItemKind, RequestKind | null>;

const rows = new Map<string, RequestKind | null>(Object.entries(SITE_KIND_OF));

export function siteKindOf(kind: WorkItemKind): RequestKind | null {
  const row = rows.get(kind);
  if (row === undefined) throw new Error(`No site kind for ${kind}`);
  return row;
}

export const SITE_WORK_KINDS: readonly WorkItemKind[] = (
  Object.keys(SITE_KIND_OF) as WorkItemKind[]
).filter((kind) => siteKindOf(kind) !== null);
