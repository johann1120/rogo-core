// Only accepted projected designs reach this reader. Exact target metadata is authoritative;
// legacy citations are passed to the evidence adapter for resolution against committed code.
import { databaseTargetSchema, type PlannedDatabaseTarget } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import { structuredLocator } from '../../../../shared/core/domain/citation/index.js';
import { canonicalJson } from '../../../../shared/core/domain/content-digest.js';
import { readDoerDelivery } from '../../doer-reviewer/delivery.js';
import type { DesignOutputs } from './areas.js';

export function plannedDatabaseTargetsOf(design: DesignOutputs): PlannedDatabaseTarget[] {
  // A detailed design supersedes its earlier high-level design's intentions.
  const output = design.detailed ?? design.architect;
  if (output === null) return [];
  const payload = readDoerDelivery(output, { side: 'doer' }).read.payloads.stored;
  const changes = isRecord(payload) ? payload['dataModelChanges'] : undefined;
  if (!Array.isArray(changes)) return [];
  const targets: PlannedDatabaseTarget[] = [];
  for (const change of changes as unknown[]) {
    if (!isRecord(change)) continue;
    targets.push(...explicitTargetOf(change), ...citationTargetsOf(change));
  }
  return [...new Map(targets.map((target) => [canonicalJson(target), target])).values()];
}

// The change's own `databaseTarget`, when it parses: a SQL table as given, a Prisma model only
// when its path is a `schema.prisma`.
function explicitTargetOf(change: Record<string, unknown>): PlannedDatabaseTarget[] {
  const explicit = databaseTargetSchema.safeParse(change['databaseTarget']);
  if (!explicit.success) return [];
  if (explicit.data.kind === 'sql_table') return [explicit.data];
  const place = structuredLocator({ path: explicit.data.path, symbol: explicit.data.model });
  if (place.path?.endsWith('schema.prisma') !== true) return [];
  return [{ ...explicit.data, path: place.path }];
}

// The change's citations of a symbol in a `schema.prisma` or a `.sql` file.
function citationTargetsOf(change: Record<string, unknown>): PlannedDatabaseTarget[] {
  const citations = change['citations'];
  const targets: PlannedDatabaseTarget[] = [];
  for (const citation of Array.isArray(citations) ? (citations as unknown[]) : []) {
    if (
      !isRecord(citation) ||
      typeof citation['path'] !== 'string' ||
      typeof citation['symbol'] !== 'string'
    )
      continue;
    const place = structuredLocator({ path: citation['path'], symbol: citation['symbol'] });
    if (place.path === null || !('symbol' in place)) continue;
    if (!place.path.endsWith('schema.prisma') && !place.path.endsWith('.sql')) continue;
    targets.push({ kind: 'citation', path: place.path, symbol: place.symbol });
  }
  return targets;
}
