// `code.requirement-specs` — every requirement's named spec is in the work and is run
// (design-levels-adoption 7.2, principle 7: what must hold is a requirement — an R-id, or a D-id the
// design derives — with a spec that runs). ONE check, run ONCE: the developer's gate runs it on the
// tree it delivers and the delivery's record keeps the full result (`recorded-checks.ts`); its code
// review is shown that result and reads it — never runs it again — and its own gate refuses an
// approval on the saved findings (C11, `code-review/gate.ts`).
//
// Its source is told, never sniffed: the requirement → spec links of the nearest ancestor level that
// declares a verification source and ran (plan-review-on-the-shared-doer-reviewer-base 5.1, the doer
// ability `verificationOf`, `review-protocol/adapter.ts`) — the detailed design's `verification` —
// else the fallback one, the plan steps' `verifies` beside their specs
// (`requirement-specs-facts.ts`, `requirement-spec-links.ts`). The delivery names its source by that
// level's id. The check knows neither shape.
//
// Specs land phase by phase, so only the plan's LAST phase is held to them; at an earlier phase, or
// where the phase's position cannot be told, the check says nothing. At the last phase, per
// requirement:
//
//   flagged       a spec it names is not in the work (`requirement_spec_missing`) — the work would
//                 ship a requirement nothing proves. Always right when it fires: the spec is named
//                 and the tree does not have it.
//   not_checked   every spec it names is there, but one is on no verification manifest
//                 (`not_on_a_manifest`): the required verification script runs, and the runner proves
//                 it ran, only what a plan step's `verifiedBy.specs` or a delivery's `deferredSpecs`
//                 lists (`domain/spec-manifest.ts`). Such a spec runs only if the repository's own
//                 test command picks it up, which no check can tell — the reviewer confirms it in the
//                 verification report. `manifest_unread`: what the manifests carry could not be read.
//   clear         every spec it names is there and on a manifest.
//
// What it could not read is recorded, never left out (plan-review-on-the-shared-doer-reviewer-base
// 4.1, 4.2) — a result with nothing in it reads as clear: an upstream the facts could not read
// (`unread`: the detailed design, the planner's record, the plan file) is a `not_checked` item of its
// own (`upstream_unread`), wherever the phase is not known to be an earlier one; at the last phase,
// a tree that could not be read leaves each requirement's specs `not_checked` (`tree_unread`).
//
// Where the source is a fallback one (`flagsUnnamed`: the plan, no detailed design having run, 9.3),
// a requirement it satisfies with no spec named for it is flagged too (`requirement_spec_unnamed`):
// it is then the only requirement → spec link, and a requirement it links to nothing is one nothing
// will show. That item
// is the reviewer's to weigh; it is no finding, so C11 does not refuse on it. A detailed design's
// requirement without specs is shown by analysis or inspection (its `method`), not this check's.
//
// ADVISORY (principle 9): the check never refuses a doer's submit — its findings are recorded for
// the reviewer. What it re-homes keeps its effect (the exception principle 9 names): the code
// review's existence check (verified-review-cycle 11.3, design-levels-adoption 6.2), whose approval
// refusal at the last phase is C11, reading this check's findings.
//
// Pure: no I/O, no clock.

import { z } from 'zod';

import type { Check, CheckItem, CheckResult } from '../../doer-reviewer/check.js';

/** One requirement and the spec files its source says will show it. */
export interface RequirementSpecLink {
  readonly requirementId: string;
  // Repository-relative, normalised; [] when the source names none (an `analysis` or an
  // `inspection` method — not this check's to refuse).
  readonly specs: readonly string[];
}

export interface RequirementSpecsDelivery {
  // Where the links come from, by the id of the level whose delivery names them (5.1): the
  // detailed design's `verification` (`detailed_design`), or the plan steps' `verifies` when no
  // detailed design ran (`planner`). A finding saved before 5.1 may read `plan` for the latter
  // (`requirement-specs-facts.ts`, `verificationSourceLevelOf`).
  readonly source: string;
  // Whether the source is the only requirement → spec link (a fallback source,
  // `verificationFallback`), so a requirement it links to no spec is flagged. Absent: it is not.
  readonly flagsUnnamed?: boolean;
  readonly links: readonly RequirementSpecLink[];
}

export interface RequirementSpecsContext {
  // Whether this is the plan's last phase; null when it cannot be told (no plan, a phase the plan
  // does not have, a change-request-level run) — nothing is checked.
  readonly lastPhase: boolean | null;
  // Whether a path is in the work as delivered; null when the tree could not be read — nothing is
  // checked.
  readonly pathExists: ((relPath: string) => boolean) | null;
  // The spec files some verification manifest carries — every phase's plan steps'
  // `verifiedBy.specs` and every delivery's accepted `deferredSpecs`, normalised — when the
  // repository requires a verification script (none: nothing runs a manifest, so the set is empty).
  // null when it could not be read.
  readonly manifest: ReadonlySet<string> | null;
  // The upstream reads the facts could not make, each by what it is (an activity type, the plan
  // file): each recorded `not_checked` (`upstream_unread`). Absent or empty: every read was made.
  readonly unread?: readonly string[];
}

/** One named spec the work does not have, and the requirement it was to show. */
export interface MissingRequirementSpec {
  readonly requirementId: string;
  readonly path: string;
}

