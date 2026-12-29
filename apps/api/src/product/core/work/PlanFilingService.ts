// Native plan tools compose the context reader, pure grid/fit rules, retained checks and filer.
// A caller sends whole version-2 text, never a parsed grid. Structural rules run before the
// model; only checked answers are kept under the plan/context digest identity. Identical and
// concurrent checks reuse that result. PlanFiler owns recoverable area/work/dependency writes;
// ProductWorkService supplies the complete area set without starting intake. Legacy payloads
// remain version-tagged raw history and are never executed by this owner.

import type { PlanCheckResult, PlanContext, PlanProblem } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { WorkItemEdits } from '../../../work-tracking/core/ports/WorkItemEdits.port.js';
import type { WorkItemReader } from '../../../work-tracking/core/ports/WorkItemReader.port.js';
import type {
  CurrentPlanCheckRecord,
  IPlanCheckStore,
  PlanCheckKey,
} from '../ports/PlanCheckStore.port.js';
import type { IPlanFilingStore } from '../ports/PlanFilingStore.port.js';
import type { PlanFitJudge } from '../ports/PlanFitJudge.port.js';
import { ProductError } from '../subjects/errors.js';
import type { PlanContextReader } from './plan-context.js';
import type { PlanFileResult, PlanFiler } from './plan-file.js';
import type { PlanFiles } from './plan-files.js';
import { judgePlanFit, type PlanFitContext } from './plan-fit.js';
import { type ParsedPlan, parsePlanGrid } from './plan-grid.js';
import { checkPlanGrid, type ExistingWork, type PlanRulesContext } from './plan-grid-rules.js';
import { planDigest } from './plan-text.js';

export interface PlanCheckInput {
  readonly customerId: string;
  readonly repositoryId: string;
  readonly planPath: string;
  readonly planText: string;
}

export interface PlanFilingDeps {
  readonly context: PlanContextReader;
  readonly checks: IPlanCheckStore;
  readonly filings: IPlanFilingStore;
  readonly judge: () => PlanFitJudge;
  readonly workItems: WorkItemReader;
  readonly edits: () => WorkItemEdits;
  // The filing's owner (Phase 5).
  readonly filer: PlanFiler;
  readonly files: PlanFiles;
}

