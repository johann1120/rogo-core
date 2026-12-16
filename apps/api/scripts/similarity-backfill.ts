// Similarity backfill (intake detailed design Phase 4): index every existing
// CR once, so the finder is useful on day one rather than only for work
// assessed after the feature shipped. Invoked once at deploy.
//
//   pnpm --filter @rogo/api exec tsx scripts/similarity-backfill.ts
//
// IDEMPOTENT: upsert is keyed by CR id, so a re-run replaces rows rather
// than duplicating them — safe to run again after a partial failure.

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { assessmentDraftSchema, type SubmitAssessmentInput } from '@rogo/api-schemas';

import { buildSimilarityText } from '../src/change-requests/core/intake/similarity/SimilarCrFinder.js';
import type { ISimilarityIndex } from '../src/platform/core/ports/SimilarityIndex.port.js';

export interface BackfillResult {
  indexed: number;
  failed: number;
}

// The CR fields the indexed text is composed from, plus the request-intake
// conversation's persisted draft.
interface BackfillRow {
  id: string;
  title: string;
  description: string | null;
  outputData: unknown;
}

export interface BackfillDeps {
  // Every CR with its request-intake activity record's outputData (null when
  // the CR never reached assessment).
  loadRows(): Promise<BackfillRow[]>;
  index: ISimilarityIndex;
  onError(changeRequestId: string, error: unknown): void;
}

// Exported so the unit test can prove idempotency (run twice, same rows)
// against the lexical adapter without a database.
export async function backfillSimilarityIndex(deps: BackfillDeps): Promise<BackfillResult> {
  const rows = await deps.loadRows();
  let indexed = 0;
  let failed = 0;

  for (const row of rows) {
    try {
      await deps.index.upsert({
        changeRequestId: row.id,
        text: buildSimilarityText(row, submittedFrom(row.outputData)),
      });
      indexed += 1;
    } catch (error) {
      failed += 1;
      deps.onError(row.id, error);
    }
  }

  return { indexed, failed };
}

// A CR whose assessment persisted has the richer indexed surface (restated
// ask + requirement statements + areas). No record, no submission, or an
// old-shape draft → undefined, and the CR indexes from title + description.
function submittedFrom(outputData: unknown): SubmitAssessmentInput | undefined {
  const parsed = assessmentDraftSchema.safeParse(outputData);
  return parsed.success ? parsed.data.submitted : undefined;
}

async function main(): Promise<void> {
  const databaseUrl = process.env['DATABASE_URL'];
  if (databaseUrl === undefined || databaseUrl === '') {
    throw new Error('DATABASE_URL is required to run the similarity backfill.');
  }
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });

  // The backfill runs against the SAME adapter the api is configured with —
  // an explicit env choice, not a guess. Importing the wiring here would drag
  // in Temporal/Redis, so the adapter is constructed directly.
  const adapter = process.env['SIMILARITY_ADAPTER'];
  let index: ISimilarityIndex;
  if (adapter === 'pgvector') {
    const apiKey = process.env['VOYAGE_API_KEY'];
    if (apiKey === undefined || apiKey === '') {
      throw new Error('SIMILARITY_ADAPTER=pgvector requires VOYAGE_API_KEY.');
    }
    const [{ PgVectorSimilarityIndex }, { VoyageEmbeddingProvider }] = await Promise.all([
      import('../src/platform/infrastructure/data/frozen/PgVectorSimilarityIndex.js'),
      import('../src/platform/infrastructure/data/similarity/VoyageEmbeddingProvider.js'),
    ]);
    index = new PgVectorSimilarityIndex(prisma, new VoyageEmbeddingProvider(apiKey));
  } else if (adapter === 'lexical') {
    // In-process index: backfilling it from a one-shot script indexes into a
    // map that dies with the process. Refuse loudly rather than reporting a
    // successful backfill that indexed nothing durable.
    throw new Error(
      'SIMILARITY_ADAPTER=lexical holds its index in memory — a backfill would not persist. Run with pgvector.',
    );
  } else {
    throw new Error(
      `SIMILARITY_ADAPTER must be 'pgvector' or 'lexical' (got ${String(adapter)}). Set it explicitly.`,
    );
  }

  try {
    const result = await backfillSimilarityIndex({
      index,
      loadRows: async () => {
        const crs = await prisma.changeRequest.findMany({
          where: { isArchived: false },
          select: {
            id: true,
            title: true,
            description: true,
            activityRecords: {
              where: { activityType: 'request_intake' },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { outputData: true },
            },
          },
        });
        return crs.map((cr) => ({
          id: cr.id,
          title: cr.title,
          description: cr.description,
          outputData: cr.activityRecords[0]?.outputData ?? null,
        }));
      },
      onError: (changeRequestId, error) => {
        console.error(`failed ${changeRequestId}: ${String(error)}`);
      },
    });
    console.log(JSON.stringify(result));
    process.exit(result.failed > 0 ? 1 : 0);
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1]?.endsWith('similarity-backfill.ts')) {
  await main();
}
