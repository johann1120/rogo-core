import type { PlanArea, PlanContext, PlanGrid, PlanProblem } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';

import { mappedAreaForAlignment, resolveAreaAlignment } from '../areas/area-alignment.js';
import { areaDepth } from '../areas/mapping-rules.js';

export interface PlanAreaRulesContext {
  readonly productAreas: readonly {
    readonly id: string;
    readonly title: string;
    readonly parentId: string | null;
  }[];
  readonly synchronization: PlanContext['synchronization'];
}

// Local projection of captured facts, never mutations of the context or live stores. New
// definitions are checked in parent order with the same resolver as live area commands.
class AreaRules {
  readonly problems: PlanProblem[] = [];
  private readonly definitions;
  private readonly known;
  private readonly identities;
  private readonly maps;
  private readonly mappings;
  constructor(
    private readonly grid: PlanGrid,
    private readonly context: PlanAreaRulesContext,
  ) {
    this.definitions = new Map(grid.areas.map((area) => [area.ref, area]));
    this.known = new Map(context.productAreas.map((area) => [area.id, area]));
    this.identities = new Map(grid.areas.map((area) => [area.ref, area.areaId ?? area.ref]));
    this.maps = structuredClone(context.synchronization.repositoryMaps);
    this.mappings = context.synchronization.mappings.map(
      ({ areaId, repositoryId, functionalAreaId }) => ({ areaId, repositoryId, functionalAreaId }),
    );
  }
  private fail(code: PlanProblem['code'], message: string, at: string): void {
    this.problems.push({ code, message, at });
  }
  private identity(ref: string | null): string | null {
    return ref === null ? null : (this.identities.get(ref) ?? ref);
  }
  private definition(area: PlanArea): void {
    if (area.areaId !== null && !this.known.has(area.areaId))
      this.fail(
        'unknown_product_area',
        `${area.ref} names an area outside this product.`,
        area.ref,
      );
    if (
      area.parentRef !== null &&
      !this.definitions.has(area.parentRef) &&
      !this.known.has(area.parentRef)
    )
      this.fail(
        'invalid_area_parent',
        `${area.ref} names unknown parent ${area.parentRef}.`,
        area.ref,
      );
    const existing = this.known.get(area.areaId ?? '');
    if (existing !== undefined && existing.parentId !== this.identity(area.parentRef))
      this.fail(
        'invalid_area_parent',
        `${area.ref} has a different parent in the product; plan filing does not reparent existing areas.`,
        area.ref,
      );
    if (
      area.areaId !== null &&
      (area.mapping !== undefined || area.newFunctionalArea !== undefined)
    )
      this.fail(
        'area_alignment',
        `${area.ref} is existing; align it through the area lifecycle before checking this plan.`,
        area.ref,
      );
  }
  private ordered(): PlanArea[] {
    const order: PlanArea[] = [];
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (area: PlanArea): void => {
      if (visited.has(area.ref)) return;
      if (visiting.has(area.ref)) {
        this.fail('area_parent_cycle', `${area.ref} has a cyclic product-area parent.`, area.ref);
        return;
      }
      visiting.add(area.ref);
      const parent = this.definitions.get(area.parentRef ?? '');
      if (parent !== undefined) visit(parent);
      visiting.delete(area.ref);
      visited.add(area.ref);
      order.push(area);
    };
    for (const area of this.grid.areas) visit(area);
    return order;
  }
  private alignment(area: PlanArea): void {
    const nodes = [
      ...this.context.productAreas,
      ...this.grid.areas
        .filter((row) => row.areaId === null)
        .map((row) => ({
          id: this.identity(row.ref) ?? row.ref,
          parentId: this.identity(row.parentRef),
        })),
    ];
    const node = {
      id: this.identity(area.ref) ?? area.ref,
      parentId: this.identity(area.parentRef),
    };
    const depth = areaDepth(new Map(nodes.map((row) => [row.id, row])), node);
    if (depth.invalid !== null) {
      this.fail(
        'invalid_area_parent',
        `${area.ref} has invalid hierarchy: ${depth.invalid}.`,
        area.ref,
      );
      return;
    }
    const choice = area.mapping ?? area.newFunctionalArea;
    const map = this.maps.find((row) => row.repositoryId === choice?.repositoryId)?.map ?? null;
    try {
      const alignment = resolveAreaAlignment(
        {
          title: area.title,
          parentId: node.parentId,
          ...(area.mapping === undefined ? {} : { mapping: area.mapping }),
          ...(area.newFunctionalArea === undefined
            ? {}
            : { newFunctionalArea: area.newFunctionalArea }),
        },
        {
          areas: nodes,
          mappings: this.mappings,
          repositoryIds: this.context.synchronization.repositoryIds,
          map,
          enforced: depth.level <= this.context.synchronization.enforcedDepth,
        },
      );
      if (alignment === null) return;
      const reused = mappedAreaForAlignment(alignment, node.parentId, {
        areas: nodes,
        mappings: this.mappings,
      });
      if (reused === null)
        this.mappings.push({
          areaId: node.id,
          repositoryId: alignment.repositoryId,
          functionalAreaId: alignment.definition.id,
        });
      else this.identities.set(area.ref, reused);
      if (alignment.create && map !== null) map.areas.push(alignment.definition);
    } catch (error_) {
      this.fail('area_alignment', `${area.ref}: ${errorMessage(error_)}`, area.ref);
    }
  }
  check(): PlanProblem[] {
    const ordered = this.ordered();
    for (const area of this.grid.areas) this.definition(area);
    for (const item of this.grid.workItems)
      for (const ref of new Set(item.productAreaRefs)) {
        if (!this.definitions.has(ref) && !this.known.has(ref))
          this.fail(
            'unknown_product_area',
            `${item.ref} names product area ${ref}, outside this product and the plan's definitions.`,
            item.ref,
          );
      }
    if (this.problems.length > 0) return this.problems;
    for (const area of ordered.filter((row) => row.areaId === null)) this.alignment(area);
    return this.problems;
  }
}
export function productAreaProblems(grid: PlanGrid, context: PlanAreaRulesContext): PlanProblem[] {
  return new AreaRules(grid, context).check();
}
