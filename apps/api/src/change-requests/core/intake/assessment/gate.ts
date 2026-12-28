// The submit gate as an ordered rule list (intake detailed design Phase 3),
// cheap → expensive, the one async rule (citation existence) last. Each rule
// returns a typed finding — data, unit-testable — and the runner renders
// findings into the existing corrective deny voice ("…, then re-submit") at
// the edge, so the model's self-repair loop keeps its register (same
// structured-breach approach as cross-phase-oracle.ts).

import type { SubmitAssessmentInput } from '@rogo/api-schemas';
import { newFunctionalAreaCollisions } from '../../../../governance/core/code-map-driven-governance/new-functional-areas.js';
import {
  type ClaimCatalogue,
  type Listing,
  lookup,
  parseLocator,
} from '../../../../shared/core/domain/citation/index.js';
import {
  type GateFinding as ContractGateFinding,
  firstFinding,
  gateFindingsOf,
} from '../../structured-contract/gate-findings.js';

import type { LintFinding } from './lint.js';
import { lintRequirements } from './lint.js';
import type { AssessmentSessionState } from './state.js';
import { ridNumber } from './state.js';

export interface GateContext {
  payload: SubmitAssessmentInput;
  state: AssessmentSessionState;
  // Area ids from the repo's compiled code map (`knownAreaIds` in code-map
  // labels); undefined = no map at all, skip the id check. Former ids are in
  // it: an old id still names what it became, so it passes as known
  // (_plans/functional-areas/functional-area-hierarchy.md, step 2.4). Empty =
  // a map that declares nothing or is broken: only `unmapped` passes.
  knownAreaIds?: string[] | undefined;
  // The worktree's typed listing the host took before the run
  // (`snapshotWorktree`), that a currentBehavior citation is looked up in.
  // Null: it could not be taken — no path is checked then, but a citation
  // that names no repo path (prose, an absolute path, a `..` escape) is still
  // refused. Undefined (unit tests, sandbox) skips the rule — same precedent
  // as knownAreaIds. Data, not a reader: the gate is PURE and synchronous (a
  // contract gate); the walk happened once, before.
  listing?: Listing | null | undefined;
}

export type GateFinding =
  | { rule: 'area_primary'; count: number }
  | { rule: 'area_unknown'; unknown: string[]; known: string[] }
  // The CR functional area list (15-functional-domain-gates): every entry says whether it is an
  // existing functional area or a new one, and a new one is defined.
  | { rule: 'functional_area_status_missing'; entries: string[] }
  | { rule: 'map_proposal_collides'; ids: string[] }
  | { rule: 'decisions_missing'; missing: string[] }
  | { rule: 'questions_unaccounted'; unaccounted: string[] }
  | { rule: 'rid_form'; bad: string[] }
  | { rule: 'rid_duplicate'; duplicated: string[] }
  | { rule: 'rid_reused'; reused: string[]; highWater: number }
  | { rule: 'ac_prefix'; requirementId: string; bad: string[] }
  | { rule: 'ac_sparse'; requirementId: string; ids: string[] }
  | { rule: 'ac_invariant_phrasing'; requirementId: string; ids: string[] }
  | { rule: 'lint'; finding: LintFinding }
  | { rule: 'citation_missing'; citations: string[] };

export interface GateRule {
  name: string;
  check: (ctx: GateContext) => GateFinding | null;
}

// ── Rules 1–3: pre-existing, unchanged behavior ────────────────────────────

