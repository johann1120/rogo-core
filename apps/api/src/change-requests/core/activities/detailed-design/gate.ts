// The `submit_detailed_design` gate (_plans/mvp-rework/07-design-split.md) — the rules a schema
// cannot express, as an ordered list of pure checks. Every rule is asked and every finding is
// reported in the one denial, as the architect's gate does (design-gate-one-round).
//
// The detail answers to the APPROVED high-level design: it names that design's components by key
// and never one of its own, it covers every one of them, it lands in the functional areas the map
// declares or the high-level design proposes, and its analyses resolve against the high-level
// design's risk register and derived requirements. Where the detail finds the high-level design
// wrong — a missing component, area, risk or D-id — it says so as an open question naming it; the
// high-level design is then redone. Nothing here does I/O: everything is in the context
// `buildGateContext` assembled, and the cited files `prepareGate` read for this submission.

import type { AnalysisKind, CompiledAreaIndex, CrFunctionalAreaEntry } from '@rogo/api-schemas';
import { normalizeRepoPath } from '@rogo/api-schemas/primitives';
import type { DocumentConformanceGateContext } from '../../../../governance/core/obligation-ledger/conformance-rule.js';
import type { SubmittedBy } from '../../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import type { CitationSources, Listing } from '../../../../shared/core/domain/citation/index.js';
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
import { CHECKS_THE_ENGINE_RUNS, checkOf } from '../../levels/checks.js';
import { LEVEL_REGISTRY } from '../../levels/registry.js';
import type { ReviewProtocolGateContext } from '../../review-protocol/adapter.js';
import type { ReviseBase } from '../../review-protocol/revise-base.js';
import type { TraceFinding, TraceReference } from '../../structured-contract/checks/trace.js';
import {
  type GateFinding,
  gateFindingsOf,
  gateReasonOf,
} from '../../structured-contract/gate-findings.js';
import type { IncomingFunctionalAreaList } from '../solution-design/checks/area-placement.js';
import type { SharedDesignFinding } from '../solution-design/design-rules.js';
import { analysesFinding, uniqueCitations } from '../solution-design/design-rules.js';
import { renderDesignGateFinding } from '../solution-design/gate.js';
import type { Citation } from '../solution-design/schema.js';
import type { DetailAreaFinding } from './checks/area-placement.js';
import type { FunctionalAreaListFinding } from './checks/functional-area-list.js';
import { namesCases, type TestListFinding } from './checks/test-list.js';
import { detailedDesignLevel } from './level.js';
import { artifactLabel, linesOf } from './lines.js';
import type { SubmitDetailedDesignInput } from './schema.js';
import { UNMAPPED_AREA } from './schema.js';

// The approved high-level design, as the detail is judged against it — read off the architect's
// record by `buildGateContext`.
export interface HighLevelView {
  components: HighLevelComponent[];
  // The functional areas it creates: its list's new entries, or (a design from before the list)
  // its `mapProposal` additions.
  proposedAreas: string[];
  // Its functional area list (15-functional-domain-gates); absent for a design from before it.
  functionalAreas?: CrFunctionalAreaEntry[];
  // Its risk register and derived requirements: what a red cell of the detail may resolve to.
  riskIds: string[];
  derivedIds: string[];
  // Its interfaces' ids (design-levels-adoption 5.1): what an interface or data-model change of
  // the detail `realises`. Empty or absent for a design approved before the architect named them —
  // then there is nothing to realise (6.6).
  interfaceIds?: string[] | undefined;
}

export interface HighLevelComponent {
  key: string;
  name: string;
  change: string;
  satisfies: string[];
  areas?: string[] | undefined;
}

