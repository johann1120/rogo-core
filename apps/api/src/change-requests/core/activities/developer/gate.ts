// The developer gate — the beyond-zod rules on a change report.
//
// The schema already forces a non-empty list and a per-file reason. What it
// cannot see is the worktree the claim is about: whether the file it names is
// a path this repository can even hold, and whether the file it says it
// CHANGED was there to be changed.
//
// One thing is deliberately NOT a rule, and the reason is mechanical rather
// than a judgment call. `listing` is the worktree as it stood BEFORE the
// run: the engine assembles every gate context up front, once, so the gate
// itself can stay pure and synchronous (`StructuredContract.buildGateContext`
// — "All gate I/O happens ONCE, here, before the run"). A file the developer
// CREATES during the run is, correctly, absent from that snapshot. Holding a
// `create` to it would deny every real creation and loop the step to its turn
// cap, so `create` is checked only for the things a pre-run snapshot can
// honestly answer — its shape — and its existence is established downstream
// from git, where the commit's own diff is the evidence
// (`code-map-driven-governance/containment.ts`, the phase committer's scope verdict).
//
// `modify` and `delete` are the other way round: both assert the file was
// already there, which is exactly what the snapshot knows.

import type {
  CompiledAreaIndex,
  CompletionAssessment,
  CrFunctionalAreaEntry,
  PlanFileStep,
  SubmitFileChangesInput,
} from '@rogo/api-schemas';
import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import {
  listedUnusedIds,
  offListPaths,
} from '../../../../governance/core/code-map-driven-governance/functional-area-check.js';
import { definitionsOf } from '../../../../governance/core/code-map-driven-governance/hierarchy.js';
import { declaredAreas } from '../../../../governance/core/code-map-driven-governance/labels.js';

import type { DocumentConformanceGateContext } from '../../../../governance/core/obligation-ledger/conformance-rule.js';
import type { SubmittedBy } from '../../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import type { Listing } from '../../../../shared/core/domain/citation/index.js';
import { lookup, structuredLocator } from '../../../../shared/core/domain/citation/index.js';
import {
  SPEC_PATH_CHARACTERS,
  type SpecPathProblem,
  specPathProblem,
} from '../../../../shared/core/domain/spec-path.js';
import { DEFAULT_SPEC_PATTERNS } from '../../../../shared/core/domain/spec-patterns.js';
import {
  checkResultsOf,
  checkStep,
  type GateStep,
  gateCheckIds,
  levelGateSteps,
  ruleStep,
  stepFindings,
} from '../../doer-reviewer/gate-steps.js';
import { type RecordedCheck, recordedChecksOf } from '../../doer-reviewer/recorded-checks.js';
import { listMapFiles } from '../../domain/functional-area-list.js';
import { CHECKS_THE_ENGINE_RUNS, checkOf } from '../../levels/checks.js';
import { LEVEL_REGISTRY } from '../../levels/registry.js';
import type { ReviewProtocolGateContext } from '../../review-protocol/adapter.js';
import type { ReviseBase } from '../../review-protocol/revise-base.js';
import type { PhaseWork } from '../../scope/phase-work.js';
import type { ScopePreparationInput } from '../../scope/prepare-scope.js';
import type {
  RequirementSpecsContext,
  RequirementSpecsFinding,
} from '../../structured-contract/checks/requirement-specs.js';
import type { TraceFinding, TraceReference } from '../../structured-contract/checks/trace.js';
import type { DraftStateView } from '../../structured-contract/contract.js';
import {
  type GateFinding,
  gateFindingsOf,
  gateReasonOf,
} from '../../structured-contract/gate-findings.js';
import type { RequirementSpecFacts } from '../requirement-specs-facts.js';
import type { CrAreaFacts } from './cr-area-facts.js';
import { developerLevel } from './level.js';

