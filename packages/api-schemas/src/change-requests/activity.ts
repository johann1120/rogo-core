import { z } from 'zod';

// Where this activity sits in the pipeline (admin-ui-execution-and-defaults
// Phase 0) — drives the Execution spine's stage bands. Code-derived (from
// `activityTypeDefinition().stage`), not a DB column.
export const activityStageSchema = z.enum([
  'intake',
  'design',
  'planning',
  'implementation',
  'close',
]);
export type ActivityStage = z.infer<typeof activityStageSchema>;

// The activities whose records sit outside runs and rounds — the one list both the api's placement
// (`place-record.ts`) and the page's run tree (`runTree.ts`) read: the intake, which every run
// reads, and the base run (_plans/early-lint-and-lint-limits.md 4.2), which runs beside the design
// steps in no step's round. A record of any other type with no round is a gap the run tree cannot
// answer for.
export const OUTSIDE_RUN_ACTIVITY_TYPES: readonly string[] = [
  'request_intake',
  'base_verification',
];

export function isOutsideRunActivity(activityType: string): boolean {
  return OUTSIDE_RUN_ACTIVITY_TYPES.includes(activityType);
}

export const activitySchema = z.object({
  activityType: z.string(),
  displayName: z.string(),
  description: z.string().nullable(),
  mode: z.string(),
  role: z.string(),
  outputShape: z.string(),
  // Null when the row's activityType isn't in the current code registry (a
  // stale seed, or a renamed/removed type) — every LIVE registry type always
  // has one, enforced by `activity-types.spec.ts`, not by this wire shape.
  stage: activityStageSchema.nullable(),
  // Whether the activity can run as a panel — several agents doing the step,
  // one consolidator merging their outputs (_plans/review-panels.md). Code-
  // derived like `stage` (from `isPanelCapable()`, the types whose structured
  // contract declares a consolidate mode), not a DB column: the web reads it
  // here because it cannot import the contracts.
  panelCapable: z.boolean(),
  // Either a record (legacy seed shape) or an array of directives (Phase 4+).
  // The activity executor validates the array form against a stricter zod
  // schema at read time; this wire schema stays permissive.
  contextRequirements: z.union([z.record(z.string(), z.unknown()), z.array(z.unknown())]),
  promptTemplatePath: z.string().nullable(),
  sortOrder: z.number().int(),
  isActive: z.boolean(),
  createdAt: z.string(),
});
export type Activity = z.infer<typeof activitySchema>;
