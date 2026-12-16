// Code map: a target repository describes itself in `_rogo/policy.yaml`
// files — one per folder that has something to say — and, in the current
// format, in ONE central list of its functional areas,
// `_rogo/functional-area-list.yaml` at the repository root
// (_plans/functional-areas/functional-area-hierarchy.md, Phase 2).
//
// The central list DEFINES the functional areas: id, name, purpose, parent.
// A folder's policy only POINTS at ids (`functionalAreas: [ids]`) and sets
// the rules for touching its code. With no central list, the old format
// still compiles: the shallowest folder naming an id defines it.
//
// A policy file governs THE FOLDER IT SITS IN AND EVERYTHING UNDER IT. Its
// location is its scope, so there are no path patterns to write and none to
// get wrong. Put one at the repo root for the defaults, and one in any folder
// that differs.
//
// Rogo compiles them into ONE flat index (scattered authoring, compiled
// central consumption — the DIR_METADATA pattern) that the request-intake
// analyst receives up front and classifies against.

import { z } from 'zod';

import { normalizeRepoPath } from '../primitives/paths.js';

// Loop-based kebab-case check (a-z0-9 runs joined by single dashes) — no
// regex, keeps the ReDoS linter quiet on untrusted repo content. Exported:
// the document catalog validates ids and vocabulary tokens with the same
// check (doc-catalog Phase 1).
export function isKebabCase(value: string): boolean {
  if (value.length === 0) return true; // min-length handles empties
  let prevDash = true; // leading dash forbidden
  for (const ch of value) {
    if (ch === '-') {
      if (prevDash) return false;
      prevDash = true;
    } else if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')) {
      prevDash = false;
    } else {
      return false;
    }
  }
  return !prevDash; // trailing dash forbidden
}

export const SENSITIVITY_ORDER = ['normal', 'human-required', 'critical'] as const;
export type Sensitivity = (typeof SENSITIVITY_ORDER)[number];

export const MATURITY_VALUES = ['greenfield', 'mature', 'legacy', 'deprecated'] as const;
export type Maturity = (typeof MATURITY_VALUES)[number];

// There is no `rigor: none`: declaring no floor IS no floor, and a value
// meaning "skip harder" would be a footgun.
export const RIGOR_ORDER = ['minimal', 'full'] as const;
export type Rigor = (typeof RIGOR_ORDER)[number];

export const RISK_VALUES = ['low', 'medium', 'high'] as const;
export type Risk = (typeof RISK_VALUES)[number];

// A functional area id: kebab-case, at most 64 characters. The central list's
// ids, parents and former ids, and a folder's `functionalAreas`, are all one.
const functionalAreaIdSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(isKebabCase, 'a functional area id must be kebab-case');

// A `files:` key in a folder policy: a path RELATIVE to the policy's folder —
// a direct child or a deeper path, a file or a subfolder — never a pattern,
// never absolute, never climbing out (`..`), never the folder itself. It is
// written as a repo path already (`normalizeRepoPath` gives it back): no `./`,
// no `\`, no empty or `.` segment, no surrounding whitespace. One trailing `/`
// is allowed and means nothing (existence tells a folder from a file).
export function isPolicyFileKey(value: string): boolean {
  if (['*', '?', '[', '{'].some((ch) => value.includes(ch))) return false;
  const key = normalizeRepoPath(value);
  return key !== null && key !== '' && (value === key || value === `${key}/`);
}

// One `files:` entry: the functional areas of that file, or of everything
// under that subfolder. Only the areas differ from the folder — every label
// (sensitivity, rigor, maturity, contract surface, risk) is the folder's.
// Strict: a label here would be silently ignored, so it is refused.
export const policyFileEntrySchema = z.strictObject({
  functionalAreas: z.array(functionalAreaIdSchema).min(1),
});
export type PolicyFileEntry = z.infer<typeof policyFileEntrySchema>;

// The keys that DEFINE a functional area. In the old format a folder's policy
// carries them; once a central list exists they belong there alone, and a
// folder policy carrying one is an error. The policy schema is not strict and
// `features`/`crossCutting` have defaults, so the compiler looks for these on
// the raw parsed file, before the schema has filled or stripped anything.
export const POLICY_DEFINITION_KEYS = [
  'name',
  'purpose',
  'features',
  'parent',
  'crossCutting',
] as const;

