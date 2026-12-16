// The change request's functional area list (_plans/mvp-rework/15-functional-domain-gates.md):
// every functional area a change request involves — existing, new and amended, new ones marked —
// in one list that intake creates, solution design and detailed design refine, the coder grows
// with a touched entry, and a person may edit. Every revision is kept
// (`change_requests.functional_area_list_revisions`); `metadata.areas` on the CR row is the
// current revision's projection.
//
// Named `crFunctionalArea…` because `functionalAreaListSchema` is already the code map's own
// central list (`governance/area-map.ts`, the file `_rogo/functional-area-list.yaml`) — a
// different thing: the map defines every functional area of the repository, this list names the
// ones one change request involves.
//
// The list replaces the high-level design's `mapProposal`: a `new` entry carries what an `add`
// carried, an `amend` entry what an `amend` carried. `toMapProposal` (apps/api, core domain
// `functional-area-list.ts`) is the one conversion, so the map writer (`promote-map.ts`) stays
// the one place the map is written.

import { z } from 'zod';
import { isKebabCase, policyFileSchema } from '../governance/area-map.js';

const POLICY = policyFileSchema.shape;

// The id nothing in a map declares: "this lands somewhere nobody has mapped" (`UNMAPPED_AREA` in
// `solution-design.ts`, spelled here so this module needs no value from it).
const UNMAPPED = 'unmapped';

export const FUNCTIONAL_AREA_STATUSES = ['existing', 'new', 'amend'] as const;
export type FunctionalAreaStatus = (typeof FUNCTIONAL_AREA_STATUSES)[number];

export const FUNCTIONAL_AREA_REVISED_BY = [
  'cr_intake',
  'solution_architect',
  'detailed_design',
  'developer',
  'person',
] as const;
export const functionalAreaRevisedBySchema = z.enum(FUNCTIONAL_AREA_REVISED_BY);
export type FunctionalAreaRevisedBy = z.infer<typeof functionalAreaRevisedBySchema>;

const roleSchema = z
  .enum(['primary', 'touched'])
  .describe(
    'primary: a functional area this change is ABOUT (at least one). touched: the change ' +
      'reaches into it — a caller, a shared type, a test — but it is not what the change is about.',
  );

// What every entry carries.
const commonShape = {
  role: roleSchema,
  // 600, the intake's cap (`assessmentAreaSchema.reason`).
  reason: z.string().min(1).max(600),
  // Padding's escape: an entry no changed file lands in directly is refused unless it says why.
  unusedReason: z
    .string()
    .min(1)
    .max(300)
    .optional()
    .describe(
      'Only when no file this change touches lands directly in this functional area: why it is ' +
        'on the list anyway. Left out, an unused entry is refused.',
    ),
};

const kebabIdSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(isKebabCase, 'a new functional area id must be kebab-case');

// Repo-root-relative folder, `.` for the root (`mapDirSchema` in `solution-design.ts`).
const dirSchema = z.string().min(1).max(300);

const existingEntrySchema = z
  .object({
    status: z.literal('existing'),
    functionalAreaId: z
      .string()
      .min(1)
      .max(64)
      .describe(
        "An id the repository's code map declares, at any depth, or 'unmapped' when no " +
          'functional area fits.',
      ),
    ...commonShape,
  })
  .meta({ type: 'object' });

const newEntrySchema = z
  .object({
    status: z.literal('new'),
    functionalAreaId: kebabIdSchema.describe(
      'The new functional area id: kebab-case, declared nowhere in the map yet.',
    ),
    ...commonShape,
    // The definition (the central list's half; `features` is the older format's alone).
    name: POLICY.name.unwrap(),
    purpose: POLICY.purpose.unwrap(),
    parent: POLICY.parent.describe(
      'The functional parent, by id — a declared one or another new entry. Left out: top-level.',
    ),
    crossCutting: POLICY.crossCutting,
    // The folder and the rules for touching it (a folder policy's half). The high-level design
    // may leave `dir` out; the detailed design places it.
    dir: dirSchema
      .optional()
      .describe(
        'The folder that is its code, repo-root-relative; its `_rogo/policy.yaml` goes there.',
      ),
    coversSubfolders: POLICY.coversSubfolders,
    sensitivity: POLICY.sensitivity,
    rigor: POLICY.rigor,
    maturity: POLICY.maturity,
    contractSurface: POLICY.contractSurface,
    risk: POLICY.risk,
    // Set by intake: a proposal the high-level design keeps (completing it) or drops.
    proposed: z.literal(true).optional(),
    // Detailed design fills these: where its policy goes, and the files that land in it.
    folders: z.array(dirSchema).max(16).optional(),
    files: z.array(z.string().min(1).max(500)).max(200).optional(),
  })
  .meta({ type: 'object' });