export interface DeveloperGateContext {
  scopeInput?: ScopePreparationInput;
  scopeCompletion?: CompletionAssessment;
  // The worktree's typed listing (`snapshotWorktree`), taken before the run:
  // `null` = it could not be taken, so nothing is called invented. "We failed
  // to look" is not evidence a path is wrong, and denying on it would turn a
  // filesystem hiccup into a correction the model cannot satisfy. The rules
  // look paths up in it through the citation reader (`lookup`).
  listing: Listing | null;
  // The same snapshot as a TRI-STATE predicate (null when it could not be
  // taken), for what is not a rule: the canned report and the canned revise
  // choosing `modify` or `create`.
  pathExists: ((relPath: string) => boolean) | null;
  // The repo's compiled area map, so `toOutput` can hoist `touchedAreas` and
  // the level the touched code demands. Compiled here because `buildGateContext`
  // is where this contract is allowed to do I/O; the hoist itself stays pure.
  // No gate rule reads it — the code map describes where a change LANDED, it
  // does not judge whether the change was allowed.
  areaIndex: CompiledAreaIndex;
  // The step ids this phase's `plan.yaml` declares, in the file's own order.
  // Read once, before the run, like every other gate fact. Empty when the CR
  // has no plan file, no plan phase for this run, or the phase declares no
  // steps — in which case the step rule has nothing to hold anyone to and
  // skips, the same "we failed to look is not evidence" posture `pathExists`
  // takes above.
  plannedStepIds: string[];
  // The phase's steps as the source read them (the accepted plan, or the plan file) and its plan
  // phase, so `prepareGate` asks the owner of the steps a phase owes again (`owedSteps`): a step
  // skipped during the run is not owed at the submit. Absent: no plan phase (a final fix).
  phaseSteps?: readonly PlanFileStep[];
  planPhaseId?: string | null;
  // THIS RUN's draft, bound by `bindDraft` after the tools are built. The
  // file says which steps exist; report_step in the draft is live progress
  // only. The final submission must independently list every planned step.
  draft: DraftStateView<SubmitFileChangesInput> | null;
  // The delivered `_rogo` documents and what the developer's answers to its obligation list are
  // checked with (design-review-convergence 7.3). Judged by the obligation ledger's rule, which
  // the submit gate appends by the contract's `answersObligations` — no rule below reads it.
  // Absent: the run was delivered no documents.
  documents?: DocumentConformanceGateContext;
  // Who is submitting (`GateContextInput.submittedBy`); read by the ledger rule only.
  submittedBy?: SubmittedBy;
  // The review protocol's view of this run (design-review-convergence 8.3): the gate's threads
  // before it, built by the engine; read by the protocol rule only.
  reviewProtocol?: ReviewProtocolGateContext;
  // A revise's base and failed list (obligation-list-review-and-scoped-revision 3.2), copied from
  // `GateContextInput.revise` — read by the merge and the scope rule (`revise-base.ts`).
  revise?: ReviseBase;
  // The change request, for `prepareGate`'s fresh read of its list.
  changeRequestId?: string;
  // The change request's functional area list (15-functional-domain-gates): null on a CR the list
  // does not gate. Read before the run and again just before the gate (`prepareGate`), so an entry
  // `add_touched_functional_area` appended during the run counts.
  functionalAreaList?: CrFunctionalAreaEntry[] | null;
  // The functional areas this phase's entry in the plan file creates; empty when none or no plan phase.
  phaseCreates?: string[];
  // The final review's fix (final-review-sends-fixes-to-developer 2.1): a revise at change-request
  // scope, or a run told `finalFix`. It has no plan steps (`plannedStepIds` is empty), and only it
  // may ask for a design change (`needsDesignChange`). Absent: not one.
  finalFix?: boolean;
  // The worktree, for `prepareGate`'s read of the delivered diff (5.4).
  worktreePath?: string;
  crDocsDir?: string;
  phaseWork?: PhaseWork | null;
  // The repository's spec patterns (`settings.verification.specPatterns`, `spec-patterns.ts`), read
  // by `prepareGate` when the payload defers specs. Absent: the defaults.
  specPatterns?: readonly string[];
  specsRunAfterDelivery?: boolean;
  // The paths the delivery adds or changes — the work tree against HEAD, where the phase's code
  // stays uncommitted until the phase committer (developer-loop-speed-and-judge-convergence 5.4).
  // Read by `prepareGate` when the payload defers specs. Absent or null (not read, or git could
  // not answer): the report's own non-deleted `fileChanges` stand in for it.
  deliveredPaths?: ReadonlySet<string> | null;
  // What the central requirement-spec check reads (design-levels-adoption 7.2,
  // `requirement-specs-facts.ts`): the requirement → spec links, whether this is the plan's last
  // phase, what the verification manifests carry, and the upstream reads that failed. Absent: not
  // read — nothing is checked.
  requirementSpecs?: RequirementSpecFacts;
  // The worktree as delivered (plan-review-on-the-shared-doer-reviewer-base 4.1): a fresh snapshot
  // `prepareGate` takes just before the gate wherever the central requirement-spec check holds this
  // run to its specs — what that check reads, so its saved result is of the tree the code review is
  // shown. No "reported in `fileChanges`" stands in for it. TRI-STATE: null = the snapshot could not
  // be taken; absent = not taken (nothing to hold, or `prepareGate` did not run). Either way the
  // check records the specs `not_checked`, never present.
  deliveredPathExists?: ((relPath: string) => boolean) | null;
  deliveredListing?: Listing | null;
  // What each named spec of that tree declares (`namedSpecDeclarations`), read with the snapshot.
  // Absent: not read — a named test is recorded `not_checked`.
  deliveredTestDeclarations?: RequirementSpecsContext['testDeclarations'];
  // The files this run's plan phase names — the phase's and its steps' — that the trace check holds
  // the report to (6.1). Absent or null: no plan phase, nothing is traced.
  phaseFiles?: readonly string[] | null;
  // On a final fix only (functional-area-unused-entry-fixable 3.1): the CR's changed paths and both
  // maps as the merge gate's functional area check reads them, read by `prepareGate` on the tree as
  // submitted. Absent or null (not a final fix, or git could not answer): the listed-unused rule
  // skips — the final check still judges it.
  crAreaFacts?: CrAreaFacts | null;
}