// The shape of one `_rogo/policy.yaml`.
//
// Every field is optional. A folder may say only "this is the Login area", or
// only "changes here need a human", or both. What it does not say, it
// inherits from the nearest ancestor folder that does.
export const policyFileSchema = z.object({
  // FUNCTIONAL, not structural: something the system DOES for someone
  // ("Login", "Invoicing"), which is what a requester can pick from. Nobody
  // files a request about "the API layer".
  //
  // Old format: the SHALLOWEST folder naming an id defines that area; deeper
  // folders inherit it, or name their own to carve out a sub-area. With a
  // central list it only points at an id the list defines.
  functionalArea: z
    .string()
    .min(1)
    .max(64)
    .refine(isKebabCase, 'functionalArea must be kebab-case')
    .optional(),
  // The functional areas this folder belongs to, each at any level of the
  // central list's hierarchy. Read only when a central list exists (a single
  // `functionalArea` is still accepted there, and both together are joined);
  // a folder naming neither inherits what its nearest policy ancestor passes
  // down.
  functionalAreas: z.array(functionalAreaIdSchema).optional(),
  // Per-file functional areas (central list only). The folder's own
  // `functionalAreas` stay the default; a key here — a path relative to this
  // folder, a file or a subfolder at any depth — gives that file, or every
  // file under that subfolder, its own functional areas instead. The most
  // specific key wins; a deeper policy file wins over any key here. Labels
  // are never set per file: they are the folder's.
  //
  //   functionalAreas: [work-tracking]
  //   files:
  //     order.ts: { functionalAreas: [work-orders] }
  //     list/: { functionalAreas: [work-items] }
  files: z
    .record(
      z.string().min(1).max(500).refine(isPolicyFileKey, {
        message:
          'a files: key is a path relative to the policy folder — no leading "/", no "..", no pattern',
      }),
      policyFileEntrySchema,
    )
    .optional(),
  // Whether this folder's functional areas reach its subfolders (default
  // true). False gives them to the files directly in this folder only and
  // passes NO functional area down: a subfolder that names none of its own
  // then has none — unclaimed — while its labels still inherit as ever. For a
  // folder of loose shared files (wiring, env, boot) whose new subfolders
  // must be mapped on purpose rather than silently inherit `shared`.
  coversSubfolders: z.boolean().optional(),
  // The area's definition, on the folder that DEFINES the area (old format
  // only — with a central list these keys belong in the list).
  name: z.string().min(1).max(120).optional(),
  purpose: z.string().min(1).max(500).optional(),
  // User-facing language — what a requester would call this functionality.
  features: z.array(z.string().max(200)).default([]),
  // Functional parent, by area id. Areas form a declared TREE of capabilities
  // that need not mirror the directory layout, because "Invoicing" may span
  // server and web.
  parent: z.string().min(1).max(64).optional(),
  // A cross-cutting concern (styling, accessibility, performance, security)
  // rather than a slice of functionality. These legitimately apply alongside
  // a functional area, so a request may name one of each.
  crossCutting: z.boolean().default(false),

  // ── the rules for touching this code ──────────────────────────────────
  // Whether a change here may be merged by an agent alone. A FLOOR.
  sensitivity: z.enum(SENSITIVITY_ORDER).optional(),
  // The declared PROCESS FLOOR on design depth for anything touching this
  // folder. Deliberately not the same thing as `risk` — risk describes the
  // code, rigor binds the process. A FLOOR.
  rigor: z.enum(RIGOR_ORDER).optional(),
  // Which rules apply and how hard. Overridable.
  maturity: z.enum(MATURITY_VALUES).optional(),
  // Code whose change breaks consumers outside its area. Overridable.
  contractSurface: z.boolean().optional(),
  // How much damage a mistake here does. Overridable.
  risk: z.enum(RISK_VALUES).optional(),
});
export type PolicyFile = z.infer<typeof policyFileSchema>;

