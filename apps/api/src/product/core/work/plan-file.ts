// Filing consumes only a kept v2 check. Its product areas are resolved in parent order through
// the synchronization owner, then each item is created once with its complete direct-area set.
import type { PlanGrid, PlanOverride, PlanWorkItem } from '@rogo/api-schemas';
import type { AuditEventInput } from '@rogo/audit-events';
import { z } from 'zod';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import { filesNamedBy } from '../../../work-tracking/core/ports/Attachments.port.js';
import type { WorkItemOrders } from '../../../work-tracking/core/ports/WorkItemOrders.port.js';
import type { WorkItemReader } from '../../../work-tracking/core/ports/WorkItemReader.port.js';
import type { AreaService } from '../areas/AreaService.js';
import { functionalAreaId } from '../areas/area-alignment.js';
import type { DescriptionService } from '../descriptions/DescriptionService.js';
import type { CurrentPlanCheckRecord, IPlanCheckStore } from '../ports/PlanCheckStore.port.js';
import type {
  CurrentPlanFilingRecord,
  IPlanFilingStore,
  PlanFiled,
  PlanFilingRecord,
} from '../ports/PlanFilingStore.port.js';
import { ProductError } from '../subjects/errors.js';
import type { ProductWorkService } from './ProductWorkService.js';
import type { PlanContextReader } from './plan-context.js';
import type { PlanFiles } from './plan-files.js';
import { planItemChanges, planItemInput } from './plan-work-item.js';

const OPEN: ReadonlySet<string> = new Set(['todo', 'in_progress']);
const historicWorkSchema = z.object({ workItems: z.array(z.object({ workItemId: z.string() })) });
export interface PlanFileDeps {
  readonly context: PlanContextReader;
  readonly checks: IPlanCheckStore;
  readonly filings: IPlanFilingStore;
  readonly areas: () => AreaService;
  readonly descriptions: () => DescriptionService;
  readonly work: () => ProductWorkService;
  readonly orders: () => WorkItemOrders;
  readonly workItems: WorkItemReader;
  readonly files: PlanFiles;
  readonly audit: (event: AuditEventInput) => void;
}
export interface PlanFileResult {
  readonly formatVersion: 2;
  readonly filingId: string;
  readonly checkId: string;
  readonly digest: string;
  readonly again: boolean;
  readonly areas: readonly { ref: string; areaId: string; created: boolean }[];
  readonly workItems: readonly {
    ref: string;
    workItemId: string;
    created: boolean;
    displayNumber: string | null;
  }[];
  readonly dependencies: readonly { later: string; earlier: string; note: string | null }[];
  readonly next: string;
}
const NEXT =
  'No intake was started: start each work item’s intake when you are ready (its next action on the work item page).';
const opOf = (check: CurrentPlanCheckRecord, ...parts: string[]): string =>
  `plan-v2:${sha256(canonicalJson({ repositoryId: check.repositoryId, planPath: check.planPath, digest: check.digest }))}:${parts.join(':')}`;