export type DeveloperGateFinding =
  | { rule: 'duplicate_path'; paths: string[] }
  | { rule: 'path_not_repo_relative'; paths: string[] }
  | { rule: 'changed_path_absent'; paths: string[] }
  | { rule: 'step_unknown'; stepIds: string[]; planned: string[] }
  | { rule: 'step_listed_twice'; stepIds: string[] }
  | { rule: 'step_blocked_without_reason'; stepIds: string[] }
  | { rule: 'steps_unreported'; stepIds: string[] }
  | { rule: 'no_changes'; read: boolean }
  | { rule: 'functional_area_reach_unlisted'; entries: string[] }
  | { rule: 'planned_functional_area_missing'; entries: string[] }
  | { rule: 'deferred_spec_not_a_spec'; paths: string[]; patterns: readonly string[] }
  | { rule: 'deferred_spec_path_unsafe'; paths: string[] }
  | { rule: 'deferred_spec_not_in_diff'; paths: string[] }
  | { rule: 'deferred_spec_without_verification'; paths: string[] }
  | { rule: 'design_change_outside_final_fix' }
  | { rule: 'functional_area_listed_unused'; ids: string[]; designOwned: string[] }
  // `code.requirement-specs` and `design.trace` — advisory at this gate: recorded, never a refusal.
  | RequirementSpecsFinding
  | TraceFinding;

// Every rule is asked; every finding is rendered; ONE denial carries them all
// (design-review-convergence 7.6).
export function developerGateReason(
  payload: SubmitFileChangesInput,
  ctx: DeveloperGateContext,
): string | null {
  return gateReasonOf(developerGateFindings(payload, ctx));
}

// The same judgement, typed: each finding's rule as its code (design-review-convergence 1.1).
export function developerGateFindings(
  payload: SubmitFileChangesInput,
  ctx: DeveloperGateContext,
): GateFinding[] {
  return gateFindingsOf(
    stepFindings(GATE_STEPS, payload, ctx),
    renderDeveloperGateFinding,
    undefined,
    (finding) => {
      switch (finding.rule) {
        case 'deferred_spec_not_a_spec':
        case 'deferred_spec_path_unsafe':
        case 'deferred_spec_not_in_diff':
        case 'deferred_spec_without_verification': {
          return finding.paths.map((id) => ({ field: 'deferredSpecs', id }));
        }
        default: {
          return [];
        }
      }
    },
  );
}

type Rule = (
  payload: SubmitFileChangesInput,
  ctx: DeveloperGateContext,
) => DeveloperGateFinding | null;

// D1 — one entry per file. Two entries for the same path leave every reader
// (the reviewer, the code map, the area hoist) to guess which one is true.
const uniquePathRule: Rule = (payload) => {
  const seen = new Set<string>();
  const dupes = new Set<string>();
  for (const change of payload.fileChanges) {
    const path = normalizeRepoPath(change.filePath) ?? change.filePath;
    if (seen.has(path)) dupes.add(path);
    seen.add(path);
  }
  return dupes.size > 0 ? { rule: 'duplicate_path', paths: [...dupes] } : null;
};