const areaRule: GateRule = {
  name: 'areas',
  check: ({ payload, knownAreaIds }) => {
    // At least one primary, not exactly one: a request legitimately spans a
    // functional area and a cross-cutting concern ("Invoicing" + "Styling"),
    // and forcing a single primary made the analyst discard the second.
    const primaries = payload.areas.filter((a) => a.role === 'primary');
    if (primaries.length === 0) return { rule: 'area_primary', count: 0 };
    // The CR functional area list (15): each entry is existing or new, and a new one carries
    // its definition — it is revision 1 of the list, and the high-level design keeps or drops it.
    const unstated = payload.areas.flatMap((a) => {
      if (a.status === undefined) return [`${a.area}: no status`];
      if (a.status === 'new' && (a.name === undefined || a.purpose === undefined)) {
        return [`${a.area}: new with no name or purpose`];
      }
      return [];
    });
    if (unstated.length > 0) return { rule: 'functional_area_status_missing', entries: unstated };
    // `area_unknown` judges the existing entries only: a new one is by definition not declared.
    const existing = payload.areas.filter((a) => a.status !== 'new');
    if (knownAreaIds !== undefined) {
      const known = new Set([...knownAreaIds, 'unmapped']);
      const unknown = existing.filter((a) => !known.has(a.area)).map((a) => a.area);
      if (unknown.length > 0) return { rule: 'area_unknown', unknown, known: knownAreaIds };
    }
    const collides = newFunctionalAreaCollisions(
      [
        ...existing.map((a) => a.area).filter((id) => id !== 'unmapped'),
        ...payload.areas.filter((a) => a.status === 'new').map((a) => a.area),
      ],
      knownAreaIds,
    ).filter((id) => payload.areas.some((a) => a.status === 'new' && a.area === id));
    return collides.length > 0 ? { rule: 'map_proposal_collides', ids: collides } : null;
  },
};

const decisionsSupersetRule: GateRule = {
  name: 'decisions-superset',
  check: ({ payload, state }) => {
    const decisionIds = new Set(payload.decisions.map((d) => d.id));
    const missing = state
      .decisions()
      .map((d) => d.id)
      .filter((id) => !decisionIds.has(id));
    return missing.length > 0 ? { rule: 'decisions_missing', missing } : null;
  },
};

const askedAccountedRule: GateRule = {
  name: 'asked-accounted',
  check: ({ payload, state }) => {
    const coveredQuestionIds = new Set(
      payload.decisions.map((d) => d.questionId).filter((id): id is string => id !== undefined),
    );
    const openTexts = payload.openQuestions.map((q) => normalize(q.question));
    const unaccounted = state
      .askedQuestions()
      .filter(
        (q) =>
          !coveredQuestionIds.has(q.id) &&
          !openTexts.some((text) => text.includes(normalize(q.question))),
      )
      .map((q) => q.id);
    return unaccounted.length > 0 ? { rule: 'questions_unaccounted', unaccounted } : null;
  },
};

// ── Rules 4–5: stable requirement ids (Phase 2's invariants) ───────────────
// Mechanical identity only — whether R3 still MEANS the same thing is the
// prompt's job.

const ridFormRule: GateRule = {
  name: 'rid-form',
  check: ({ payload }) => {
    const bad = payload.requirements.map((r) => r.id).filter((id) => ridNumber(id) === undefined);
    if (bad.length > 0) return { rule: 'rid_form', bad };
    const seen = new Set<string>();
    const duplicated: string[] = [];
    for (const { id } of payload.requirements) {
      if (seen.has(id)) duplicated.push(id);
      seen.add(id);
    }
    return duplicated.length > 0 ? { rule: 'rid_duplicate', duplicated } : null;
  },
};

const ridStableRule: GateRule = {
  name: 'rid-stable',
  check: ({ payload, state }) => {
    const highWater = state.ridHighWater();
    if (highWater === 0) return null; // first submit — nothing to be stable against
    const priorIds = new Set((state.priorSubmission()?.requirements ?? []).map((r) => r.id));
    // An id at or below the high-water mark that the prior submission does
    // not carry is a retired id being reused.
    const reused = payload.requirements
      .map((r) => r.id)
      .filter((id) => {
        const n = ridNumber(id);
        return n !== undefined && n <= highWater && !priorIds.has(id);
      });
    return reused.length > 0 ? { rule: 'rid_reused', reused, highWater } : null;
  },
};

// ── Rule 6: acceptance-criteria ids and phrasing ───────────────────────────
// The id half (prefix, density) cannot fire on a SUBMIT: both submit paths
// number the criteria by position before this gate runs
// (`numberAcceptanceCriteria`, `intake/acceptance-criteria.ts`). It stays as the backstop for
// the one path that is never normalised — a payload the finalize host reads
// from a hand-written `result.json` — where a wrong id is still a real defect.

const INVARIANT_PHRASING =
  /\b(?:never|always|must|only|cannot|at most|at least|no more than|no longer than|within|every|all|none)\b/i;

type Requirement = SubmitAssessmentInput['requirements'][number];