function overrideLine(override: PlanOverride): string {
  return `Filed over the fit judge: ${override.finding} on ${override.on.ref} — ${override.reason}`;
}
function overridesOfItem(grid: PlanGrid, item: PlanWorkItem): PlanOverride[] {
  return grid.overrides.filter(
    (o) =>
      (o.on.kind === 'work_item' && o.on.ref === item.ref) ||
      (o.on.kind === 'phase' && item.phaseIds.includes(o.on.ref)),
  );
}
function filedDescription(check: CurrentPlanCheckRecord, item: PlanWorkItem): string {
  const source = `Filed from the plan \`${check.planPath}\` (phases ${item.phaseIds.join(', ')}), digest \`${check.digest}\`, check ${check.id}.`;
  return [
    item.description.trimEnd(),
    '---',
    source,
    ...overridesOfItem(check.grid, item).map((o) => `- ${overrideLine(o)}`),
  ].join('\n\n');
}
function earlierWork(filing: PlanFilingRecord): string[] {
  if (filing.filed === null) return [];
  // This is a receipt/history read only. It never rebuilds a v1 command or treats features as areas.
  if (filing.formatVersion === 1)
    return historicWorkSchema.parse(filing.filed).workItems.map((row) => row.workItemId);
  return filing.filed.workItems.map((row) => row.workItemId);
}
export class PlanFiler {
  constructor(private readonly deps: PlanFileDeps) {}
  private async checkOf(customerId: string, checkId: string): Promise<CurrentPlanCheckRecord> {
    const check = await this.deps.checks.get(customerId, checkId);
    if (check === null) throw new ProductError('NOT_FOUND', 'Plan check not found');
    if (check.formatVersion !== 2)
      throw new ProductError(
        'PLAN_CHANGED',
        'This legacy check is history only. Finish legacy reservations with the retained pre-cutover build, then check a v2 plan.',
      );
    return check;
  }
  private async admit(
    check: CurrentPlanCheckRecord,
    earlier: readonly PlanFilingRecord[],
    viewer: Viewer,
  ): Promise<void> {
    if (check.errors.length > 0)
      throw new ProductError(
        'PLAN_NOT_CLEAN',
        `The check has ${String(check.errors.length)} error(s): fix the plan and check it again before filing.`,
        { errors: check.errors },
      );
    const context = await this.deps.context.read(check.customerId, check.repositoryId, viewer);
    if (context.digest !== check.contextDigest)
      throw new ProductError(
        'STALE',
        'The product or the code map changed since this check: run plan_grid_check again and file its new check.',
      );
    const unfinished = earlier.filter((row) => row.status === 'filing');
    if (unfinished.length > 0)
      throw new ProductError(
        'PLAN_CHANGED',
        'An earlier version of this plan is still being filed: finish its original check first.',
        { checkIds: unfinished.map((row) => row.checkId) },
      );
    const open: string[] = [];
    const updated = new Set(check.grid.workItems.map((item) => item.existing));
    for (const id of new Set(earlier.flatMap((row) => earlierWork(row)))) {
      if (updated.has(id)) continue;
      const item = await this.deps.workItems.get(check.customerId, id, viewer);
      if (item !== null && OPEN.has(item.status)) open.push(item.displayNumber);
    }
    if (open.length > 0)
      throw new ProductError(
        'PLAN_CHANGED',
        `This plan file was filed before, and its work items ${open.join(', ')} are still open: finish or cancel them first, or name each one it replaces on an \`Existing:\` line.`,
        { open },
      );
  }
  async file(
    customerId: string,
    checkId: string,
    by: string,
    viewer: Viewer,
  ): Promise<PlanFileResult> {
    let check = await this.checkOf(customerId, checkId);
    await this.deps.context.requireScope(customerId, check.repositoryId, viewer);
    const unfinished = await this.deps.filings.unfinished(customerId);
    const legacy = unfinished.filter((row) => row.formatVersion === 1);
    if (legacy.length > 0)
      throw new ProductError(
        'PLAN_CHANGED',
        'Finish legacy filing reservations with the retained pre-cutover build before filing new plans',
        { filings: legacy.map((row) => row.id) },
      );
    const all = await this.deps.filings.ofPlan(customerId, check.repositoryId, check.planPath);
    const mine = all.find((row) => row.digest === check.digest);
    if (mine?.formatVersion === 2 && mine.status === 'filed' && mine.filed !== null)
      return this.resultOf(mine, mine.filed, true, viewer);
    if (mine === undefined)
      await this.admit(
        check,
        all.filter((row) => row.digest !== check.digest),
        viewer,
      );
    const { filing } = await this.deps.filings.reserve({
      customerId,
      repositoryId: check.repositoryId,
      planPath: check.planPath,
      digest: check.digest,
      checkId: check.id,
      by,
    });
    if (filing.status === 'filed' && filing.filed !== null)
      return this.resultOf(filing, filing.filed, true, viewer);
    if (filing.checkId !== check.id) check = await this.checkOf(customerId, filing.checkId);
    const filed = await this.write(check, filing.by, viewer);
    const { filing: done, completed } = await this.deps.filings.complete(
      customerId,
      filing.id,
      filed,
    );
    await this.deps.files.release(check.id);
    if (!completed && done.filed !== null) return this.resultOf(done, done.filed, true, viewer);
    this.deps.audit({
      type: 'plan.filed',
      subject: {},
      payload: {
        formatVersion: 2,
        repositoryId: check.repositoryId,
        planPath: check.planPath,
        digest: check.digest,
        checkId: check.id,
        filingId: done.id,
        areas: [...filed.areas],
        workItems: [...filed.workItems],
        dependencies: [...filed.dependencies],
        overrides: check.grid.overrides.map((o) => ({ ...o, on: { ...o.on } })),
        by: filing.by,
      },
    });
    return this.resultOf(done, filed, false, viewer);
  }
  private async resultOf(
    filing: CurrentPlanFilingRecord,
    filed: PlanFiled,
    again: boolean,
    viewer: Viewer,
  ): Promise<PlanFileResult> {
    const workItems = await Promise.all(
      filed.workItems.map(async (row) => {
        const item = await this.deps.workItems.get(filing.customerId, row.workItemId, viewer);
        return { ...row, displayNumber: item?.displayNumber ?? null };
      }),
    );
    return {
      formatVersion: 2,
      filingId: filing.id,
      checkId: filing.checkId,
      digest: filing.digest,
      again,
      areas: filed.areas,
      workItems,
      dependencies: filed.dependencies,
      next: NEXT,
    };
  }
  private async write(
    check: CurrentPlanCheckRecord,
    by: string,
    viewer: Viewer,
  ): Promise<PlanFiled> {
    const context = await this.deps.context.read(check.customerId, check.repositoryId, viewer);
    if (
      context.clientId !== check.scope.clientId ||
      context.product.id !== check.scope.productId ||
      context.project.id !== check.scope.projectId
    )
      throw new ProductError(
        'PLAN_CHANGED',
        'The execution scope moved after this check. Reconcile the original filing before continuing.',
      );
    const areas = await this.writeAreas(check, check.scope.productId, by, viewer);
    const areaOf = new Map(areas.map((row) => [row.ref, row.areaId]));
    const scope = {
      customerId: check.customerId,
      clientId: context.clientId,
      projectId: context.project.id,
      repositoryId: check.repositoryId,
    };
    // Only this filing's successful paired publications affect the frozen item command. An
    // unrelated later map refresh must never change a retry's creator receipt payload.
    const published = new Set(
      check.grid.areas.flatMap((area) =>
        area.areaId === null && area.newFunctionalArea?.repositoryId === check.repositoryId
          ? [area.newFunctionalArea.functionalAreaId ?? functionalAreaId(area.title)]
          : [],
      ),
    );
    const workItems: { ref: string; workItemId: string; created: boolean }[] = [];
    for (const item of check.grid.workItems) {
      const knownItem = {
        ...item,
        newFunctionalAreas: item.newFunctionalAreas.filter((id) => !published.has(id)),
      };
      const built = planItemInput(knownItem, scope, filedDescription(check, item));
      if (!built.ok)
        throw new ProductError('PLAN_NOT_CLEAN', `${item.ref} can no longer be filed as checked.`, {
          errors: built.problems,
        });
      const areaIds = item.productAreaRefs.map((ref) => areaOf.get(ref) ?? ref);
      const command = {
        customerId: check.customerId,
        productId: context.product.id,
        projectId: context.project.id,
        areaIds,
        opId: opOf(check, item.ref),
        by: { kind: 'person' as const, sub: by },
      };
      const written =
        item.existing === null
          ? await this.deps.work().createAndLink(
              {
                ...command,
                draft: built.input,
                keepAttachmentIds: filesNamedBy(built.input),
              },
              viewer,
            )
          : await this.deps.work().updateAndLink(
              {
                ...command,
                workItemId: item.existing,
                changes: planItemChanges(knownItem, scope, filedDescription(check, item)),
                fileIds: item.attachmentIds,
                request: { title: item.title, text: item.description },
              },
              viewer,
            );
      workItems.push({
        ref: item.ref,
        workItemId: written.id,
        created: item.existing === null,
      });
    }
    const itemOf = new Map(workItems.map((row) => [row.ref, row.workItemId]));
    const dependencies: { later: string; earlier: string; note: string | null }[] = [];
    for (const edge of check.edges) {
      const later = itemOf.get(edge.later),
        earlier = 'ref' in edge.earlier ? itemOf.get(edge.earlier.ref) : edge.earlier.workItemId;
      if (later === undefined || earlier === undefined)
        throw new ProductError('PLAN_NOT_CLEAN', 'A checked dependency no longer resolves');
      const note = edge.why === '' ? null : edge.why;
      await this.deps
        .orders()
        .put(check.customerId, later, earlier, note, { kind: 'person', sub: by }, viewer);
      dependencies.push({ later, earlier, note });
    }
    return { formatVersion: 2, areas, workItems, dependencies };
  }
  private async writeAreas(
    check: CurrentPlanCheckRecord,
    productId: string,
    by: string,
    viewer: Viewer,
  ): Promise<PlanFiled['areas']> {
    const existing = check.grid.areas.flatMap((area) =>
      area.areaId === null ? [] : [{ ref: area.ref, areaId: area.areaId, created: false }],
    );
    const resolved = new Map(existing.map((area) => [area.ref, area.areaId]));
    const results = new Map<string, PlanFiled['areas'][number]>(
      existing.map((area) => [area.ref, area]),
    );
    const pending = check.grid.areas.filter((area) => area.areaId === null);
    while (pending.length > 0) {
      const next = pending.findIndex(
        (area) =>
          area.parentRef === null ||
          resolved.has(area.parentRef) ||
          !check.grid.areas.some((candidate) => candidate.ref === area.parentRef),
      );
      if (next === -1)
        throw new ProductError('PLAN_NOT_CLEAN', 'Product area parents contain a dependency cycle');
      const [area] = pending.splice(next, 1);
      if (area === undefined)
        throw new ProductError('PLAN_NOT_CLEAN', 'A product area definition is missing');
      const parentId =
        area.parentRef === null ? null : (resolved.get(area.parentRef) ?? area.parentRef);
      const created = await this.deps.areas().create({
        customerId: check.customerId,
        productId,
        opId: opOf(check, area.ref),
        by,
        title: area.title,
        parentId,
        ...(area.mapping === undefined ? {} : { mapping: area.mapping }),
        ...(area.newFunctionalArea === undefined
          ? {}
          : { newFunctionalArea: area.newFunctionalArea }),
      });
      resolved.set(area.ref, created.id);
      results.set(area.ref, { ref: area.ref, areaId: created.id, created: true });
      const overrides = check.grid.overrides
        .filter((o) => o.on.kind === 'area' && o.on.ref === area.ref)
        .map((o) => `- ${overrideLine(o)}`);
      const body = [area.description ?? '', ...overrides]
        .filter((text) => text !== '')
        .join('\n\n');
      if (body !== '')
        await this.deps.descriptions().write(
          {
            customerId: check.customerId,
            opId: opOf(check, area.ref, 'description'),
            by,
            subject: { kind: 'area', id: created.id },
            body,
            baseRevision: 0,
            source: 'person',
            sourceNoteIds: [],
          },
          viewer,
        );
    }
    return check.grid.areas.map((area) => {
      const result = results.get(area.ref);
      if (result === undefined)
        throw new ProductError('PLAN_NOT_CLEAN', 'An area reference did not resolve');
      return result;
    });
  }
}