// D2 — repo-root-relative, as git names it (`normalizeRepoPath`). An absolute
// path, a drive or one that climbs out of the worktree resolves to nothing for
// the code map, the reviewer's citation check or the diff, and a path that
// escaped the worktree is a change nobody reviews.
const repoRelativeRule: Rule = (payload) => {
  const bad = payload.fileChanges
    .map((change) => change.filePath)
    .filter((filePath) => normalizeRepoPath(filePath) === null);
  return bad.length > 0 ? { rule: 'path_not_repo_relative', paths: [...new Set(bad)] } : null;
};

// D3 — a `modify` or a `delete` names a file that was in the worktree before
// this run, looked up in the listing (`lookup`, `need: 'path'`): './src/a.ts',
// 'src\a.ts' and 'src/a.ts' name the same file. Not checked when the listing
// could not be taken or cannot tell (a skipped folder): the rule never denies
// on its own blindness. A path that is not repo-relative is D2's to refuse.
const changedPathExistsRule: Rule = (payload, ctx) => {
  const bad = payload.fileChanges
    .filter((change) => change.operation !== 'create')
    .map((change) => change.filePath)
    .filter(
      (filePath) =>
        normalizeRepoPath(filePath) !== null &&
        lookup(structuredLocator({ path: filePath }), { listing: ctx.listing }, { need: 'path' })
          .found === false,
    );
  return bad.length > 0 ? { rule: 'changed_path_absent', paths: [...new Set(bad)] } : null;
};

// D4 — the submission's own `steps` name steps this phase has, once each, and
// a blocked one says why: the same refusals `report_step` gives a live report,
// said once about the whole list. Only where the phase HAS planned steps —
// with none, nothing is held to them and nothing is written. No order rule:
// a status in the submission is final, not a running commentary
// (pipeline-efficiency #17).
const submittedStepsRule: Rule = (payload, ctx) => {
  const submitted = payload.steps ?? [];
  if (ctx.plannedStepIds.length === 0 || submitted.length === 0) return null;
  const planned = new Set(ctx.plannedStepIds);
  const unknown = submitted.map((s) => s.step).filter((id) => !planned.has(id));
  if (unknown.length > 0) {
    return { rule: 'step_unknown', stepIds: [...new Set(unknown)], planned: ctx.plannedStepIds };
  }
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const { step } of submitted) {
    if (seen.has(step)) twice.add(step);
    seen.add(step);
  }
  if (twice.size > 0) return { rule: 'step_listed_twice', stepIds: [...twice] };
  const unexplained = submitted
    .filter((s) => s.status === 'blocked' && (s.note ?? '').trim() === '')
    .map((s) => s.step);
  return unexplained.length > 0
    ? { rule: 'step_blocked_without_reason', stepIds: unexplained }
    : null;
};

// D5 — the durable submission is the only source of final step statuses.
// Live report_step calls and ticks in the display file cannot substitute for
// a missing final entry. This applies even before a draft is bound. A phase
// with no planned steps has no coverage requirement.
const stepsSettledRule: Rule = (payload, ctx) => {
  if (ctx.plannedStepIds.length === 0) return null;
  const settled = new Set((payload.steps ?? []).map((step) => step.step));
  const unreported = ctx.plannedStepIds.filter((id) => !settled.has(id));
  return unreported.length > 0 ? { rule: 'steps_unreported', stepIds: unreported } : null;
};

function noChangesReason(read: boolean): string {
  return read
    ? 'The work tree shows no change in this phase. Make the change and submit again, or report the step you cannot do as `blocked` with the reason in its note.'
    : "Rogo could not read this phase's changes from the work tree. List each file you changed in `fileChanges` — `filePath`, `operation` (create, modify or delete) and `isTest` — and submit again.";
}

const workReportedRule: Rule = (payload, ctx) => {
  if (payload.fileChanges.length > 0 || ctx.revise !== undefined) return null;
  if (payload.needsDesignChange !== undefined) return null;
  if ((payload.steps ?? []).some((step) => step.status === 'blocked')) return null;
  return { rule: 'no_changes', read: ctx.phaseWork != null };
};