export function criterionIdFinding(requirement: Requirement): GateFinding | null {
  const prefix = `${requirement.id}-AC`;
  const bad = requirement.acceptanceCriteria
    .map((c) => c.id)
    .filter((id) => !id.startsWith(prefix));
  if (bad.length > 0) return { rule: 'ac_prefix', requirementId: requirement.id, bad };

  // Dense: AC numbers must be exactly 1..n, in order.
  const numbers = requirement.acceptanceCriteria.map((c) => Number(c.id.slice(prefix.length)));
  const dense = numbers.every((n, index) => n === index + 1);
  if (!dense) {
    return {
      rule: 'ac_sparse',
      requirementId: requirement.id,
      ids: requirement.acceptanceCriteria.map((c) => c.id),
    };
  }

  return null;
}

function invariantFinding(requirement: Requirement): GateFinding | null {
  const nonInvariant = requirement.acceptanceCriteria
    .filter((c) => c.shape === 'invariant' && !INVARIANT_PHRASING.test(c.criterion))
    .map((c) => c.id);
  if (nonInvariant.length > 0) {
    return { rule: 'ac_invariant_phrasing', requirementId: requirement.id, ids: nonInvariant };
  }
  return null;
}

const acRule: GateRule = {
  name: 'acceptance-criteria',
  check: ({ payload }) => {
    for (const requirement of payload.requirements) {
      const finding = criterionIdFinding(requirement) ?? invariantFinding(requirement);
      if (finding) return finding;
    }
    return null;
  },
};

// ── Rule 7: quality lint (pure module, deterministic) ──────────────────────

const lintRule: GateRule = {
  name: 'lint',
  check: ({ payload }) => {
    const findings = lintRequirements(payload.requirements);
    return findings.length > 0 && findings[0] !== undefined
      ? { rule: 'lint', finding: findings[0] }
      : null;
  },
};

// ── Rule 8 (last): cited paths must exist in the worktree listing ──────────

// A citation is read by the one citation reader
// (_plans/one-citation-reader-and-shared-helpers.md, 4.7): `parseLocator`
// says what path it names (`path`, `path:line`, `path#Section`, normalised),
// `lookup` (need `path`) whether that path is in the listing. Only the doer's
// miss counts (`found: false`): no such path, or a citation that names no
// repo path at all. Not checked (`found: null` — no listing, a path under a
// directory the walk skipped) is never a miss. Intake states no claims and
// has no delivery upstream: a `claim:` citation (verified-review-cycle 1.4)
// names none, and is a miss as any citation of nothing is.
function citationMissing(citation: string, listing: Listing | null): boolean {
  return (
    lookup(parseLocator(citation), { listing, claims: NO_CLAIMS }, { need: 'path' }).found === false
  );
}

const NO_CLAIMS: ClaimCatalogue = new Map();

// A citation that names a path outside the repository — absolute, a drive,
// a `..` escape — is wrong whichever side it is on.
function outsideRepo(citation: string): boolean {
  const locator = parseLocator(citation);
  return locator.path === null && locator.outside !== undefined;
}

const citationRule: GateRule = {
  name: 'citations',
  check: ({ payload, listing }) => {
    if (listing === undefined) return null; // no worktree (unit tests) — skip

    // ONLY `currentBehavior` citations must exist. That is the claim the rule
    // is really about: "here is what the code does today" is checkable, and a
    // citation to a file that isn't there means the analyst is describing a
    // codebase it did not read.
    //
    // `proposedBehavior` is the opposite kind of claim — what the code should
    // do AFTER the change. Requiring that path to exist made every
    // create-a-new-file request unsubmittable: a CR to add a LICENSE cites
    // `LICENSE` as the proposed state, the file does not exist yet (that IS
    // the request), the gate denies, and the analyst re-submits into the same
    // wall forever with nothing but "that attempt was declined" to show for
    // it. Containment below still applies to both.
    const currentCitations = payload.requirements
      .map((r) => r.currentBehavior?.citation)
      .filter((c): c is string => c !== undefined);
    const proposedCitations = payload.requirements
      .map((r) => r.proposedBehavior?.citation)
      .filter((c): c is string => c !== undefined);

    const missing: string[] = [];
    for (const citation of proposedCitations) {
      if (outsideRepo(citation)) missing.push(citation);
    }
    for (const citation of currentCitations) {
      if (citationMissing(citation, listing)) missing.push(citation);
    }
    return missing.length > 0 ? { rule: 'citation_missing', citations: missing } : null;
  },
};