// One entry of the central list `_rogo/functional-area-list.yaml`. Strict:
// an unknown key is a finding, never silently dropped.
export const functionalAreaListEntrySchema = z.strictObject({
  id: functionalAreaIdSchema,
  name: z.string().min(1).max(120),
  purpose: z.string().min(1).max(500),
  // Functional parent, by id. The tree need not mirror the directory layout.
  parent: functionalAreaIdSchema.optional(),
  // A concern that applies alongside a functional area (styling, security,
  // the shared kernel) rather than a slice of functionality.
  crossCutting: z.boolean().default(false),
  // Ids this functional area was known by. An old id still resolves: to
  // every entry listing it, so a split resolves to all of its parts.
  formerly: z.array(functionalAreaIdSchema).default([]),
});
export type FunctionalAreaListEntry = z.infer<typeof functionalAreaListEntrySchema>;

// A hub path: one exact repository file, never a pattern.
const hubPathSchema = z
  .string()
  .min(1)
  .max(500)
  .refine(
    (value) => !value.startsWith('/') && !['*', '?', '[', '{'].some((ch) => value.includes(ch)),
    'a hub is an exact repository-relative file path, not a pattern',
  );

// The whole central list. Strict, like its entries.
export const functionalAreaListSchema = z.strictObject({
  functionalAreas: z.array(functionalAreaListEntrySchema),
  // Registry and hub files many functional areas edit (wiring, env, the
  // schema index): exact paths. A change reaching a functional area only
  // through these is reported, never held (plan decision 1.9).
  hubs: z.array(hubPathSchema).default([]),
});
export type FunctionalAreaList = z.infer<typeof functionalAreaListSchema>;

// Which shape of map a repository commits — the one question every "is there
// a map at all?" reader asks.
//   none        no central list and no policy folder: the only permissive,
//               no-map state (gates skip their functional-area checks).
//   folders     the old format: definitions spread over folder policies.
//   central     `_rogo/functional-area-list.yaml` exists — even when it does
//               not parse (it then has errors and no definitions).
//   unreadable  the branch could not be read: nothing is known, nothing is
//               permitted.
export const CODE_MAP_FORMATS = ['none', 'folders', 'central', 'unreadable'] as const;
export type CodeMapFormat = (typeof CODE_MAP_FORMATS)[number];

// One functional area, as defined: from the central list, or (old format)
// derived from the folder that defines it.
export const areaDefinitionSchema = z.object({
  id: z.string(),
  name: z.string(),
  purpose: z.string(),
  // Old format only; always empty in the central list (level-3 functional
  // areas replace features, plan decision 1.12).
  features: z.array(z.string()),
  // null for a top-level functional area, and for one whose parent is
  // unknown or in a cycle (demoted for display; the index has an error).
  parent: z.string().nullable(),
  depth: z.number().int().nonnegative(),
  crossCutting: z.boolean(),
  // Every folder whose OWN policy names this id, shallowest first. Empty for
  // a folderless functional area (a grouping node, or a leaf with no folder
  // yet).
  dirs: z.array(z.string()),
  // Ids it was known by; always empty in the old format.
  formerly: z.array(z.string()),
  // Every path a folder policy's `files:` entry gives this id, repo-root-
  // relative, in policy order (a file, or a subfolder covering what is under
  // it). Absent on an index compiled before per-file areas existed.
  files: z.array(z.string()).optional(),
  // Repo-root-relative path of the file that defines it.
  sourceFile: z.string(),
});
export type AreaDefinition = z.infer<typeof areaDefinitionSchema>;