// D6 (15-functional-domain-gates, decision 5) — every code file the run changed lands in a
// functional area the change request's list covers: an entry the file's functional area meets (the
// same, above or under it), or a new entry whose folder it sits in. A forced reach — a shared type,
// a caller, a test — is recorded with `add_touched_functional_area`, or the change moves. Judged on
// the declared changes against the map as it stood before the run; Rogo's own records, lockfiles
// and `_rogo/` are not code. Skipped on a CR the list does not gate and on a repository with no map.
const reachListedRule: Rule = (payload, ctx) => {
  const list = ctx.functionalAreaList;
  if (list === null || list === undefined || ctx.areaIndex.format === 'none') return null;
  const entries = offListPaths(
    ctx.areaIndex,
    list,
    payload.fileChanges.map((change) => change.filePath),
  );
  return entries.length === 0 ? null : { rule: 'functional_area_reach_unlisted', entries };
};

// D7 (15, Open decision 6 as amended) — the early copy of the phase commit's
// `planned_functional_area_missing`: a functional area this phase creates has its map files among
// the run's declared changes, so the coder learns of a forgotten `write_functional_area` while it
// can still act. No recompile: a `new` one the map already defined before the run is done. The
// phase commit still judges the written map.
const plannedCreatedRule: Rule = (payload, ctx) => {
  const list = ctx.functionalAreaList;
  const creates = ctx.phaseCreates ?? [];
  if (list === null || list === undefined || creates.length === 0) return null;
  const changed = new Set(
    payload.fileChanges.map((change) => normalizeRepoPath(change.filePath) ?? change.filePath),
  );
  const defined = new Set(definitionsOf(ctx.areaIndex).map((definition) => definition.id));
  const defining = new Map(declaredAreas(ctx.areaIndex).map((a) => [a.area, a.sourceFile]));
  const entries = creates.flatMap((id) => {
    const entry = list.find((e) => e.functionalAreaId === id);
    if (entry === undefined || entry.status === 'existing') return [];
    if (entry.status === 'new' && defined.has(id)) return [];
    const missing = listMapFiles(entry, ctx.areaIndex.format, defining.get(id)).filter(
      (filePath) => !changed.has(filePath),
    );
    return missing.length === 0 ? [] : [`${id}: ${missing.join(', ')}`];
  });
  return entries.length === 0 ? null : { rule: 'planned_functional_area_missing', entries };
};

// D8 (developer-loop-speed-and-judge-convergence 5.4; one-citation-reader 7.2) — a deferred spec
// is an acceptable spec path (`specPathProblem`): repository-relative and matched by the spec
// patterns (`deferred_spec_not_a_spec`), and a path the required script can be handed — one the
// runner would mark `invalid` is refused here, while it can still be fixed
// (`deferred_spec_path_unsafe`). The list is what that script is handed.
const deferredSpecIsSpecRule: Rule = (payload, ctx) => {
  const patterns = ctx.specPatterns ?? DEFAULT_SPEC_PATTERNS;
  const bad = deferredSpecsWith(payload, patterns, ['not_repo_relative', 'not_a_spec']);
  return bad.length > 0 ? { rule: 'deferred_spec_not_a_spec', paths: bad, patterns } : null;
};

// D8's second half: the path the runner would mark `invalid`.
const deferredSpecPathRule: Rule = (payload, ctx) => {
  const bad = deferredSpecsWith(payload, ctx.specPatterns ?? DEFAULT_SPEC_PATTERNS, [
    'unsafe_path',
  ]);
  return bad.length > 0 ? { rule: 'deferred_spec_path_unsafe', paths: bad } : null;
};

// The deferred specs, once each as sent, whose `specPathProblem` is one of `problems`.
function deferredSpecsWith(
  payload: SubmitFileChangesInput,
  patterns: readonly string[],
  problems: readonly SpecPathProblem[],
): string[] {
  const bad = (payload.deferredSpecs ?? []).filter((entry) => {
    const problem = specPathProblem(entry, patterns);
    return problem !== null && problems.includes(problem);
  });
  return [...new Set(bad)];
}

// D9 (5.4) — a deferred spec is one this delivery added or changed: in the work tree's diff
// against HEAD when it was read, else among the report's own created or modified files. A spec
// the change never touched is not this phase's to defer.
const deferredSpecInDiffRule: Rule = (payload, ctx) => {
  const delivered =
    ctx.deliveredPaths ??
    new Set(
      payload.fileChanges
        .filter((change) => change.operation !== 'delete')
        .map((change) => normalizeRepoPath(change.filePath) ?? change.filePath),
    );
  const patterns = ctx.specPatterns ?? DEFAULT_SPEC_PATTERNS;
  const bad = (payload.deferredSpecs ?? []).filter((entry) => {
    // A path D8 refuses is named once, there.
    if (specPathProblem(entry, patterns) !== null) return false;
    const path = normalizeRepoPath(entry);
    return path !== null && !delivered.has(path);
  });
  return bad.length > 0 ? { rule: 'deferred_spec_not_in_diff', paths: [...new Set(bad)] } : null;
};