export const GATE_RULES: GateRule[] = [
  areaRule,
  decisionsSupersetRule,
  askedAccountedRule,
  ridFormRule,
  ridStableRule,
  acRule,
  lintRule,
  citationRule,
];

// ── Runner + renderer ──────────────────────────────────────────────────────

// First finding wins, rendered to the corrective deny voice. Null = the
// submit may proceed.
export function submitGateReason(ctx: GateContext): string | null {
  for (const rule of GATE_RULES) {
    const finding = rule.check(ctx);
    if (finding !== null) return renderGateFinding(finding);
  }
  return null;
}

// The same first-fail judgement, typed: the failing rule's name as its code
// (design-review-convergence 1.1).
export function submitGateFindings(ctx: GateContext): ContractGateFinding[] {
  return gateFindingsOf(
    firstFinding(
      GATE_RULES.map((rule) => rule.check),
      ctx,
    ),
    renderGateFinding,
  );
}

// The corrective deny voice ("…, then re-submit") — rendered at the edge so
// rules stay data. Texts for rules 1–3 are byte-identical to the pre-Phase-3
// gate (tests pin them), but for the area rule's two, which say "functional
// area" and cap the known ids since functional-area-hierarchy 4.1.
export function renderGateFinding(finding: GateFinding): string {
  switch (finding.rule) {
    case 'area_primary': {
      return `areas must name at least one PRIMARY functional area (got ${String(finding.count)}). Mark the functional area(s) the change is really about 'primary' and the rest 'touched', then re-submit.`;
    }
    case 'area_unknown': {
      return renderAreaUnknown(finding.unknown, finding.known);
    }
    case 'functional_area_status_missing': {
      return `Every entry of areas says whether it is an existing functional area or a new one — ${finding.entries.join('; ')}. Give each \`status: 'existing'\` (an id the code map declares, or 'unmapped'), or \`status: 'new'\` with a kebab-case id, a \`name\`, a \`purpose\` and its \`parent\` when it sits inside a declared one, then re-submit.`;
    }
    case 'map_proposal_collides': {
      return `areas proposes ${finding.ids.join(', ')} as new, but ${finding.ids.length === 1 ? 'that id' : 'those ids'} the code map already declares, ${finding.ids.length === 1 ? 'is' : 'are'} 'unmapped', or ${finding.ids.length === 1 ? 'is' : 'are'} listed twice. Mark a declared functional area 'existing', or pick a new id, then re-submit.`;
    }
    case 'decisions_missing': {
      return `decisions must include everything record_decision captured — missing: ${finding.missing.join(', ')}. Re-submit with the full decision list.`;
    }
    case 'questions_unaccounted': {
      return `Every asked question must land in decisions (by questionId) or openQuestions — unaccounted: ${finding.unaccounted.join(', ')}. Record their answers or list them as open questions, then re-submit.`;
    }
    case 'rid_form': {
      return `Requirement ids must be 'R<n>' (R1, R2, …) — invalid: ${finding.bad.join(', ')}. Rename them to the canonical form, then re-submit.`;
    }
    case 'rid_duplicate': {
      return `Requirement ids must be unique — duplicated: ${finding.duplicated.join(', ')}. Give every requirement its own id, then re-submit.`;
    }
    case 'rid_reused': {
      return `Requirement id(s) ${finding.reused.join(', ')} were retired in an earlier submit and must never be reused. Keep persisting requirements on their existing ids and continue new ones from R${String(finding.highWater + 1)}, then re-submit.`;
    }
    case 'ac_prefix': {
      return `Acceptance criterion ids under ${finding.requirementId} must start with '${finding.requirementId}-AC' — invalid: ${finding.bad.join(', ')}. Fix the ids, then re-submit.`;
    }
    case 'ac_sparse': {
      return `Acceptance criterion ids under ${finding.requirementId} must be dense — ${finding.requirementId}-AC1, ${finding.requirementId}-AC2, … in order (got ${finding.ids.join(', ')}). Renumber them, then re-submit.`;
    }
    case 'ac_invariant_phrasing': {
      return `Invariant-shaped acceptance criteria must read as invariants (never/always phrasing) — rewrite ${finding.ids.join(', ')} as a rule that always holds (or mark them shape 'example'), then re-submit.`;
    }
    case 'lint': {
      return renderLintFinding(finding.finding);
    }
    case 'citation_missing': {
      return `Cited path(s) do not exist in the worktree: ${finding.citations.join(', ')}. A currentBehavior citation must name a file that exists today, as a bare path or path:line — no prose, no parentheses ('package.json', not 'package.json (license field)'). A file the change will CREATE belongs in proposedBehavior, which is not required to exist. Fix the citations, then re-submit.`;
    }
  }
}