export interface DetailedDesignGateContext {
  triage: { depth: 'minimal' | 'full'; requiredAnalyses: AnalysisKind[] };
  // Null when no high-level design is on record — the rules that read it skip.
  highLevel: HighLevelView | null;
  // The intake's R-ids, for the canned payload; no rule reads them.
  requirementIds: string[];
  // The worktree's typed listing, taken before the run; null when it could not be taken, and the
  // citation rule refuses nothing on it.
  listing: Listing | null;
  // TRI-STATE: null when the snapshot failed, so `new` is "not checked" rather than refused.
  fileExists: ((relPath: string) => boolean) | null;
  // Where `prepareGate` reads the cited files from; read by no rule.
  worktreeRoot?: string;
  // What `prepareGate` read for THIS submission: each file a cited line or a non-proposed symbol
  // needs, and each cited path the listing cannot tell about (`citedPathsToRead`).
  citedContents?: CitationSources['contents'];
  // The CR docs dir, repo-relative: where `detailed-design.md` lands, so the ledger counts it.
  crDocsDirRel?: string;
  documents: DocumentConformanceGateContext;
  submittedBy?: SubmittedBy;
  reviewProtocol?: ReviewProtocolGateContext;
  revise?: ReviseBase;
  areaIndex: CompiledAreaIndex;
  // The CR's functional area list as it stands (the high-level design's revision, or a person's
  // since); `gated` = intake began it. Every rule new with the list skips a CR without one.
  incomingList?: IncomingFunctionalAreaList | null;
  testsDecidedLater?: boolean;
}

export type DetailedDesignGateFinding =
  | SharedDesignFinding
  | { rule: 'depth_mismatch'; claimed: string; demanded: string }
  | { rule: 'dd_component_unknown'; entries: string[]; known: string[] }
  | { rule: 'dd_component_uncovered'; components: string[] }
  | { rule: 'dd_file_duplicate'; paths: string[] }
  | { rule: 'dd_artifact_duplicate'; entries: string[] }
  | { rule: 'dd_file_status'; missing: string[]; alreadyThere: string[] }
  | { rule: 'dd_file_uncited'; paths: string[] }
  // `detailed-design.area-placement` (`checks/area-placement.ts`).
  | DetailAreaFinding
  // The CR functional area list (15-functional-domain-gates):
  // `detailed-design.functional-area-list` (`checks/functional-area-list.ts`).
  | FunctionalAreaListFinding
  // `detailed-design.test-list` (`checks/test-list.ts`).
  | TestListFinding
  // `design.trace` (`structured-contract/checks/trace.ts`) — advisory: recorded, never a refusal.
  | TraceFinding;

type Rule = (
  payload: SubmitDetailedDesignInput,
  ctx: DetailedDesignGateContext,
) => DetailedDesignGateFinding | null;

export function detailedDesignGateReason(
  payload: SubmitDetailedDesignInput,
  ctx: DetailedDesignGateContext,
): string | null {
  return gateReasonOf(detailedDesignGateFindings(payload, ctx));
}

export function detailedDesignGateFindings(
  payload: SubmitDetailedDesignInput,
  ctx: DetailedDesignGateContext,
): GateFinding[] {
  return gateFindingsOf(stepFindings(GATE_STEPS, payload, ctx), renderDetailedDesignGateFinding);
}

// The lines of the detail (`lines.ts`): a file by its path, an artifact by its kind and name.
export { artifactLabel } from './lines.js';

// ── 1. depth echo ──────────────────────────────────────────────────────────
const depthRule: Rule = (payload, ctx) =>
  payload.depth === ctx.triage.depth
    ? null
    : { rule: 'depth_mismatch', claimed: payload.depth, demanded: ctx.triage.depth };

// ── 2. components: the high-level design's keys, every one of them ─────────
const componentUnknownRule: Rule = (payload, ctx) => {
  if (ctx.highLevel === null) return null;
  const known = ctx.highLevel.components.map((component) => component.key);
  const entries = linesOf(payload).flatMap((line) => {
    const bad = line.components.filter((key) => !known.includes(key));
    return bad.length === 0 ? [] : [`${line.label} → ${bad.join(', ')}`];
  });
  return entries.length === 0 ? null : { rule: 'dd_component_unknown', entries, known };
};

const componentUncoveredRule: Rule = (payload, ctx) => {
  if (ctx.highLevel === null) return null;
  const named = new Set(linesOf(payload).flatMap((line) => line.components));
  const uncovered = ctx.highLevel.components
    .filter((component) => !named.has(component.key))
    .map((component) => `${component.key} (${component.name})`);
  return uncovered.length === 0 ? null : { rule: 'dd_component_uncovered', components: uncovered };
};