const deferredSpecWithoutVerificationRule: Rule = (payload, ctx) => {
  const deferred = [...new Set(payload.deferredSpecs)];
  return ctx.specsRunAfterDelivery === false && deferred.length > 0
    ? { rule: 'deferred_spec_without_verification', paths: deferred }
    : null;
};

// D10 (final-review-sends-fixes-to-developer 2.3) — `needsDesignChange` parks the change request
// for a person, and only the final review's fix may do that: a phase's run that finds the design
// wrong blocks a plan step, or asks the person.
const designChangeOnlyInFinalFixRule: Rule = (payload, ctx) =>
  payload.needsDesignChange !== undefined && ctx.finalFix !== true
    ? { rule: 'design_change_outside_final_fix' }
    : null;

// D11 (functional-area-unused-entry-fixable 3.2) — a final fix does not submit while the merge
// gate's `functional_area_listed_unused` still stands: the same rule (`listedUnusedIds`), on the
// list as of the submit and the tree as submitted. A design-change request is never refused by it —
// that is the way out for a new or amended entry. Final fix only; skipped when the facts were not
// read or the CR's list does not gate it.
const listedUnusedRule: Rule = (payload, ctx) => {
  if (ctx.finalFix !== true || payload.needsDesignChange !== undefined) return null;
  const list = ctx.functionalAreaList;
  const facts = ctx.crAreaFacts;
  if (list === null || list === undefined || facts === null || facts === undefined) return null;
  const ids = listedUnusedIds({
    list,
    index: facts.index,
    baseIndex: facts.baseIndex,
    changed: facts.changed,
  });
  if (ids.length === 0) return null;
  const designOwned = ids.filter(
    (id) => list.find((entry) => entry.functionalAreaId === id)?.status !== 'existing',
  );
  return { rule: 'functional_area_listed_unused', ids, designOwned };
};

/** The accepted deferred specs as the step output keeps them: normalized, once each, in order. */
export function deferredSpecsOf(payload: SubmitFileChangesInput): string[] {
  return [
    ...new Set((payload.deferredSpecs ?? []).map((entry) => normalizeRepoPath(entry) ?? entry)),
  ];
}

// `code.requirement-specs` (design-levels-adoption 7.2; plan-review-on-the-shared-doer-reviewer-
// base 4.1), run once, here, at the delivery boundary: at the plan's last phase every requirement's
// named spec is in the tree as delivered — the fresh snapshot `prepareGate` takes just before the
// gate (`deliveredPathExists`), never what the report says it wrote — and on a verification
// manifest, this delivery's `deferredSpecs` among them. ADVISORY here: the record keeps its full
// result, and the code review reads that (never runs it again), refusing an approval on a missing
// spec. What could not be read is recorded `not_checked` (4.2): the upstream reads the facts name
// (`unread`), and a tree that was not snapshot.
const REQUIREMENT_SPECS_STEP: GateStep<
  SubmitFileChangesInput,
  DeveloperGateContext,
  DeveloperGateFinding
> = checkStep(
  checkOf('code.requirement-specs'),
  // No source names a link (none ran, or no facts): the check holds the work to none.
  (_payload, ctx) => ctx.requirementSpecs?.delivery ?? null,
  (payload, ctx) => {
    const facts = ctx.requirementSpecs;
    const manifest = facts?.manifest ?? null;
    return {
      lastPhase: facts?.lastPhase ?? null,
      pathExists: ctx.deliveredPathExists ?? null,
      manifest: manifest === null ? null : new Set([...manifest, ...deferredSpecsOf(payload)]),
      unread: facts?.unread ?? [],
      ...(ctx.deliveredTestDeclarations !== undefined && {
        testDeclarations: ctx.deliveredTestDeclarations,
      }),
      ...(ctx.deliveredPaths !== undefined && { changedPaths: ctx.deliveredPaths }),
    };
  },
);

