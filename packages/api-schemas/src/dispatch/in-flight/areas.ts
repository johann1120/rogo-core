import { z } from 'zod';

import {
  workItemKindSchema,
  workItemStatusSchema,
} from '../../work-tracking/work-items/work-item.js';

import { inFlightStateSchema } from './state.js';
import { inFlightDoneSchema } from './view.js';

// What open work touches a functional area
// (_plans/initiatives-and-epics/detailed-design-stage3.md, chunk 5). Derived on
// read, not recorded: a work item's targets, a change request's declared areas,
// and the files its committed phases changed placed with today's code map.

// `designed`: its detailed design lands there, and it neither declared nor changed it
// (_plans/mvp-rework/10-cr-orchestration.md, "Designed areas").
export const touchHowSchema = z.enum(['targets', 'declared', 'designed', 'changed']);
export type TouchHow = z.infer<typeof touchHowSchema>;

// One piece of work touching one area. A change request that changed an area
// it also declared is one touch, `changed`.
export const areaTouchSchema = z.object({
  kind: z.enum(['work_item', 'change_request']),
  id: z.uuid(),
  how: touchHowSchema,
  // `changed`: its files in the area.
  files: z.number().int().positive().optional(),
  // `changed`: neither the area nor one above it was declared.
  undeclared: z.boolean().optional(),
});
export type AreaTouch = z.infer<typeof areaTouchSchema>;

export interface FunctionalAreaSources {
  readonly declared: readonly string[];
  readonly changed?: readonly { readonly areaId: string }[];
  readonly designed?: readonly string[] | undefined;
}

export function functionalAreasOf(areas: FunctionalAreaSources): string[] {
  const out = new Set<string>();
  for (const change of areas.changed ?? []) out.add(change.areaId);
  for (const id of areas.declared) out.add(id);
  for (const id of areas.designed ?? []) out.add(id);
  return [...out];
}

export function firstFunctionalArea(areas: FunctionalAreaSources): string | undefined {
  return areas.declared[0] ?? areas.designed?.[0];
}

// The work a touch names, drawn as a chip.
export const areaWorkItemRefSchema = z.object({
  id: z.uuid(),
  displayNumber: z.string(),
  kind: workItemKindSchema,
  title: z.string(),
  status: workItemStatusSchema,
});
export type AreaWorkItemRef = z.infer<typeof areaWorkItemRefSchema>;

export const areaChangeRequestRefSchema = z.object({
  id: z.uuid(),
  displayNumber: z.string(),
  repositoryId: z.uuid(),
  title: z.string(),
  state: inFlightStateSchema,
  workItemId: z.uuid().nullable(),
});
export type AreaChangeRequestRef = z.infer<typeof areaChangeRequestRefSchema>;

const refsSchema = {
  workItems: z.record(z.string(), areaWorkItemRefSchema),
  changeRequests: z.record(z.string(), areaChangeRequestRefSchema),
};

// ── `GET /api/in-flight/areas?customerId=&repositoryId=&done=` ─────────────

export const inFlightAreasQuerySchema = z.object({
  customerId: z.uuid(),
  // One of the customer's products: only its repositories' work
  // (_plans/customer-product-picker.md, Phase 5); left out, the whole customer's.
  productId: z.uuid().optional(),
  // Left out: the first of the customer's repositories with a code map.
  repositoryId: z.uuid().optional(),
  done: inFlightDoneSchema.optional(),
});
export type InFlightAreasQuery = z.infer<typeof inFlightAreasQuerySchema>;

export const inFlightAreaRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  parent: z.string().nullable(),
  depth: z.number().int().nonnegative(),
  crossCutting: z.boolean(),
  // Its own touches, not its children's.
  touches: z.array(areaTouchSchema),
  // Distinct work touching it or any area under it.
  count: z.number().int().nonnegative(),
});
export type InFlightAreaRow = z.infer<typeof inFlightAreaRowSchema>;

export const inFlightAreasSchema = z.object({
  // The customer's repositories, each with its count of distinct work.
  repositories: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      hasCodeMap: z.boolean(),
      count: z.number().int().nonnegative(),
    }),
  ),
  // The one shown; null when the customer has none.
  repositoryId: z.uuid().nullable(),
  hasCodeMap: z.boolean(),
  refreshedAt: z.string().nullable(),
  // Tree order: each area under its parent, cross-cutting ones last.
  areas: z.array(inFlightAreaRowSchema),
  // Change requests with changed files no area claims.
  unclaimed: z.array(areaTouchSchema),
  // Across repositories (stage 4, 10): the customer's capabilities, each with its members and
  // its count of distinct open work touching any member or anything under one.
  capabilities: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      members: z.array(z.object({ repositoryId: z.uuid(), functionalAreaId: z.string() })),
      count: z.number().int().nonnegative(),
      // Every touch of a member or of a functional area under one, with where it is: the row's
      // chips, which the page's filters narrow as they narrow a repository's tree.
      touches: z.array(
        areaTouchSchema.extend({ repositoryId: z.uuid(), functionalAreaId: z.string() }),
      ),
    }),
  ),
  ...refsSchema,
});
export type InFlightAreas = z.infer<typeof inFlightAreasSchema>;