// ── 3. each file and artifact once ─────────────────────────────────────────
const fileDuplicateRule: Rule = (payload) => {
  const paths = payload.files.map((file) => normalizeRepoPath(file.path) ?? file.path);
  const duplicates = [...new Set(paths.filter((path, at) => paths.indexOf(path) !== at))];
  return duplicates.length === 0 ? null : { rule: 'dd_file_duplicate', paths: duplicates };
};

const artifactDuplicateRule: Rule = (payload) => {
  const labels = payload.otherArtifacts.map((artifact) => artifactLabel(artifact));
  const duplicates = [...new Set(labels.filter((label, at) => labels.indexOf(label) !== at))];
  return duplicates.length === 0 ? null : { rule: 'dd_artifact_duplicate', entries: duplicates };
};

// ── 4. a file's status is true of the worktree ─────────────────────────────
// `existing` and `removed` are there; `new` is not. A snapshot that failed checks nothing.
const fileStatusRule: Rule = (payload, ctx) => {
  const exists = ctx.fileExists;
  if (exists === null) return null;
  const missing = payload.files
    .filter((file) => file.status !== 'new' && !exists(file.path))
    .map((file) => `${file.path} (${file.status})`);
  const alreadyThere = payload.files
    .filter((file) => file.status === 'new' && exists(file.path))
    .map((file) => file.path);
  return missing.length === 0 && alreadyThere.length === 0
    ? null
    : { rule: 'dd_file_status', missing, alreadyThere };
};

// An existing or removed file is grounded: what in it the change touches.
const fileCitedRule: Rule = (payload) => {
  const paths = payload.files
    .filter((file) => file.status !== 'new' && file.citations.length === 0)
    .map((file) => file.path);
  return paths.length === 0 ? null : { rule: 'dd_file_uncited', paths };
};

// ── 5. areas (the map, when the repository has one) ────────────────────────
// `detailed-design.area-placement`, a registered check (`checks/area-placement.ts`).

// ── 6. citations ────────────────────────────────────────────────────────────
// `design.locator-resolve`, a registered check shared with the architect
// (`solution-design/checks/locator-resolve.ts`), over the citations below.

/** Every citation the detail makes, deduped — ONE traversal for both citation rules. */
export function detailedDesignCitations(payload: SubmitDetailedDesignInput): Citation[] {
  return uniqueCitations([
    ...payload.files.flatMap((file) => file.citations),
    ...payload.interfaceChanges.flatMap((change) => change.citations),
    ...payload.dataModelChanges.flatMap((change) => change.citations),
    ...(payload.analyses?.capacityMath ?? []).flatMap((line) =>
      line.inputs.map((input) => input.source),
    ),
    // A failure row carries citations only when a revise of a detail delivered before carried them
    // (design-levels-adoption 6.3, 6.6): they are checked as they always were.
    ...(payload.analyses?.failureMatrix ?? []).flatMap((cell) => cell.citations ?? []),
  ]);
}

// ── 7. analyses, resolved against the high-level design's registers ────────
// The failure matrix is the lighter one (design-levels-adoption 6.3): one row per dependency, as
// guidance — no mode is owed. A risk or a D-id a row resolves to is the high-level design's, or the
// detail is refused with "raise an open question" (6.4, today's refusal re-homed).
const analysesRule: Rule = (payload, ctx) =>
  analysesFinding(
    payload.analyses,
    ctx.triage.requiredAnalyses,
    {
      risks: ctx.highLevel?.riskIds ?? [],
      derived: ctx.highLevel?.derivedIds ?? [],
    },
    { everyMode: false },
  );

// ── 8. verification: every id the high-level components satisfy ────────────
// `design.requirement-verification`, a registered check shared with the architect
// (`solution-design/checks/requirement-verification.ts`).

// The test list: an entry shown by a test names its spec files and its cases.
// `detailed-design.test-list`, a registered check (`checks/test-list.ts`).

// ── 9. the CR functional area list (15-functional-domain-gates) ─────────────
// `detailed-design.functional-area-list`, a registered check (`checks/functional-area-list.ts`).

