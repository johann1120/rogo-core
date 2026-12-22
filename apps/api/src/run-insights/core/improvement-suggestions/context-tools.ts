// The improvement suggestions kind's context tools (_plans/tech-debt-from-retros/
// top-improvements-tool.md, 5.2): read-only, each inside the run's customer scope — a pinned run's
// customer only, every customer's for a run across them (arch.run-record-and-analysis #8: never a
// write tool). Mounted on the `run_record` server beside the record tools.

import { isTerminalCrStatus } from '@rogo/api-schemas';
import { z } from 'zod';

import type { SessionToolDefinition } from '../../../agent-execution/core/ports/session-tools.js';
import { ToolCallRefusedError } from '../../../agent-execution/core/ports/session-tools.js';
import type { ChangeRequestSummary } from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { WorkItemSummary } from '../../../work-tracking/core/ports/WorkItemReader.port.js';
import type { OpenTargets } from '../../../work-tracking/core/ports/WorkItemsInFlight.port.js';
import { customerScopeOf } from '../run-analysis/domain/asker.js';
import type { ContextToolSet, ContextToolsInput } from '../run-analysis/kinds/context-tools.js';
import { getImprovementReads, type ImprovementReads } from './reads.js';

const ROGO = Viewer.rogo('run insights read the runs they analyse');

export const CONTEXT_TOOL_NAMES = [
  'open_work',
  'crs_in_flight',
  'commits_since',
  'past_suggestions',
] as const;

const OPEN_STATUSES = ['todo', 'in_progress'] as const;
const OPEN_WORK_LIMIT = 100;
const CRS_LIMIT = 20;
const COMMITS_LIMIT = 50;
const PAST_LIMIT_MAX = 20;

function tool(
  name: (typeof CONTEXT_TOOL_NAMES)[number],
  description: string,
  inputSchema: z.ZodRawShape,
  run: (input: Record<string, unknown>) => Promise<unknown>,
): SessionToolDefinition {
  return { name, description, inputSchema, handler: (input) => run(input) };
}

// The customer a run may read: the pinned one, or any for a run across customers.
class Scope {
  constructor(
    private readonly reads: ImprovementReads,
    private readonly pinned: string | null,
  ) {}

  customer(customerId: string): void {
    if (this.pinned !== null && customerId !== this.pinned) {
      throw new ToolCallRefusedError(`this run reads customer ${this.pinned}'s only`);
    }
  }

  async repository(repositoryId: string): Promise<void> {
    const customerId = await this.reads.customerOfRepository(repositoryId);
    if (customerId === null) throw new ToolCallRefusedError(`no repository ${repositoryId}`);
    this.customer(customerId);
  }
}

// One open work item, as `open_work` lists it, from either read.
function workItemRow(item: OpenTargets | WorkItemSummary) {
  return 'workItemId' in item
    ? {
        id: item.workItemId,
        ref: item.displayNumber,
        kind: item.kind,
        title: item.title,
        status: item.status,
      }
    : {
        id: item.id,
        ref: item.displayNumber,
        kind: item.kind,
        title: item.title,
        status: item.status,
      };
}

// A customer's open work items matching `q`.
async function searchOpen(reads: ImprovementReads, customerId: string, q: string) {
  const found = await reads.workItems.list(
    customerId,
    {
      statuses: OPEN_STATUSES,
      q,
      limit: OPEN_WORK_LIMIT,
    },
    ROGO,
  );
  return found;
}

function crRow(cr: ChangeRequestSummary) {
  return {
    ref: cr.displayNumber,
    id: cr.id,
    repositoryId: cr.repositoryId,
    title: cr.title,
    status: cr.status,
    updatedAt: cr.updatedAt,
  };
}