export interface RequirementSpecsFinding {
  readonly rule: 'requirement_spec_missing';
  readonly source: RequirementSpecsDelivery['source'];
  readonly missing: readonly MissingRequirementSpec[];
}

/** A finding as a delivery's record saved it — what its code review reads it back with. */
export const requirementSpecsFindingSchema: z.ZodType<RequirementSpecsFinding> = z.object({
  rule: z.literal('requirement_spec_missing'),
  source: z.string().min(1),
  missing: z.array(z.object({ requirementId: z.string(), path: z.string() })),
});

export const REQUIREMENT_SPECS_CHECK_ID = 'code.requirement-specs';

export const requirementSpecsCheck: Check<
  // null: no source names a link — nothing holds the work to a spec; only what could not be read is
  // recorded.
  RequirementSpecsDelivery | null,
  RequirementSpecsContext,
  RequirementSpecsFinding
> = {
  id: REQUIREMENT_SPECS_CHECK_ID,
  describe:
    "at the plan's last phase every spec a requirement names is in the work, and on a verification manifest the required script runs and proves",
  mode: 'advisory',
  completion: { adapter: 'requirement_proof', source: 'requirement', proof: 'inspection' },
  run: (delivery, ctx) => ({
    ...requirementSpecsResultOf(delivery, ctx),
    applicability: requirementApplicability(delivery, ctx),
  }),
};

/** Applicability is a source fact, kept distinct from missing or unknown execution proof. */
function requirementApplicability(
  delivery: RequirementSpecsDelivery | null,
  ctx: RequirementSpecsContext,
): NonNullable<CheckResult<unknown>['applicability']> {
  if (ctx.lastPhase === false) return 'not_yet_required';
  if (ctx.lastPhase === null || (ctx.unread?.length ?? 0) > 0) return 'unavailable';
  return delivery === null ||
    delivery.links.every((link) => link.specs.length === 0 && delivery.flagsUnnamed !== true)
    ? 'not_applicable'
    : 'applicable';
}

function requirementSpecsResultOf(
  delivery: RequirementSpecsDelivery | null,
  ctx: RequirementSpecsContext,
): CheckResult<RequirementSpecsFinding> {
  const pathExists = ctx.pathExists;
  const unnamedFlagged = delivery?.flagsUnnamed === true;
  const links = (delivery?.links ?? []).filter((link) => link.specs.length > 0 || unnamedFlagged);
  const unread: CheckItem[] =
    ctx.lastPhase === false
      ? []
      : (ctx.unread ?? []).map((id) => ({
          kind: 'part',
          id,
          outcome: 'not_checked',
          codes: ['upstream_unread'],
        }));
  if (ctx.lastPhase !== true || delivery === null || links.length === 0) {
    return { checkId: REQUIREMENT_SPECS_CHECK_ID, findings: [], items: unread };
  }
  if (pathExists === null) {
    return {
      checkId: REQUIREMENT_SPECS_CHECK_ID,
      findings: [],
      items: [...unread, ...links.map((link) => treeUnreadItem(link))],
    };
  }
  const missing: MissingRequirementSpec[] = [];
  const items: CheckItem[] = links.map((link) => {
    if (link.specs.length === 0) {
      return {
        kind: 'part',
        id: link.requirementId,
        outcome: 'flagged',
        codes: ['requirement_spec_unnamed'],
      };
    }
    const absent = link.specs.filter((path) => !pathExists(path));
    missing.push(...absent.map((path) => ({ requirementId: link.requirementId, path })));
    if (absent.length > 0) {
      return {
        kind: 'part',
        id: link.requirementId,
        outcome: 'flagged',
        codes: ['requirement_spec_missing'],
      };
    }
    if (ctx.manifest === null) {
      return {
        kind: 'part',
        id: link.requirementId,
        outcome: 'not_checked',
        codes: ['manifest_unread'],
      };
    }
    const manifest = ctx.manifest;
    return link.specs.every((path) => manifest.has(path))
      ? { kind: 'part', id: link.requirementId, outcome: 'clear' }
      : {
          kind: 'part',
          id: link.requirementId,
          outcome: 'not_checked',
          codes: ['not_on_a_manifest'],
        };
  });
  return {
    checkId: REQUIREMENT_SPECS_CHECK_ID,
    findings:
      missing.length === 0
        ? []
        : [{ rule: 'requirement_spec_missing', source: delivery.source, missing }],
    items: [...unread, ...items],
  };
}

// A requirement's item where the tree could not be read: flagged when it names no spec (that needs
// no tree), else not checked.
function treeUnreadItem(link: RequirementSpecLink): CheckItem {
  return link.specs.length === 0
    ? {
        kind: 'part',
        id: link.requirementId,
        outcome: 'flagged',
        codes: ['requirement_spec_unnamed'],
      }
    : { kind: 'part', id: link.requirementId, outcome: 'not_checked', codes: ['tree_unread'] };
}

/** The requirements whose named specs are missing, each with its paths, in first-seen order. */
export function missingByRequirement(
  missing: readonly MissingRequirementSpec[],
): { requirementId: string; paths: string[] }[] {
  const byId = new Map<string, string[]>();
  for (const spec of missing) {
    byId.set(spec.requirementId, [...(byId.get(spec.requirementId) ?? []), spec.path]);
  }
  return [...byId].map(([requirementId, paths]) => ({ requirementId, paths }));
}