// ── 10. the trace to the high-level design (design-levels-adoption 6.1) ─────
// `design.trace`, the one registered check every level with a parent declares: each file and
// artifact names the high-level design's components, each interface change the interface it
// realises, a data-model change one where it names it. ADVISORY: recorded for the reviewer.

/** What the detail names of the high-level design, part by part, as the trace check reads it. */
export function detailedDesignTraceReferences(
  payload: SubmitDetailedDesignInput,
): TraceReference[] {
  const changes = (
    field: 'interfaceChanges' | 'dataModelChanges',
    list: SubmitDetailedDesignInput['interfaceChanges'],
    required: boolean,
  ) =>
    list.map(
      (change): TraceReference => ({
        kind: 'interface',
        part: `${field} ${change.name}`,
        ids: change.realises === undefined ? [] : [change.realises],
        required,
      }),
    );
  return [
    ...linesOf(payload).map(
      (line): TraceReference => ({
        kind: 'component',
        part: line.label,
        ids: line.components,
        required: true,
      }),
    ),
    ...changes('interfaceChanges', payload.interfaceChanges, true),
    ...changes('dataModelChanges', payload.dataModelChanges, false),
  ];
}

// The high-level design's ids by kind; null when none is on record.
function highLevelIds(ctx: DetailedDesignGateContext): Record<string, string[]> | null {
  if (ctx.highLevel === null) return null;
  return {
    component: ctx.highLevel.components.map((component) => component.key),
    interface: ctx.highLevel.interfaceIds ?? [],
  };
}

const TRACE_STEP: GateStep<
  SubmitDetailedDesignInput,
  DetailedDesignGateContext,
  DetailedDesignGateFinding
> = checkStep(
  checkOf('design.trace'),
  (payload) => ({ references: detailedDesignTraceReferences(payload) }),
  (_payload, ctx) => ({
    parentLevel: detailedDesignLevel.parent ?? 'architect',
    parentIds: highLevelIds(ctx),
  }),
);

// The gate: the detailed design's own rules and, in their places, the registered checks its level
// holds it to (`levels/detailed-design.ts`) — every step asked, every finding kept, in this order.
const GATE_STEPS: readonly GateStep<
  SubmitDetailedDesignInput,
  DetailedDesignGateContext,
  DetailedDesignGateFinding
>[] = levelGateSteps(
  detailedDesignLevel,
  [
    ruleStep(depthRule),
    ruleStep(componentUnknownRule),
    ruleStep(componentUncoveredRule),
    ruleStep(fileDuplicateRule),
    ruleStep(artifactDuplicateRule),
    ruleStep(fileStatusRule),
    ruleStep(fileCitedRule),
    checkStep(
      checkOf('detailed-design.area-placement'),
      (payload) => payload,
      (_payload, ctx) => ctx,
    ),
    checkStep(
      checkOf('design.locator-resolve'),
      (payload) => detailedDesignCitations(payload),
      (_payload, ctx) => ctx,
    ),
    ruleStep(analysesRule),
    checkStep(
      checkOf('design.requirement-verification'),
      (payload, ctx) => ({
        claimed:
          ctx.highLevel === null
            ? payload.files.flatMap((file) => file.satisfies)
            : ctx.highLevel.components.flatMap((component) => component.satisfies),
        verification: payload.verification,
        openQuestions: payload.openQuestions,
      }),
      () => null,
    ),
    checkStep(
      checkOf('detailed-design.test-list'),
      (payload) => payload,
      (_payload, ctx) => ({
        baseNamesCases: ctx.revise === undefined ? null : namesCases(ctx.revise.basePayload),
        ...(ctx.testsDecidedLater === true && { testsDecidedLater: true }),
      }),
    ),
    checkStep(
      checkOf('detailed-design.functional-area-list'),
      (payload) => payload,
      (_payload, ctx) => ctx,
    ),
    TRACE_STEP,
  ],
  CHECKS_THE_ENGINE_RUNS,
);

/** The registered checks this gate runs, in its order (held to `detailedDesignLevel.checks`). */
export const DETAILED_DESIGN_GATE_CHECK_IDS: readonly string[] = gateCheckIds(GATE_STEPS);