// `design.trace` (6.1), the one check every level with a parent declares: each file the developer
// reports is one its plan phase names. Its tests, the code map files `write_functional_area` writes
// and Rogo's own records are not traced — a phase need not list them. ADVISORY: recorded for the
// code review; the phase commit's scope verdict keeps its own effect.
export function developerTraceReferences(payload: SubmitFileChangesInput): TraceReference[] {
  return payload.fileChanges
    .filter((change) => !change.isTest && !change.filePath.startsWith('_rogo/'))
    .map((change) => {
      const path = normalizeRepoPath(change.filePath) ?? change.filePath;
      return { kind: 'file', part: `file ${path}`, ids: [path], required: false };
    });
}

const TRACE_STEP: GateStep<SubmitFileChangesInput, DeveloperGateContext, DeveloperGateFinding> =
  checkStep(
    checkOf('design.trace'),
    (payload) => ({ references: developerTraceReferences(payload) }),
    (_payload, ctx) => ({
      parentLevel: developerLevel.parent ?? 'planner',
      parentIds:
        ctx.phaseFiles === undefined || ctx.phaseFiles === null
          ? null
          : { file: ctx.phaseFiles.map((path) => normalizeRepoPath(path) ?? path) },
    }),
  );

// The gate: the developer's own rules and, after them, the registered checks its level holds it to
// (`developer/level.ts`) — every step asked, every finding kept, in this order. The obligation
// ledger is appended by the engine (`answersObligations`).
const GATE_STEPS: readonly GateStep<
  SubmitFileChangesInput,
  DeveloperGateContext,
  DeveloperGateFinding
>[] = levelGateSteps(
  developerLevel,
  [
    ruleStep(uniquePathRule),
    ruleStep(repoRelativeRule),
    ruleStep(changedPathExistsRule),
    ruleStep(submittedStepsRule),
    ruleStep(stepsSettledRule),
    ruleStep(workReportedRule),
    ruleStep(reachListedRule),
    ruleStep(plannedCreatedRule),
    ruleStep(deferredSpecIsSpecRule),
    ruleStep(deferredSpecPathRule),
    ruleStep(deferredSpecInDiffRule),
    ruleStep(deferredSpecWithoutVerificationRule),
    ruleStep(designChangeOnlyInFinalFixRule),
    ruleStep(listedUnusedRule),
    REQUIREMENT_SPECS_STEP,
    TRACE_STEP,
  ],
  CHECKS_THE_ENGINE_RUNS,
);

/** The registered checks this gate runs, in its order (held to `developerLevel.checks`). */
export const DEVELOPER_GATE_CHECK_IDS: readonly string[] = gateCheckIds(GATE_STEPS);

/**
 * What a delivery's record keeps of its checks (design-levels-adoption 1.2, 7.2;
 * plan-review-on-the-shared-doer-reviewer-base 4.1): every check step's full result, clear items
 * included — what its code review is shown and reads (`recorded-checks.ts`), never runs again. The
 * engine's `obligation-ledger` is recorded beside them by the obligation step (`outputOf`).
 */
export function developerRecordedChecks(
  payload: SubmitFileChangesInput,
  ctx: DeveloperGateContext,
): RecordedCheck[] {
  return recordedChecksOf(
    checkResultsOf(GATE_STEPS, payload, ctx),
    (id) => LEVEL_REGISTRY.checksOf(developerLevel.id).find((check) => check.id === id),
    (finding) => (finding as DeveloperGateFinding).rule,
  );
}

