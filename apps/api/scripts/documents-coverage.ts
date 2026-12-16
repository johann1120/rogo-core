// documents:coverage — do we need more `_rogo/` documents? (design-review-convergence 7.10)
//
//   pnpm documents:coverage                                  # develop (scripts/cr-exec.sh)
//   ROGO_CR_ENV=local pnpm documents:coverage -- --repository rogo-mvp-test --since 2026-10-01
//   pnpm documents:coverage -- --repository <name|id> --catalog <path> --json
//
// Reads the latest run audits (`audit@4` on: `run_insights.v_coverage`, `v_obligation_ledger`) and
// prints the coverage gauge across runs (`run-insights/core/run-audit/coverage-report.ts`): code
// the runs changed that no `must`/`explain` obligation reached, review findings no obligation
// covers grouped by area and concern (a recurring group is a candidate rule), dead obligations,
// and `explain` obligations whose level drifts. `--catalog <path>` compiles the repository's
// catalog and code map at that path (one the script can read — inside the api container that is
// the repository's clone): uncovered code the catalog now reaches is said so, through the area
// hierarchy, and owed obligations no run was ever given are listed as dead. Read-only. The
// `rogo-documents` skill reads `--json` on refresh and proposes documents; it writes none.
//
// Reads DATABASE_URL directly, like cr-timing.

import path from 'node:path';
import { parseArgs } from 'node:util';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

import { compileAreaIndex } from '../src/governance/core/code-map-driven-governance/area-map.js';
import { meetingIds } from '../src/governance/core/code-map-driven-governance/hierarchy.js';
import { compileDocumentIndex } from '../src/governance/core/document-driven-governance/compile.js';
import { isDeliverable } from '../src/governance/core/document-driven-governance/select.js';
import { obligationsOf } from '../src/governance/core/obligation-ledger/extract.js';
import {
  type CatalogFacts,
  coverageReport,
  renderCoverageReport,
} from '../src/run-insights/core/run-audit/coverage-report.js';
import { PrismaRunAuditCoverage } from '../src/run-insights/infrastructure/data/prisma/run-audit/PrismaRunAuditCoverage.js';

const USAGE =
  'usage: pnpm documents:coverage -- [--repository <name|id>] [--since <date>] [--catalog <path>] [--json]';

function parse(): {
  repository: string | null;
  since: Date;
  catalog: string | null;
  json: boolean;
} {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((arg) => arg !== '--'),
    options: {
      repository: { type: 'string' },
      since: { type: 'string' },
      catalog: { type: 'string' },
      json: { type: 'boolean' },
    },
    allowPositionals: false,
  });
  const since = values.since === undefined ? new Date(0) : new Date(values.since);
  if (Number.isNaN(since.getTime())) {
    console.error(USAGE);
    process.exit(2);
  }
  return {
    repository: values.repository ?? null,
    since,
    catalog:
      values.catalog === undefined
        ? null
        : path.resolve(process.env['INIT_CWD'] ?? process.cwd(), values.catalog),
    json: values.json === true,
  };
}

async function catalogAt(repo: string): Promise<CatalogFacts> {
  const index = await compileDocumentIndex(repo);
  const areas = await compileAreaIndex(repo);
  const obligations = index.documents
    .filter((doc) => isDeliverable(doc))
    .flatMap((doc) =>
      obligationsOf(doc).map((obligation) => ({
        id: obligation.id,
        documentId: obligation.documentId,
        level: obligation.level,
        functionalAreas: doc.functionalAreas,
        paths: doc.paths,
        excludePaths: doc.excludePaths,
      })),
    );
  return { obligations, meets: (area) => meetingIds(areas, [area], { withFormer: true }) };
}

async function main(): Promise<void> {
  const args = parse();
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env['DATABASE_URL'] ?? '' }),
  });
  try {
    const reads = new PrismaRunAuditCoverage(prisma);
    let repositoryId: string | null = null;
    if (args.repository !== null) {
      repositoryId = await reads.repositoryIdOf(args.repository);
      if (repositoryId === null) {
        console.error(
          `documents:coverage: no single repository named or numbered '${args.repository}'`,
        );
        process.exitCode = 2;
        return;
      }
    }
    const scope = { repositoryId, since: args.since };
    const report = coverageReport({
      coverage: await reads.coverage(scope),
      stats: await reads.stats(scope),
      catalog: args.catalog === null ? null : await catalogAt(args.catalog),
    });
    console.log(args.json ? JSON.stringify(report, null, 2) : renderCoverageReport(report));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

await main();