const OPEN = ['todo', 'in_progress'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RULES_FIRST = 'the rules found errors: the fit judge is asked once they pass';

const keyString = (key: PlanCheckKey): string =>
  JSON.stringify([key.customerId, key.repositoryId, key.planPath, key.digest, key.contextDigest]);

export function resultOf(record: CurrentPlanCheckRecord): PlanCheckResult {
  return {
    formatVersion: 2,
    checkId: record.id,
    digest: record.digest,
    contextDigest: record.contextDigest,
    errors: [...record.errors],
    warnings: [...record.warnings],
    fit: record.fit,
  };
}

// The plan's `Rogo:` line against where the check files it.
function headerProblems(parsed: ParsedPlan, context: PlanContext): PlanProblem[] {
  const header = parsed.grid.header;
  if (header === null) return [];
  const named: [string, string, string][] = [
    ['repository', header.repository, context.repository.name],
    ['product', header.product, context.product.name],
    ['project', header.project, context.project.name],
  ];
  return named
    .filter(([, said, is]) => said.trim().toLowerCase() !== is.trim().toLowerCase())
    .map(([what, said, is]) => ({
      code: 'no_header' as const,
      message: `The plan's \`Rogo:\` line names the ${what} "${said}"; this check is for ${what} "${is}".`,
    }));
}

export class PlanFilingService {
  private readonly inFlight = new Map<string, Promise<PlanCheckResult>>();

  constructor(private readonly deps: PlanFilingDeps) {}

  context(customerId: string, repositoryId: string, viewer: Viewer): Promise<PlanContext> {
    return this.deps.context.read(customerId, repositoryId, viewer);
  }

  // `plan_file`: the check's stored payload filed as the person `by` (Phase 5).
  file(customerId: string, checkId: string, by: string, viewer: Viewer): Promise<PlanFileResult> {
    return this.deps.filer.file(customerId, checkId, by, viewer);
  }

  async history(customerId: string, repositoryId: string, planPath: string) {
    const filings = await this.deps.filings.ofPlan(customerId, repositoryId, planPath);
    return {
      filings: await Promise.all(
        filings.map(async (filing) => ({
          filing,
          check: await this.deps.checks.get(customerId, filing.checkId),
        })),
      ),
    };
  }

  // What a filing would write, for its card: the check's counts and the context it was made on.
  async filingSummary(customerId: string, checkId: string, viewer: Viewer) {
    const check = await this.deps.checks.get(customerId, checkId);
    if (check === null) throw new ProductError('NOT_FOUND', 'Plan check not found');
    if (check.formatVersion !== 2)
      throw new ProductError(
        'PLAN_CHANGED',
        'This legacy check is readable through plan_history only',
      );
    const context = await this.deps.context.read(customerId, check.repositoryId, viewer);
    const updated = await Promise.all(
      check.grid.workItems.map(async ({ existing }) => {
        if (existing === null) return [];
        const item = await this.deps.workItems.get(customerId, existing, viewer);
        return [
          {
            id: existing,
            displayNumber: item?.displayNumber ?? existing,
            title: item?.title ?? '',
          },
        ];
      }),
    );
    return {
      checkId: check.id,
      title: check.grid.plan.title,
      projectId: context.project.id,
      workItems: check.grid.workItems.filter((item) => item.existing === null).length,
      updatedWorkItems: updated.flat(),
      newProductAreas: check.grid.areas.filter((area) => area.areaId === null).length,
      newFunctionalAreas: [
        ...new Set(check.grid.workItems.flatMap((item) => item.newFunctionalAreas)),
      ],
      dependencies: check.edges.length,
      contextDigest: context.digest,
    };
  }

  // The open work items of the customer a grid's dependencies name by number or id.
  private dependencyTargets(customerId: string, parsed: ParsedPlan, viewer: Viewer) {
    return this.openWorkNamed(
      customerId,
      parsed.grid.workItems.flatMap((item) =>
        item.dependsOn.flatMap((dep) => ('workItem' in dep.on ? [dep.on.workItem] : [])),
      ),
      viewer,
    );
  }

  private async existingWork(
    customerId: string,
    parsed: ParsedPlan,
    viewer: Viewer,
  ): Promise<ExistingWork[]> {
    const rows = await this.openWorkNamed(
      customerId,
      parsed.grid.workItems.flatMap((item) => (item.existing === null ? [] : [item.existing])),
      viewer,
    );
    const work = await Promise.all(
      rows.map(async ({ id }) => {
        const item = await this.deps.workItems.detail(customerId, id, viewer);
        if (item === null) return [];
        const { displayNumber, title, kind, projectIds } = item;
        const underDelivery = await this.deps.edits().underDelivery(customerId, id, viewer);
        return [{ id, displayNumber, title, kind, projectIds, underDelivery }];
      }),
    );
    return work.flat();
  }

  private async openWorkNamed(customerId: string, words: readonly string[], viewer: Viewer) {
    const named = new Set(words);
    const found = new Map<string, { id: string; displayNumber: string }>();
    for (const target of named) {
      const rows = await this.deps.workItems.list(
        customerId,
        {
          q: target,
          statuses: OPEN,
          limit: 10,
        },
        viewer,
      );
      for (const row of rows) found.set(row.id, { id: row.id, displayNumber: row.displayNumber });
      const byId = UUID.test(target)
        ? await this.deps.workItems.get(customerId, target, viewer)
        : null;
      if (byId !== null && (OPEN as readonly string[]).includes(byId.status)) {
        found.set(byId.id, { id: byId.id, displayNumber: byId.displayNumber });
      }
    }
    return [...found.values()];
  }

  async check(
    input: PlanCheckInput,
    viewer: Viewer,
    signal?: AbortSignal,
  ): Promise<PlanCheckResult> {
    const context = await this.context(input.customerId, input.repositoryId, viewer);
    const parsed = parsePlanGrid(input.planText);
    const key: PlanCheckKey = {
      customerId: input.customerId,
      repositoryId: input.repositoryId,
      planPath: input.planPath.trim(),
      digest: planDigest(input.planText),
      contextDigest: context.digest,
    };
    const rulesContext: PlanRulesContext = {
      customerId: context.customerId,
      clientId: context.clientId,
      projectId: context.project.id,
      repositoryId: context.repository.id,
      productAreas: context.productAreas,
      synchronization: context.synchronization,
      functionalAreaIds: context.functionalAreas.map((a) => a.id),
      openWorkItems: await this.dependencyTargets(input.customerId, parsed, viewer),
      existingWork: await this.existingWork(input.customerId, parsed, viewer),
    };
    const rules = checkPlanGrid(parsed, rulesContext);
    const errors = [
      ...headerProblems(parsed, context),
      ...rules.errors,
      ...(await this.deps.files.problems(input.customerId, parsed.grid, viewer)),
    ];
    if (errors.length > 0) {
      return {
        formatVersion: 2,
        checkId: null,
        digest: key.digest,
        contextDigest: key.contextDigest,
        errors,
        warnings: rules.warnings,
        fit: { status: 'not_checked', cause: RULES_FIRST },
      };
    }
    const kept = await this.deps.checks.find(key);
    if (kept !== null) {
      if (kept.formatVersion !== 2)
        throw new ProductError(
          'PLAN_CHANGED',
          'A legacy check cannot be interpreted under v2 semantics',
        );
      await this.deps.files.hold(input.customerId, kept.id, kept.grid);
      return resultOf(kept);
    }
    const id = keyString(key);
    const running = this.inFlight.get(id);
    if (running !== undefined) return running;
    const attempt = this.judged(key, parsed, context, rules, signal).finally(() => {
      this.inFlight.delete(id);
    });
    this.inFlight.set(id, attempt);
    return attempt;
  }

  private async judged(
    key: PlanCheckKey,
    parsed: ParsedPlan,
    context: PlanContext,
    rules: ReturnType<typeof checkPlanGrid>,
    signal?: AbortSignal,
  ): Promise<PlanCheckResult> {
    const fitContext: PlanFitContext = {
      scope: {
        clientId: context.clientId,
        customerId: context.customerId,
        repositoryId: context.repository.id,
      },
      existing: context.productAreas.map((f) => ({
        id: f.id,
        title: f.title,
        parentId: f.parentId,
        path: f.path,
        description: f.description,
        openWorkItems: f.openWorkItems.map((w) => ({
          displayNumber: w.displayNumber,
          title: w.title,
        })),
      })),
    };
    const outcome = await judgePlanFit(parsed.grid, fitContext, this.deps.judge(), signal);
    const warnings = [...rules.warnings, ...outcome.warnings];
    if (outcome.fit.status !== 'checked') {
      return {
        formatVersion: 2,
        checkId: null,
        digest: key.digest,
        contextDigest: key.contextDigest,
        errors: outcome.errors,
        warnings,
        fit: outcome.fit,
      };
    }
    const record = await this.deps.checks.keep({
      ...key,
      scope: {
        clientId: context.clientId,
        productId: context.product.id,
        projectId: context.project.id,
      },
      grid: {
        ...parsed.grid,
        workItems: parsed.grid.workItems.map((item) => ({
          ...item,
          existing: rules.updates.get(item.ref) ?? null,
        })),
      },
      edges: rules.edges,
      errors: outcome.errors,
      warnings,
      fit: outcome.fit,
    });
    await this.deps.files.hold(key.customerId, record.id, record.grid);
    return resultOf(record);
  }
}

let implementation: PlanFilingService | undefined;
export function registerPlanFilingService(service: PlanFilingService): void {
  implementation = service;
}
export function getPlanFilingService(): PlanFilingService {
  if (!implementation) throw new Error('PlanFilingService not wired');
  return implementation;
}
export function resetPlanFilingService(): void {
  implementation = undefined;
}