function renderLintFinding(finding: LintFinding): string {
  switch (finding.code) {
    case 'vague_term': {
      return `${finding.requirementId} uses vague term(s): ${finding.terms.join(', ')}. Replace them with a measurable statement (what, how much, under what condition), then re-submit.`;
    }
    case 'compound': {
      return `${finding.requirementId} statement entry ${String(finding.entry)} is compound (two obligations joined, or a semicolon). One obligation per entry — make it two entries, then re-submit.`;
    }
    case 'title_not_label': {
      return `${finding.requirementId} title is not a label — a title is 3 to 8 words with no trailing period and no semicolon; the statement entries carry the sentences. Shorten it, then re-submit.`;
    }
    case 'unverifiable_performance': {
      return `${finding.requirementId} makes a performance claim with no number anywhere in the statement or its acceptance criteria. Add a concrete figure (e.g. a latency budget), then re-submit.`;
    }
  }
}

// The `area_unknown` text. The finding keeps every known id; the message
// names them all only while the map is small. A map at any depth knows
// hundreds (Rogo's central list: 287, former ids on top), and joining them all
// put several KB of a list the analyst already has into every bounce — so a
// bigger map names the known ids closest to what was written, by shared words
// (_plans/functional-areas/functional-area-hierarchy.md, 4.1).
const MAX_NAMED_IDS = 20;

function renderAreaUnknown(unknown: readonly string[], known: readonly string[]): string {
  const head = `Unknown functional area id(s): ${unknown.join(', ')}.`;
  if (known.length === 0) {
    return `${head} The code map defines no functional areas: use 'unmapped', then re-submit.`;
  }
  if (known.length <= MAX_NAMED_IDS) {
    return `${head} Use ids from the code map (${known.join(', ')}) or 'unmapped', then re-submit.`;
  }
  const closest = closestIds(unknown, known, MAX_NAMED_IDS);
  const hint =
    closest.length === 0 ? '' : ` (the closest to what you named: ${closest.join(', ')})`;
  return `${head} Use ids from the code map's functional areas${hint} or 'unmapped', then re-submit.`;
}

// Known ids sharing a word with an unknown one, the most shared first, the
// map's order among equals; at most `limit`. A word is a run of letters and
// digits of three or more; two words match when equal or, from five letters
// on, when they start alike ('invoice' / 'invoicing').
function closestIds(unknown: readonly string[], known: readonly string[], limit: number): string[] {
  const asked = unknown.map((id) => wordsOf(id));
  return known
    .map((id) => ({ id, score: closeness(wordsOf(id), asked) }))
    .filter(({ score }) => score > 0)
    .toSorted((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ id }) => id);
}

// How many of `words` match a word of the unknown id they share most with.
function closeness(words: readonly string[], asked: readonly (readonly string[])[]): number {
  let best = 0;
  for (const theirs of asked) {
    const shared = words.filter((word) => theirs.some((their) => wordsMatch(word, their)));
    best = Math.max(best, shared.length);
  }
  return best;
}

const FILLER_WORDS = new Set(['the', 'and', 'for', 'its', 'with']);

function wordsOf(id: string): string[] {
  return id
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 3 && !FILLER_WORDS.has(word));
}

function wordsMatch(a: string, b: string): boolean {
  if (a === b) return true;
  return a.length >= 5 && b.length >= 5 && a.slice(0, 5) === b.slice(0, 5);
}

// Same normalization the question judge uses (tools.ts) — kept local to
// avoid a tools↔gate import cycle.
function normalize(text: string): string {
  return text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, ' ')
    .trim();
}