// ── `GET /api/in-flight/areas/answer?customerId=&repositoryId=&areaId=&done=`

export const inFlightAreaAnswerQuerySchema = z.object({
  customerId: z.uuid(),
  // One of the customer's products: only its repositories' work
  // (_plans/customer-product-picker.md, Phase 5); left out, the whole customer's.
  productId: z.uuid().optional(),
  repositoryId: z.uuid(),
  // Left out: the whole repository, unclaimed changes included.
  areaId: z.string().min(1).max(200).optional(),
  done: inFlightDoneSchema.optional(),
});
export type InFlightAreaAnswerQuery = z.infer<typeof inFlightAreaAnswerQuerySchema>;

const namedAreaSchema = z.object({ id: z.string(), name: z.string() });

export const inFlightAreaAnswerSchema = z.object({
  repositoryId: z.uuid(),
  repositoryName: z.string(),
  // Null: the whole repository.
  area: namedAreaSchema.nullable(),
  // From the root down to the area, itself last.
  path: z.array(namedAreaSchema),
  // Every area under it, at any depth.
  under: z.array(namedAreaSchema),
  // The work items that target it or an area under it, and through which.
  targets: z.array(z.object({ id: z.uuid(), through: z.array(z.string()) })),
  // The change requests that changed it: files per area.
  changed: z.array(
    z.object({
      id: z.uuid(),
      files: z.array(
        z.object({
          areaId: z.string(),
          files: z.number().int().positive(),
          undeclared: z.boolean(),
        }),
      ),
    }),
  ),
  // Those that declared it and have not changed it yet.
  declared: z.array(z.object({ id: z.uuid(), through: z.array(z.string()) })),
  // Whole repository only: change requests with files no area claims.
  unclaimed: z.array(z.object({ id: z.uuid(), files: z.number().int().positive() })),
  ...refsSchema,
});
export type InFlightAreaAnswer = z.infer<typeof inFlightAreaAnswerSchema>;

// ── `GET /api/in-flight/areas/work-item/:id?customerId=` (5c, R26) ──────────

export const inFlightWorkItemAreasQuerySchema = z.object({ customerId: z.uuid() });

// What a work item's change requests changed, per area: an Initiative's is the
// union over its Epics.
export const inFlightWorkItemAreasSchema = z.object({
  workItemId: z.uuid(),
  changed: z.array(
    z.object({
      repositoryId: z.uuid(),
      areaId: z.string(),
      files: z.number().int().positive(),
      undeclared: z.boolean(),
    }),
  ),
});
export type InFlightWorkItemAreas = z.infer<typeof inFlightWorkItemAreasSchema>;

// ── `GET /api/in-flight/areas/capability?customerId=&capabilityId=&done=` ───
// The functional area question asked of a capability (stage 4, 10): what open work touches any
// of its members, or anything under one, in every repository.

export const inFlightCapabilityAnswerQuerySchema = z.object({
  customerId: z.uuid(),
  // One of the customer's products: only its repositories' work
  // (_plans/customer-product-picker.md, Phase 5); left out, the whole customer's.
  productId: z.uuid().optional(),
  capabilityId: z.uuid(),
  done: inFlightDoneSchema.optional(),
});
export type InFlightCapabilityAnswerQuery = z.infer<typeof inFlightCapabilityAnswerQuerySchema>;

export const inFlightCapabilityAnswerSchema = z.object({
  capability: z.object({ id: z.uuid(), name: z.string() }),
  // Each member's answer; `area` null: the member is no longer in its code map.
  members: z.array(
    inFlightAreaAnswerSchema
      .pick({
        repositoryId: true,
        repositoryName: true,
        area: true,
        under: true,
        targets: true,
        changed: true,
        declared: true,
      })
      .extend({ functionalAreaId: z.string() }),
  ),
  ...refsSchema,
});
export type InFlightCapabilityAnswer = z.infer<typeof inFlightCapabilityAnswerSchema>;