export function renderDeveloperGateFinding(finding: DeveloperGateFinding): string {
  switch (finding.rule) {
    case 'duplicate_path': {
      return `${finding.paths.join(', ')} is listed more than once. One entry per file, describing everything that happened to it, then re-submit.`;
    }
    case 'path_not_repo_relative': {
      return `Path(s) ${finding.paths.join(', ')} are not repository-relative. Write them as git names them — 'src/foo/bar.ts', no leading slash, no '..' — then re-submit.`;
    }
    case 'changed_path_absent': {
      return `Path(s) ${finding.paths.join(', ')} are reported as modified or deleted, but no such file was in the worktree when this run started. If you created the file, the operation is 'create'; if the path is wrong, correct it; if you did not touch it, drop the entry. Then re-submit.`;
    }
    case 'step_unknown': {
      return `steps names ${finding.stepIds.join(', ')}, which this phase does not have. Its steps are ${finding.planned.join(', ')} — use those ids, then re-submit.`;
    }
    case 'step_listed_twice': {
      return `steps lists ${finding.stepIds.join(', ')} more than once. One entry per step, with its final status, then re-submit.`;
    }
    case 'step_blocked_without_reason': {
      return `steps marks ${finding.stepIds.join(', ')} blocked with no note. A blocked step needs its reason in note — say what stopped it, then re-submit.`;
    }
    case 'functional_area_reach_unlisted': {
      return `These changes land in functional areas the change request's functional area list does not cover: ${finding.entries.join('; ')}. If the change has to reach there (a shared type, a caller, a test), record it with add_touched_functional_area and the reason; otherwise move the change into a listed functional area. Then re-submit.`;
    }
    case 'planned_functional_area_missing': {
      return `This phase creates functional area(s) whose map files are not among fileChanges: ${finding.entries.join('; ')}. Write each with write_functional_area — never by hand — and list every file it reports in fileChanges, then re-submit.`;
    }
    case 'deferred_spec_not_a_spec': {
      return `deferredSpecs names ${finding.paths.join(', ')}, which ${finding.paths.length === 1 ? 'is' : 'are'} not a spec file by this repository's spec patterns (${finding.patterns.join(', ')}). List only the repository-relative spec files you wrote that your sandbox cannot run — or drop the entry — then re-submit.`;
    }
    case 'deferred_spec_path_unsafe': {
      return `deferredSpecs names ${finding.paths.join(', ')}, which local verification cannot hand to a test runner: a spec path holds only ${SPEC_PATH_CHARACTERS} — a shell or a test runner's filter reads anything else (a parenthesis, a bracket, a space, '$' or '*') as syntax, and the run would mark ${finding.paths.length === 1 ? 'it' : 'them'} invalid. Move the spec to a path without them (and report the move in fileChanges), or drop the entry, then re-submit.`;
    }
    case 'deferred_spec_without_verification': {
      return `deferredSpecs names ${finding.paths.join(', ')}, but this repository has no required verification script, so nothing runs a spec after you deliver and its result would never exist. Drop deferredSpecs. Prove the behaviour with a spec the repository's own checks run in your sandbox; a spec they do not run is not proof of this delivery — report it in fileChanges as any other file and say in its summary that no check of this change request runs it. Then re-submit.`;
    }
    case 'deferred_spec_not_in_diff': {
      return `deferredSpecs names ${finding.paths.join(', ')}, which this delivery did not add or change. List only spec files you created or modified in this phase (and report each in fileChanges); a spec you did not touch is not yours to defer. Then re-submit.`;
    }
    case 'design_change_outside_final_fix': {
      return `needsDesignChange is only for the merge gate's fix, and this run is not one. If a planned step cannot be done as designed, report it blocked with the reason in note; if you need a person's decision, ask them. Drop needsDesignChange, then re-submit.`;
    }
    case 'functional_area_listed_unused': {
      const settleable = finding.ids.filter((id) => !finding.designOwned.includes(id));
      return [
        `No changed code file lands in ${finding.ids.join(', ')}, and the list gives no reason for keeping ${finding.ids.length === 1 ? 'it' : 'them'} — the change is not accepted as complete until it is settled.`,
        ...(settleable.length > 0
          ? [
              `Settle ${settleable.join(', ')} with settle_functional_area: unusedReason to keep an entry (why it is listed anyway), or dropReason to take it off. Editing areas.md, detailed-design.md or _rogo/functional-area-list.yaml does not settle it.`,
            ]
          : []),
        ...(finding.designOwned.length > 0
          ? [
              `${finding.designOwned.join(', ')} ${finding.designOwned.length === 1 ? 'is a new or amended entry' : 'are new or amended entries'}, the design's: land code in it, or set needsDesignChange to the reason.`,
            ]
          : []),
        'Then re-submit.',
      ].join(' ');
    }
    case 'requirement_spec_missing':
    case 'requirement_case_missing':
    case 'trace_unknown':
    case 'trace_missing': {
      // Advisory: never a refusal, so never rendered as one.
      return '';
    }
    case 'no_changes': {
      return noChangesReason(finding.read);
    }
    case 'steps_unreported': {
      return `Step(s) ${finding.stepIds.join(', ')} of this phase have not been reported. Give each one its final status in steps — { step, status: 'done' } when its doneMeans hold, or 'blocked' with the reason in note — then re-submit.`;
    }
  }
}