/**
 * What a delivery's record keeps of its checks (design-levels-adoption 1.2, 6.1;
 * plan-review-on-the-shared-doer-reviewer-base 4.1): every check step's full result, blocking and
 * advisory, clear items included, run by the gate's own step on the payload the gate judged — the
 * result the reviewer is shown (`recorded-checks.ts`). The engine's two (`obligation-ledger`,
 * `claims`) are recorded beside them by the obligation step (`outputOf`).
 */
export function detailedDesignRecordedChecks(
  payload: SubmitDetailedDesignInput,
  ctx: DetailedDesignGateContext,
): RecordedCheck[] {
  return recordedChecksOf(
    checkResultsOf(GATE_STEPS, payload, ctx),
    (id) => LEVEL_REGISTRY.checksOf(detailedDesignLevel.id).find((check) => check.id === id),
    (finding) => (finding as DetailedDesignGateFinding).rule,
  );
}

// The corrective deny voice. The rules shared with the architect render as the architect's gate
// renders them, so the two never word one mistake differently.
export function renderDetailedDesignGateFinding(finding: DetailedDesignGateFinding): string {
  switch (finding.rule) {
    case 'dd_component_unknown': {
      return `${finding.entries.join('; ')}: ${plural(finding.entries, 'names a component', 'name components')} the approved high-level design does not have. Name components only by the high-level design's keys (${list(finding.known)}). If the change needs a component the high-level design lacks, raise an open question naming it — the high-level design is then redone — then re-submit.`;
    }
    case 'dd_component_uncovered': {
      return `No file or artifact serves ${finding.components.join(', ')}. Every high-level component is carried by at least one file or artifact — a removed component by its removed files — then re-submit.`;
    }
    case 'dd_file_duplicate': {
      return `${finding.paths.join(', ')} ${plural(finding.paths, 'is', 'are')} listed more than once in \`files\`. List each file once, with every component it serves, then re-submit.`;
    }
    case 'dd_artifact_duplicate': {
      return `${finding.entries.join(', ')} ${plural(finding.entries, 'is', 'are')} listed more than once in \`otherArtifacts\`. Each artifact is named once by its kind and name, then re-submit.`;
    }
    case 'dd_file_status': {
      const parts = [
        finding.missing.length > 0
          ? `not in the worktree, so neither existing nor removable: ${finding.missing.join(', ')}`
          : null,
        finding.alreadyThere.length > 0
          ? `already in the worktree, so not new: ${finding.alreadyThere.join(', ')}`
          : null,
      ].filter((part): part is string => part !== null);
      return `A file's \`status\` is wrong — ${parts.join('; ')}. Say \`existing\` for a file that is there and changes, \`new\` for one the change creates and \`removed\` for one it deletes, then re-submit.`;
    }
    case 'dd_file_uncited': {
      return `${finding.paths.join(', ')} ${plural(finding.paths, 'is an existing or removed file', 'are existing or removed files')} with no citation. Cite what in each the change touches — the function, type or route, with \`symbol\` — then re-submit.`;
    }
    case 'dd_area_missing': {
      return `${finding.entries.join(', ')} ${plural(finding.entries, 'names', 'name')} no \`areas\`. This repository has a code map: every file and artifact names the functional area(s) it lands in — ids the map declares, new functional areas on the functional area list, or ['${UNMAPPED_AREA}'] alone — then re-submit.`;
    }
    case 'dd_area_unknown': {
      return `${finding.entries.join('; ')}: ${plural(finding.entries, 'names a functional area', 'name functional areas')} neither declared nor new on the functional area list. Use ids from ${list(finding.known)}. A functional area the change needs and nobody declares is the high-level design's to list: raise an open question naming it, then re-submit.`;
    }
    case 'file_functional_area_unlisted': {
      return `${finding.entries.join('; ')}: ${plural(finding.entries, 'lands in a functional area', 'land in functional areas')} not on \`functionalAreas\`. The list names every functional area this change reaches: add each (status 'existing', role 'touched', with the reason), then re-submit.`;
    }
    case 'functional_area_listed_uncovered': {
      return `No planned code file lands in ${finding.ids.join(', ')}. Name each in the \`areas\` of the code files that land there, give the entry an \`unusedReason\` saying why it is listed anyway, or drop it (\`droppedFunctionalAreas\`, with why), then re-submit. Rogo's own records (\`_rogo/…\`: decisions, documents, the central list) and non-file artifacts (a migration, a setting, an env variable) do not land code in an area — name the code file that lands there, or give \`unusedReason\`; a folder's \`_rogo/policy.yaml\` still counts toward the areas it declares. An amendment alone (a central list edit, no code) needs \`unusedReason\`.`;
    }
    case 'new_functional_area_unplaced': {
      return `New functional area(s) ${finding.ids.join(', ')} have no folder. Place each: its \`dir\` — the repo-root-relative folder that is its code, whose \`_rogo/policy.yaml\` will point at it — then re-submit.`;
    }
    case 'new_file_unmapped': {
      return `New file(s) ${finding.paths.join(', ')} land in '${UNMAPPED_AREA}' on a repository with a code map. A new file lands in a declared functional area, or in a new one on the list, then re-submit.`;
    }
    case 'new_functional_area_map_files_missing': {
      return `The map files of the new or amended functional areas are not on \`files\`: ${finding.entries.join('; ')}. The coder writes them in the phase that creates the functional area, so the detail lists each (the list itself \`existing\`, a new folder's policy \`new\`), then re-submit.`;
    }
    case 'functional_area_added_late': {
      return `${finding.ids.join(', ')} ${plural(finding.ids, 'is a new or amended functional area', 'are new or amended functional areas')} the high-level design did not list. A missing functional area is the high-level design's to add: keep the entry off the list and raise an open question naming it (the high-level design is then redone), then re-submit.`;
    }
    // The risk register and the D-ids are the high-level design's (design-levels-adoption 6.4): the
    // detail adds none of its own.
    case 'resolution_unknown_risk': {
      return `An analysis resolves a row as accepted_risk ${finding.ids.join(', ')}, which ${plural(finding.ids, 'is', 'are')} not in the approved high-level design's risk register (${list(finding.known)}). The detailed design adds no risk: resolve the row to one the high-level design registered, or raise an open question naming the risk — the high-level design is then redone — then re-submit.`;
    }
    case 'resolution_unknown_derived': {
      return `An analysis resolves a row as derived_requirement ${finding.ids.join(', ')}, which the approved high-level design does not derive (derived: ${list(finding.known)}). The detailed design adds no D-id: resolve the row to one the high-level design derived, or raise an open question naming the requirement — the high-level design is then redone — then re-submit.`;
    }
    case 'trace_unknown':
    case 'trace_missing': {
      // Advisory: never a refusal, so never rendered as one.
      return '';
    }
    case 'test_entry_without_spec': {
      return `${finding.ids.join(', ')}: \`verification\` says ${plural(finding.ids, 'it is', 'they are')} shown by a test and names no spec file. Name in \`specs\` the spec file(s) that hold the tests, each listed in \`files\` too, then re-submit.`;
    }
    case 'test_entry_without_case': {
      return `${finding.ids.join(', ')}: \`verification\` says ${plural(finding.ids, 'it is', 'they are')} shown by a test and names no case. List in \`cases\` the tests that show it holds, each as the title its test will carry — the developer writes a test with exactly that title — then re-submit.`;
    }
    case 'test_spec_not_in_files': {
      return `${finding.entries.join('; ')}: ${plural(finding.entries, 'the spec file is', 'the spec files are')} not in \`files\`. A spec a requirement is shown by is a file the change writes or edits: list each in \`files\` (\`new\` or \`existing\`), then re-submit.`;
    }
    case 'functional_area_dropped_silently': {
      return `${finding.ids.join(', ')} ${plural(finding.ids, 'is', 'are')} on the incoming functional area list but neither on \`functionalAreas\` nor in \`droppedFunctionalAreas\`. Keep each one, or drop it with a reason, then re-submit.`;
    }
    default: {
      return renderDesignGateFinding(finding);
    }
  }
}

function plural(items: readonly unknown[], one: string, many: string): string {
  return items.length === 1 ? one : many;
}

function list(items: readonly string[]): string {
  return items.length === 0 ? 'none recorded' : items.join(', ');
}