// One compiled folder: every value resolved, inherited from the nearest
// ancestor folder that declared it.
export const compiledAreaSchema = z.object({
  // Repo-root-relative directory this entry governs. '' is the repo root.
  dir: z.string(),
  // The functional areas this folder belongs to, after inheritance: its own
  // (`functionalAreas`, or `functionalArea`), else what its nearest policy
  // ancestor passes down. Empty = no functional area claims its files.
  areas: z.array(z.string()).default([]),
  // The first of `areas`, or null. Kept for every reader that reads one id.
  area: z.string().nullable(),
  // The policy's `files:` entries, resolved: each a repo-root-relative path
  // (a file, or a subfolder covering what is under it) and the functional
  // areas it names, most specific (longest path) first. A file matching one
  // takes its areas instead of `areas`; the labels stay this entry's. Absent
  // = none (and on an index compiled before they existed).
  fileEntries: z.array(z.object({ path: z.string(), areas: z.array(z.string()) })).optional(),
  // Whether `areas` reach the subfolders with no policy of their own, and
  // pass down to the ones that name nothing (`policyFileSchema`).
  coversSubfolders: z.boolean().default(true),
  // The definition of `area` (central format: from the list; old format: as
  // compiled from the folders).
  name: z.string(),
  purpose: z.string(),
  features: z.array(z.string()),

  // Floors — a nested folder may only make these stricter.
  sensitivity: z.enum(SENSITIVITY_ORDER),
  // null = no floor declared anywhere up the tree.
  rigor: z.enum(RIGOR_ORDER).nullable(),

  // Overridable — a nested folder may set any value.
  maturity: z.enum(MATURITY_VALUES).nullable(),
  contractSurface: z.boolean(),
  risk: z.enum(RISK_VALUES).nullable(),

  parent: z.string().nullable(),
  crossCutting: z.boolean(),
  // Depth in the declared AREA tree — 0 for a top-level area. Lets a picker
  // render the hierarchy without recomputing it.
  depth: z.number().int().nonnegative(),
  // Repo-root-relative path of the declaring `_rogo/policy.yaml`.
  sourceFile: z.string(),
});
export type CompiledArea = z.infer<typeof compiledAreaSchema>;

export const compiledAreaIndexSchema = z.object({
  // Which shape of map this is. Defaults to the old format so an index
  // serialized before the field existed parses as what it was.
  format: z.enum(CODE_MAP_FORMATS).default('folders'),
  // One entry per folder that declared a policy file, shallowest first.
  areas: z.array(compiledAreaSchema),
  // One entry per functional area: the central list's, in its order; in the
  // old format derived from the defining folders, shallowest first.
  // Folderless functional areas are here and nowhere in `areas`.
  definitions: z.array(areaDefinitionSchema).default([]),
  // The central list's hub files, as written (existence is the lint's).
  hubs: z.array(z.string()).default([]),
  // Human-readable lint findings (parse errors, duplicate ids, unknown
  // parents). Non-fatal — a broken file is skipped and reported, never thrown.
  warnings: z.array(z.string()),
  // Findings that are NOT survivable as authored: a folder loosening an
  // inherited floor, and every hierarchy error below. The compile still does
  // not throw — the offending field is skipped — but the lint exits non-zero
  // on these, so CI refuses them.
  errors: z.array(z.string()).default([]),
  // The subset of `errors` that leaves the central hierarchy untrustworthy:
  // the list unreadable or invalid, a duplicate id, an unknown parent, a
  // parent cycle, a folder naming an id the list does not define (or a
  // former id), a folder policy carrying a definition. Central format only.
  // A loosened floor is not here: the compile already kept the stricter
  // floor, so the map it produced is still the one authored in intent.
  // Non-empty = the map is INVALID (`isInvalid` in code-map labels).
  hierarchyErrors: z.array(z.string()).default([]),
});
export type CompiledAreaIndex = z.infer<typeof compiledAreaIndexSchema>;

// The compiler's per-path answer, and the ONLY shape a consumer reads. Every
// consumer — read scope, the scope verdict, the review evidence — asks the
// same question ("what is true of this file?") and must get the same answer.
export interface ResolvedLabels {
  // Every functional area this file belongs to; empty when it has none.
  areas: string[];
  // The first of `areas`, or null.
  area: string | null;
  // Never null: absent everywhere means `normal`, the floor's own bottom.
  sensitivity: Sensitivity;
  // null = no floor declared anywhere up the tree.
  rigor: Rigor | null;
  maturity: Maturity | null;
  contractSurface: boolean;
  risk: Risk | null;
  // No functional area claims this file. A finding in its own right, never
  // "it belongs to the parent". Old format: no folder at or above it names
  // one. Central format: also when the policy governing it is the root's own.
  unclaimed: boolean;
}