function buildTools(reads: ImprovementReads, input: ContextToolsInput): SessionToolDefinition[] {
  const scope = new Scope(reads, customerScopeOf(input.asker));
  return [
    tool(
      'open_work',
      "A customer's open work items (To Do, In Progress): number, kind, status, title and the areas each targets. `q` narrows by a number or words of the title.",
      { customerId: z.string().min(1), q: z.string().min(1).max(200).optional() },
      async (args) => {
        const customerId = String(args['customerId']);
        scope.customer(customerId);
        const open = await reads.inFlight.openTargets(customerId, ROGO);
        const targets = new Map(open.map((o) => [o.workItemId, o.targets]));
        const q = typeof args['q'] === 'string' ? args['q'] : undefined;
        const listed = q === undefined ? open : await searchOpen(reads, customerId, q);
        const items = listed.map((i) => workItemRow(i));
        return {
          customerId,
          workItems: items
            .slice(0, OPEN_WORK_LIMIT)
            .map((i) => ({ ...i, targets: targets.get(i.id) ?? [] })),
        };
      },
    ),
    tool(
      'crs_in_flight',
      'Change requests in flight (not completed, failed or cancelled) in these repositories, like the text or matching it by number or words of the title.',
      {
        repositoryIds: z.array(z.string().min(1)).min(1).max(10),
        text: z.string().min(2).max(2000),
      },
      async (args) => {
        const repositoryIds = (args['repositoryIds'] as string[]).map(String);
        for (const repositoryId of repositoryIds) await scope.repository(repositoryId);
        const text = String(args['text']);
        const [like, matching] = await Promise.all([
          reads.crs.similar({ repositoryIds, text, limit: CRS_LIMIT }, ROGO),
          reads.crs.search({ repositoryIds, q: text, limit: CRS_LIMIT }, ROGO),
        ]);
        const byId = new Map<string, ChangeRequestSummary>();
        for (const cr of [...like, ...matching]) {
          if (!isTerminalCrStatus(cr.status) && !byId.has(cr.id)) byId.set(cr.id, cr);
        }
        return { changeRequests: [...byId.values()].map((cr) => crRow(cr)) };
      },
    ),
    tool(
      'commits_since',
      "Commits in a repository's clone after `fromSha` up to its head, newest first, optionally only those touching `paths`: sha, date, subject and the paths each changed. `commits: null` means the clone does not have `fromSha` — no evidence either way.",
      {
        repositoryId: z.string().min(1),
        fromSha: z.string().min(4).max(64),
        paths: z.array(z.string().min(1)).max(20).optional(),
      },
      async (args) => {
        const repositoryId = String(args['repositoryId']);
        await scope.repository(repositoryId);
        const paths = Array.isArray(args['paths']) ? (args['paths'] as string[]) : undefined;
        const commits = await reads.log.log(repositoryId, {
          fromSha: String(args['fromSha']),
          ...(paths !== undefined && { paths }),
          limit: COMMITS_LIMIT,
        });
        return commits === null
          ? {
              commits: null,
              says: 'The clone does not have fromSha (or the repository has no clone here): nothing can be said about what changed since.',
            }
          : {
              commits: commits.map((c) => ({
                sha: c.sha,
                at: c.at.toISOString(),
                subject: c.subject,
                paths: c.paths,
              })),
            };
      },
    ),
    tool(
      'past_suggestions',
      "This scope's past suggestion runs, newest first: when, what each put in its top and what it left out and why (a run still going or failed says so).",
      { limit: z.number().int().min(1).max(PAST_LIMIT_MAX).optional() },
      async (args) => {
        const limit = typeof args['limit'] === 'number' ? args['limit'] : 5;
        const runs = await reads.suggestions.recent(customerScopeOf(input.asker), limit + 1);
        const past = runs.filter((run) => run.analysisId !== input.analysisId).slice(0, limit);
        return {
          runs: await Promise.all(
            past.map(async (run) => {
              const analysis =
                run.analysisId === null ? null : await reads.answerOf(run.analysisId);
              return {
                id: run.id,
                at: run.createdAt.toISOString(),
                n: run.params.n,
                state: run.analysisId === null ? 'answered' : (analysis?.state ?? 'unknown'),
                top: analysis?.answer?.['top'] ?? [],
                excluded: analysis?.answer?.['excluded'] ?? [],
              };
            }),
          ),
        };
      },
    ),
  ];
}

// The set, for the kinds registry: its tools read the registered reads when a run builds them.
export function improvementContextTools(
  reads: () => ImprovementReads = getImprovementReads,
): ContextToolSet {
  return {
    tools: CONTEXT_TOOL_NAMES,
    build: (input) => buildTools(reads(), input),
  };
}