const amendEntrySchema = z
  .object({
    status: z.literal('amend'),
    functionalAreaId: z.string().min(1).max(64).describe('The declared functional area amended.'),
    ...commonShape,
    dir: dirSchema
      .optional()
      .describe(
        'The folder the folder fields are set on, which also comes to point at it. Left out: its one folder.',
      ),
    changes: z
      .object({
        name: POLICY.name,
        purpose: POLICY.purpose,
        parent: POLICY.parent,
        crossCutting: z.boolean().optional(),
        coversSubfolders: POLICY.coversSubfolders,
        sensitivity: POLICY.sensitivity,
        rigor: POLICY.rigor,
        maturity: POLICY.maturity,
        contractSurface: POLICY.contractSurface,
        risk: POLICY.risk,
      })
      .default({}),
  })
  .refine(
    (entry) =>
      entry.dir !== undefined || Object.values(entry.changes).some((value) => value !== undefined),
    {
      message:
        'an amend entry must change at least one field, or name a folder (dir) to point at the functional area',
    },
  )
  .meta({ type: 'object' });

export const crFunctionalAreaEntrySchema = z.discriminatedUnion('status', [
  existingEntrySchema,
  newEntrySchema,
  amendEntrySchema,
]);
export type CrFunctionalAreaEntry = z.infer<typeof crFunctionalAreaEntrySchema>;
export type CrFunctionalAreaNew = Extract<CrFunctionalAreaEntry, { status: 'new' }>;
export type CrFunctionalAreaAmend = Extract<CrFunctionalAreaEntry, { status: 'amend' }>;

// The whole list: ids unique, at least one primary (the intake gate's `area_primary`, so the
// PATCH and every stage agree), `unmapped` only as an `existing` entry.
export const crFunctionalAreaListSchema = z
  .array(crFunctionalAreaEntrySchema)
  .min(1)
  .max(64)
  .superRefine((entries, ctx) => {
    const seen = new Set<string>();
    for (const entry of entries) {
      if (seen.has(entry.functionalAreaId)) {
        ctx.addIssue({
          code: 'custom',
          message: `functional area "${entry.functionalAreaId}" is listed more than once`,
        });
      }
      seen.add(entry.functionalAreaId);
      if (entry.status !== 'existing' && entry.functionalAreaId === UNMAPPED) {
        ctx.addIssue({
          code: 'custom',
          message: `'${UNMAPPED}' is not a functional area to create or amend — list it as existing`,
        });
      }
    }
    if (!entries.some((entry) => entry.role === 'primary')) {
      ctx.addIssue({ code: 'custom', message: 'at least one functional area must be primary' });
    }
  });
export type CrFunctionalAreaList = z.infer<typeof crFunctionalAreaListSchema>;

export const droppedFunctionalAreaSchema = z.object({
  functionalAreaId: z.string().min(1).max(64),
  reason: z.string().min(1).max(600),
});
export type DroppedFunctionalArea = z.infer<typeof droppedFunctionalAreaSchema>;

// What changed against the previous revision, computed by the store.
export const functionalAreaListChangesSchema = z.object({
  added: z.array(z.string()),
  dropped: z.array(z.string()),
  changed: z.array(z.string()),
});
export type FunctionalAreaListChanges = z.infer<typeof functionalAreaListChangesSchema>;

// One stored revision, as the run record, the web and the store's `history` read it.
export const functionalAreaListRevisionSchema = z.object({
  revision: z.number().int().min(1),
  revisedBy: functionalAreaRevisedBySchema,
  actor: z.string().nullable(),
  activityRecordId: z.string().nullable(),
  entries: z.array(crFunctionalAreaEntrySchema),
  dropped: z.array(droppedFunctionalAreaSchema),
  changes: functionalAreaListChangesSchema,
  createdAt: z.string(),
});
export type FunctionalAreaListRevision = z.infer<typeof functionalAreaListRevisionSchema>;

// The projection `metadata.areas` holds: one row per entry, the shape the CR row's readers have
// always read (`area`, `role`, `reason`), plus `status` and — on a new entry — its `parent`.
export interface FunctionalAreaProjection {
  area: string;
  role: 'primary' | 'touched';
  reason: string;
  status: FunctionalAreaStatus;
  parent?: string;
}

export function projectFunctionalAreas(
  entries: readonly CrFunctionalAreaEntry[],
): FunctionalAreaProjection[] {
  return entries.map((entry) => ({
    area: entry.functionalAreaId,
    role: entry.role,
    reason: entry.reason,
    status: entry.status,
    ...(entry.status === 'new' && entry.parent !== undefined && { parent: entry.parent }),
  }));
}
