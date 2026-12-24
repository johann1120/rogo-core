// The revise scope rule (obligation-list-review-and-scoped-revision 3.4, decision 2): the next
// doer fixes what failed, on top of its previous work — it does not redesign. What a revise may
// change is bounded by its failed list; a change outside the bound needs a reason, and is then
// shown to the reviewer and re-owes the obligations citing it. Never refused for being outside:
// forced out-of-area changes are frequently correct (`containment.ts`). Refused when a part
// outside has no `fixes` row with a reason.
//
// Checkpoint N+1 is N plus edits, and each edit names the findings it fixes (verified-review-
// cycle 5.4): EVERY changed part — inside the bound too, and every one when no entry carries a
// bound — needs a `fixes` row naming the failed entries it fixes (`unnamed`, refused
// `revise_edit_without_fixes`). For a doer that submits edits (`apply`) only: one that
// resubmits whole is never asked for rows. An answer is no edit here — a disputed obligation's
// answer names its own entry — and neither is a change the judge drove (below).
//
// Keyed on the doer side of the `reviewProtocol` capability, never an activity type; active only
// when the gate context carries `revise` (`revise-base.ts`). In `judgeGate` beside the ledger and
// protocol rules, so the submit tool and the engine judge alike.
//
//   changed    the adapter's `whatChanged(base, merged)` parts; for a doer whose work is a tree
//              (`writesWorktree`), also every path the tree changed against the base's delivered
//              tree (`reviseWork.treeChanges` — read at submit, never the self-reported
//              `fileChanges` alone: an unreported edit, a deletion and a rename are all caught),
//              less what a merge from origin brought in between the deliveries (`withoutMergedIn`),
//              outside generated exports (the delivery snapshot's verified exclusions and CR
//              folders); authored governance remains work;
//              and each obligation answer that changed (`answer <documentId>#<n>`, a row's own
//              fields as `answer <documentId>`) — only failed answers may change (3.3).
//   permitted  the parts each failed entry names: a reviewer's or a person's anchor through the
//              adapter's `partsAt` (a design section → the fields it renders, a plan anchor → the
//              part, `file:line` → the file), the locator of the doer's own base answer to a
//              disputed obligation, a verifier's `files`; and the disputed obligations' answers —
//              `failedBoundsOf` (`revise-run.ts`), the one reading the revise prompt shares.
//   exempt     the protocol fields (`replies`, `weakestPoints`, `answers`, `readyCheck`,
//              `judgeReply`), the server-filled fields (`derivedRequirements`, `mustCoverEcho`),
//              generic container fields; a fix the judge drove — an answer the
//              independent judge called in this run, or the work its answers cite; and an answer
//              whose locator names a changed part (its line moved with the edit).
//
// A person's delivery (`submittedBy: 'person'` — a `result.json` committed by hand) is never
// refused: its parts outside are recorded and shown as any other, with no reason of its own.
//
// Without a bound — no failed entry carries a target, an anchor that names a part, an answer
// locator or a file: a round whose rejection named nothing to fix in place — nothing is outside,
// and nothing is stamped; each edit still names the entries it fixes.
//
// "Citing" a part: an answer of this doer — on its base delivery or its revision — whose locator
// names it, read through the same `partsAt` (`src/a.ts:14 — x` cites `src/a.ts`;
// `design.md#Approach` cites `approach` and every `narrative *` sub-part).

import type { DocumentConformance, ReviseFixesRow } from '@rogo/api-schemas';
import { andMore, isRecord } from '@rogo/api-schemas/primitives';
import type { ObligationGateContext } from '../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import { doerLedgerOf } from '../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import { getLogger } from '../../../logger.js';
import type { PathBlobChange, TreeChange } from '../../../shared/core/ports/GitService.port.js';
import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import { isReviewableChange } from '../domain/worktree-path-policy.js';
import type { GateFinding } from '../structured-contract/gate-findings.js';
import type { ValidationRecord } from '../structured-contract/validation-record.js';
import { isProblemCall } from '../structured-contract/validation-record.js';
import type { DoerProtocolAdapter, ReviewProtocolAdapter } from './adapter.js';
import { partMatches } from './adapter.js';
import { failedEntryIds } from './failed-list.js';
import { validFindingOrigin } from './finding-projection.js';
import { responseFindings } from './finding-response-rule.js';
import type { ReviseBase, ReviseWork } from './revise-base.js';
import { reviseOf, reviseWorkOf } from './revise-base.js';
import type { ReviseDirection } from './revise-direction.js';
import { failedBoundsOf } from './revise-run.js';

export const REVISE_OUT_OF_BOUNDS = 'revise_out_of_bounds';
export const REVISE_EDIT_WITHOUT_FIXES = 'revise_edit_without_fixes';

// The output key the accepted out-of-bounds parts are stamped under on the doer's record.
export const OUT_OF_BOUNDS_KEY = 'outOfBounds';

// A part changed outside the failed list's bound, with the doer's reason — and the obligations of
// its list whose answers cite the part, owed again by its reviewer.
export interface OutOfBoundsPart {
  part: string;
  entries: string[];
  reason: string;
  reowes: string[];
}

// The slice of a contract the rule reads.
export interface ReviseScopeContract<TPayload, TGateCtx> {
  reviewProtocol?: ReviewProtocolAdapter<TPayload, TGateCtx>;
  // `AnswersObligations`' two readers (`structured-contract/obligations.ts`, which imports this).
  answersObligations?: {
    answersOf(payload: TPayload): readonly DocumentConformance[];
    contextOf(ctx: TGateCtx): ObligationGateContext;
  };
  writesWorktree?: boolean;
}

// Fields a doer's payload carries that are the protocol's, or the server's — never a part the
// failed list bounds. `documentConformance` is judged answer by answer instead.
const EXEMPT_PARTS = new Set([
  'replies',
  'weakestPoints',
  'answers',
  'readyCheck',
  'judgeReply',
  'derivedRequirements',
  'mustCoverEcho',
  'steps',
  'fixes',
  'responses',
  'responseBase',
  'documentConformance',
]);

const ANSWER_PREFIX = 'answer ';
// A blocked planned step's bound (`plannedStepParts`): its status, reported in `steps`.
const STEP_PREFIX = 'step ';
// What an out-of-bounds part a person changed without a `fixes` row is recorded with.
export const PERSON_REASON = 'changed by a person, with no reason given';
// What a part a tree-read doer changed outside the cited locations is recorded with.
export const TREE_REASON = 'changed in the work tree as part of this revision';
// The most parts one refusal names before it says how many more.
const MAX_NAMED = 25;

/** The scope of one revise submit; null when the rule is off for it. */
export interface ReviseScope {
  entryIds: string[];
  // False when no failed entry carries a bound: nothing is outside, and nothing is stamped.
  bounded: boolean;
  permitted: string[];
  outside: string[];
  accepted: OutOfBoundsPart[];
  unjustified: string[];
  // The changed parts that need a `fixes` row naming the entries they fix (5.4) and have none:
  // inside the bound, or any changed part when there is none. The ones outside are `unjustified`.
  unnamed: string[];
  // `fixes` rows naming no failed entry of this list, or with no reason.
  badRows: ReviseFixesRow[];
}

/**
 * The scope of a revise submit: its changed parts against what the failed list permits, and the
 * `fixes` row each one is named in. Null when the rule is off — no revise or no doer adapter.
 */
export function reviseScopeOf<TPayload, TGateCtx>(
  contract: ReviseScopeContract<TPayload, TGateCtx>,
  payload: TPayload,
  ctx: TGateCtx,
): ReviseScope | null {
  const adapter = contract.reviewProtocol;
  if (adapter?.side !== 'doer') return null;
  const revise = reviseOf(ctx);
  if (revise === undefined || revise.failedList.length === 0) return null;
  const base = revise.basePayload as TPayload;
  const answersOf = (of: TPayload): readonly DocumentConformance[] =>
    contract.answersObligations?.answersOf(of) ?? [];
  const baseAnswers = answersOf(base);
  const nextAnswers = answersOf(payload);
  const bound = failedBoundsOf(adapter, revise.failedList, base, baseAnswers);
  const bounded = bound.work.length > 0;

  const work = reviseWorkOf(ctx);
  const changedWork = changedWorkOf(adapter, contract, revise, work, base, payload);
  const judged = new Set(work?.judgeCalled);
  const cites = citations(adapter, base, payload, baseAnswers, nextAnswers);
  // Work the judge's calls drove: the parts its called answers cite.
  const judgeDriven = [...judged].flatMap((id) => cites.byObligation.get(id) ?? []);
  const workOutside = bounded
    ? changedWork.filter(
        (part) => !partMatches(part, bound.work) && !partMatches(part, judgeDriven),
      )
    : [];
  // Every other changed part — inside the bound, or any part when there is none — still names
  // the entries it fixes (5.4), where the doer submits edits. A planned step's status (`step
  // <id>`) is reported in `steps`, never edited: it names nothing.
  const fromTree = adapter.workFromTree === true;
  const workInside =
    adapter.apply === undefined || fromTree
      ? []
      : changedWork.filter(
          (part) =>
            !workOutside.includes(part) &&
            !partMatches(part, judgeDriven) &&
            !part.startsWith(STEP_PREFIX),
        );
  // A row's own fields (`answer <documentId>`) may change with any of its failed or judged items.
  const freeDocuments = new Set([...bound.obligations, ...judged].map((id) => documentOf(id)));
  const answerOutside = (bounded ? changedAnswersOf(baseAnswers, nextAnswers) : []).filter((id) => {
    if (bound.obligations.has(id) || judged.has(id)) return false;
    if (!id.includes('#') && freeDocuments.has(id)) return false;
    // Its locator moved with a changed part.
    return !(cites.byObligation.get(id) ?? []).some((pattern) =>
      changedWork.some((part) => partMatches(part, [pattern])),
    );
  });
  const outside = [...workOutside, ...answerOutside.map((id) => `${ANSWER_PREFIX}${id}`)];

  const entryIds = failedEntryIds(revise.failedList);
  const ledgerIds = ledgerIdsOf(contract, ctx);
  const named = namedInRows({
    outside,
    inside: workInside,
    rows: fixesOf(payload),
    known: new Set(entryIds),
    byPerson: submittedByPerson(contract, ctx),
    fromTree,
    reowes: (part) => reowedBy(part, cites.byObligation, ledgerIds),
  });
  return {
    entryIds,
    bounded,
    permitted: [...bound.work, ...[...bound.obligations].map((id) => `${ANSWER_PREFIX}${id}`)],
    outside,
    ...named,
  };
}

interface RowsInput {
  // The changed parts outside the bound, and the other changed parts that name their entries.
  outside: readonly string[];
  inside: readonly string[];
  rows: readonly ReviseFixesRow[];
  // This list's entry ids.
  known: ReadonlySet<string>;
  byPerson: boolean;
  // The doer's work is read from the tree: a changed part needs no row.
  fromTree: boolean;
  reowes(part: string): string[];
}

// Each changed part against the `fixes` rows naming it: a part outside with a good row is
// accepted (a person's with none too, with no reason of its own), with none unjustified; a part
// inside with none is unnamed (never a person's). A good row has a reason and names only — and at
// least one of — this list's entry ids.
function namedInRows(
  input: RowsInput,
): Pick<ReviseScope, 'accepted' | 'unjustified' | 'unnamed' | 'badRows'> {
  const badRows = new Set<ReviseFixesRow>();
  const judged = (parts: readonly string[]) =>
    parts.map((part) => {
      const rows = input.rows.filter((row) => partMatches(part, [row.part]));
      const row = rows.find((candidate) => goodRowOf(candidate, input.known));
      if (row === undefined) for (const bad of rows) badRows.add(bad);
      return { part, row };
    });
  const outside = judged(input.outside);
  // A person is not refused (as the ledger holds only an agent to its verdict rules): the part is
  // shown to the reviewer all the same, and re-owes what cites it.
  const unowned = input.byPerson || input.fromTree;
  const accepted = outside.flatMap(({ part, row }): OutOfBoundsPart[] =>
    row === undefined && !unowned
      ? []
      : [
          {
            part,
            entries: row === undefined ? [] : [...row.entries],
            reason: row === undefined ? noRowReason(input) : row.reason.trim(),
            reowes: input.reowes(part),
          },
        ],
  );
  const unjustified = unowned
    ? []
    : outside.filter(({ row }) => row === undefined).map(({ part }) => part);
  const unnamed = unowned
    ? []
    : judged(input.inside)
        .filter(({ row }) => row === undefined)
        .map(({ part }) => part);
  return { accepted, unjustified, unnamed, badRows: [...badRows] };
}

function noRowReason(input: Pick<RowsInput, 'byPerson'>): string {
  return input.byPerson ? PERSON_REASON : TREE_REASON;
}

function revisionAnswerFindings<P, C>(
  contract: ReviseScopeContract<P, C>,
  payload: P,
  ctx: C,
): GateFinding[] {
  const adapter = contract.reviewProtocol;
  const revise = reviseOf(ctx);
  if (adapter?.side !== 'doer' || revise === undefined) return [];
  if (adapter.contextOf(ctx)?.findingProtocol !== 2) {
    return isRecord(payload) && ('responses' in payload || 'responseBase' in payload)
      ? [
          {
            code: 'invalid_finding_response',
            reason: 'The current gate does not accept finding responses.',
          },
        ]
      : [];
  }
  const changed = changedWorkOf(
    adapter,
    contract,
    revise,
    reviseWorkOf(ctx),
    revise.basePayload as P,
    payload,
  );
  const work = reviseWorkOf(ctx);
  return responseFindings(
    revise,
    payload,
    changed,
    fixesOf(payload),
    adapter.workFromTree === true
      ? { read: contract.writesWorktree !== true || Array.isArray(work?.treeChanges) }
      : undefined,
  );
}

function goodRowOf(row: ReviseFixesRow, known: ReadonlySet<string>): boolean {
  return (
    row.reason.trim() !== '' &&
    row.entries.length > 0 &&
    row.entries.every((entry) => known.has(entry))
  );
}

/**
 * The rule's findings on a submission: one refusal naming every unjustified part outside the
 * bound, one naming every changed part no `fixes` row names an entry for, or none.
 */
export function reviseScopeFindings<TPayload, TGateCtx>(
  contract: ReviseScopeContract<TPayload, TGateCtx>,
  payload: TPayload,
  ctx: TGateCtx,
): GateFinding[] {
  const scope = reviseScopeOf(contract, payload, ctx);
  if (scope === null) return [];
  const findings = revisionAnswerFindings(contract, payload, ctx);
  const handed = reviseOf(ctx)?.failedList ?? [];
  if (handed.some((entry) => entry.source === 'reviewer' && entry.origin?.protocol === 2)) {
    const known = new Set(scope.entryIds);
    const invalid = handed.some(
      (entry) =>
        entry.source === 'reviewer' && entry.origin !== undefined && !validFindingOrigin(entry),
    );
    if (
      invalid ||
      known.size !== scope.entryIds.length ||
      fixesOf(payload).some(
        (row) => !goodRowOf(row, known) || new Set(row.entries).size !== row.entries.length,
      )
    )
      findings.push({
        code: 'invalid_finding_reference',
        reason: 'Each fixes row must name distinct, valid ids from this delivery’s failed list.',
      });
  }
  if (scope.unjustified.length > 0) {
    const obligationIds = scope.unjustified
      .filter((part) => part.startsWith(ANSWER_PREFIX))
      .map((part) => part.slice(ANSWER_PREFIX.length))
      .filter((id) => id.includes('#'));
    findings.push({
      code: REVISE_OUT_OF_BOUNDS,
      reason: renderRefusal(scope, directionOf(contract)),
      ...(obligationIds.length > 0 && { obligationIds }),
    });
  }
  if (scope.unnamed.length > 0) {
    findings.push({
      code: REVISE_EDIT_WITHOUT_FIXES,
      reason: renderUnnamedRefusal(scope, directionOf(contract)),
    });
  }
  return findings;
}

/**
 * The out-of-bounds parts a revise delivery is stamped with (`outOfBounds`) — each marked changed,
 * for its reviewer to review (5.4) — or null when the rule is off for it or no entry carries a
 * bound. `[]`: a revise that stayed inside its bound.
 */
export function outOfBoundsOf<TPayload, TGateCtx>(
  contract: ReviseScopeContract<TPayload, TGateCtx>,
  payload: TPayload,
  ctx: TGateCtx,
): OutOfBoundsPart[] | null {
  const scope = reviseScopeOf(contract, payload, ctx);
  return scope?.bounded === true ? scope.accepted : null;
}

// Items as code spans, at most `MAX_NAMED` of them, then `… and N more`.
function named(items: readonly string[]): string {
  return andMore(
    items.map((item) => `\`${item}\``),
    MAX_NAMED,
  ).join(', ');
}

// The doer's declared revise direction; undefined when the failed list bounds its fix.
function directionOf<TPayload, TGateCtx>(
  contract: ReviseScopeContract<TPayload, TGateCtx>,
): ReviseDirection | undefined {
  const adapter = contract.reviewProtocol;
  return adapter?.side === 'doer' ? adapter.reviseDirection : undefined;
}

function renderRefusal(scope: ReviseScope, direction?: ReviseDirection): string {
  if (direction !== undefined) {
    return [
      `This revision changes ${named(scope.unjustified)}, which the failed entries do not cite (${named(scope.permitted)}), with no \`fixes\` row.`,
      `${direction.citedLocations} A change that is part of a fix stays: add a \`fixes\` row for it — \`{ part, entries: [<failed entry ids>], reason }\` — saying which entries it fixes and why. It is shown to your reviewer, and the obligations citing it are owed again. Take back only a change that is not part of any fix.`,
      `The failed entry ids: ${named(scope.entryIds)}.`,
      ...badRowsLine(scope, scope.unjustified),
    ].join('\n');
  }
  return [
    `This revision changes ${named(scope.unjustified)}, outside what the failed list lets it change (${named(scope.permitted)}).`,
    'Fix the failed entries on top of your previous work; do not redesign. Take each of those changes back — or, where it had to change to fix a failed entry, add a `fixes` row for it: `{ part, entries: [<failed entry ids>], reason }`, saying which entries it fixes and why. A part changed with a reason is shown to your reviewer, and the obligations citing it are owed again.',
    `The failed entry ids: ${named(scope.entryIds)}.`,
    ...badRowsLine(scope, scope.unjustified),
  ].join('\n');
}

function renderUnnamedRefusal(scope: ReviseScope, direction?: ReviseDirection): string {
  return [
    `This revision changes ${named(scope.unnamed)} with no \`fixes\` row naming the failed entries each change fixes.`,
    direction === undefined
      ? 'Every part you change names the failed entries it fixes: add a `fixes` row for each — `{ part, entries: [<failed entry ids>], reason }` — or take the change back.'
      : 'Every part you change names the failed entries it fixes: add a `fixes` row for each — `{ part, entries: [<failed entry ids>], reason }`. Take back only a change that is not part of any fix.',
    `The failed entry ids: ${named(scope.entryIds)}.`,
    ...badRowsLine(scope, scope.unnamed),
  ].join('\n');
}

// The rows that did not count for the parts a refusal names.
function badRowsLine(scope: ReviseScope, parts: readonly string[]): string[] {
  const bad = scope.badRows.filter((row) => parts.some((part) => partMatches(part, [row.part])));
  return bad.length === 0
    ? []
    : [
        `These \`fixes\` rows do not count — each needs a reason and names only the ids above: ${named(bad.map((row) => row.part))}.`,
      ];
}

// ── what changed ─────────────────────────────────────────────────────────────

function changedWorkOf<TPayload, TGateCtx>(
  adapter: DoerProtocolAdapter<TPayload, TGateCtx>,
  contract: ReviseScopeContract<TPayload, TGateCtx>,
  revise: ReviseBase,
  work: ReviseWork | undefined,
  base: TPayload,
  next: TPayload,
): string[] {
  const parts = adapter.whatChanged(base, next).filter((part) => !EXEMPT_PARTS.has(part));
  const tree =
    contract.writesWorktree === true && revise.baseTree != null ? (work?.treeChanges ?? []) : [];
  // The delivery snapshots already omit proven exports. Authored governance and unproven
  // decision edits remain work, even when the report omits them. Only the reserved CR export
  // namespace is filtered here; `_rogo` itself grants no exemption.
  const paths = tree
    .flatMap((change) => (change.from === undefined ? [change.path] : [change.path, change.from]))
    .filter((file) => isReviewableChange(file));
  return [...new Set([...parts, ...paths])];
}

// Each answered obligation (and each row's own fields, by document) whose answer changed. A
// `judgeReply` alone is not a change of the answer.
function changedAnswersOf(
  base: readonly DocumentConformance[],
  next: readonly DocumentConformance[],
): string[] {
  const before = answerKeys(base);
  const after = answerKeys(next);
  const changed = [...after].filter(([key, json]) => before.get(key) !== json).map(([key]) => key);
  const removed = [...before.keys()].filter((key) => !after.has(key));
  return [...changed, ...removed];
}

function answerKeys(rows: readonly DocumentConformance[]): Map<string, string> {
  const keys = new Map<string, string>();
  for (const row of rows) {
    const { items, ...own } = row;
    keys.set(row.documentId, JSON.stringify(own));
    for (const item of items ?? []) {
      keys.set(`${row.documentId}#${String(item.n)}`, JSON.stringify(item, withoutJudgeReply));
    }
  }
  return keys;
}

function withoutJudgeReply(key: string, value: unknown): unknown {
  return key === 'judgeReply' ? undefined : value;
}

function documentOf(id: string): string {
  const hash = id.lastIndexOf('#');
  return hash === -1 ? id : id.slice(0, hash);
}

// ── citing ───────────────────────────────────────────────────────────────────

// The parts each answer of this doer cites, base and revision together: by obligation id (an
// item) and by document id (a row's own locator).
function citations<TPayload, TGateCtx>(
  adapter: DoerProtocolAdapter<TPayload, TGateCtx>,
  base: TPayload,
  next: TPayload,
  baseAnswers: readonly DocumentConformance[],
  nextAnswers: readonly DocumentConformance[],
): { byObligation: Map<string, string[]> } {
  const byObligation = new Map<string, string[]>();
  const add = (key: string, locator: string | undefined, payload: TPayload): void => {
    if (locator === undefined || locator.trim() === '') return;
    const parts = adapter.partsAt?.(locator, payload) ?? [];
    if (parts.length === 0) return;
    byObligation.set(key, [...new Set([...(byObligation.get(key) ?? []), ...parts])]);
  };
  for (const [answers, payload] of [
    [baseAnswers, base],
    [nextAnswers, next],
  ] as const) {
    for (const row of answers) {
      add(row.documentId, row.locator, payload);
      for (const item of row.items ?? []) {
        add(`${row.documentId}#${String(item.n)}`, item.locator, payload);
      }
    }
  }
  return { byObligation };
}

// The obligations a changed part re-owes: those whose answer cites it, a row's citation standing
// for every obligation of its document on the list; an answer part re-owes its own obligation.
function reowedBy(
  part: string,
  byObligation: ReadonlyMap<string, readonly string[]>,
  ledgerIds: readonly string[],
): string[] {
  if (part.startsWith(ANSWER_PREFIX)) {
    const id = part.slice(ANSWER_PREFIX.length);
    return id.includes('#') ? [id] : ledgerIds.filter((ledgerId) => documentOf(ledgerId) === id);
  }
  const ids = [...byObligation]
    .filter(([, patterns]) => partMatches(part, patterns))
    .flatMap(([key]) =>
      key.includes('#') ? [key] : ledgerIds.filter((ledgerId) => documentOf(ledgerId) === key),
    );
  return [...new Set(ids)].toSorted((a, b) => a.localeCompare(b));
}

function submittedByPerson<TPayload, TGateCtx>(
  contract: ReviseScopeContract<TPayload, TGateCtx>,
  ctx: TGateCtx,
): boolean {
  try {
    return contract.answersObligations?.contextOf(ctx).submittedBy === 'person';
  } catch (error) {
    // Read as not a person's: their out-of-scope parts are then held to the rows' reasons.
    warnContextUnread(contract, 'submitted_by', error);
    return false;
  }
}

function ledgerIdsOf<TPayload, TGateCtx>(
  contract: ReviseScopeContract<TPayload, TGateCtx>,
  ctx: TGateCtx,
): string[] {
  try {
    const answers = contract.answersObligations?.contextOf(ctx).answers;
    const ledger = answers === undefined ? null : doerLedgerOf(answers);
    return (ledger?.obligations ?? []).map((obligation) => obligation.id);
  } catch (error) {
    // No ledger ids: no changed part re-owes an obligation of the list.
    warnContextUnread(contract, 'ledger', error);
    return [];
  }
}

function warnContextUnread<TPayload, TGateCtx>(
  contract: ReviseScopeContract<TPayload, TGateCtx>,
  part: 'submitted_by' | 'ledger',
  error: unknown,
): void {
  getLogger().warn(
    { contractId: (contract as { id?: string }).id, part, err: error },
    'revise_scope.context_unread',
  );
}

// The submission's `fixes` rows, read structurally: the merged payload carries the envelope's.
function fixesOf(payload: unknown): ReviseFixesRow[] {
  if (typeof payload !== 'object' || payload === null) return [];
  const raw = Object.getOwnPropertyDescriptor(payload, 'fixes')?.value as unknown;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((row: unknown): ReviseFixesRow[] => {
    if (typeof row !== 'object' || row === null) return [];
    const fields = row as Record<string, unknown>;
    const part = fields['part'];
    if (typeof part !== 'string' || part.trim() === '') return [];
    const entries = Array.isArray(fields['entries'])
      ? fields['entries'].filter((entry): entry is string => typeof entry === 'string')
      : [];
    const reason = typeof fields['reason'] === 'string' ? fields['reason'] : '';
    return [{ part: part.trim(), entries, reason }];
  });
}

// ── what the submit gate reads (async) ───────────────────────────────────────

export interface ReviseWorkInput {
  // The run's worktree: the tree is snapshotted and diffed there. Absent: not read.
  worktreeRoot?: string;
  // The run's validation record: the judge's calls in this run. Absent: none known.
  validationRecord?: ValidationRecord;
}

/**
 * The gate context with what a revise submit brings (`reviseWork`): the work tree's changes
 * against the base's delivered tree — for a doer whose work is a tree, through the git port —
 * and the obligations the judge called in this run (calls carried from the base's record are not
 * this run's). The context unchanged when it is not a revise. What cannot be read is left
 * unread (a failed diff is `treeChanges: null`), never a denial.
 */
export async function withReviseWork<TPayload, TGateCtx>(
  contract: ReviseScopeContract<TPayload, TGateCtx> & { id?: string },
  ctx: TGateCtx,
  input: ReviseWorkInput,
): Promise<TGateCtx> {
  if (contract.reviewProtocol?.side !== 'doer') return ctx;
  const revise = reviseOf(ctx);
  if (revise === undefined) return ctx;
  const treeChanges = await treeChangesOf(contract, revise, input.worktreeRoot);
  const judgeCalled = judgeCalledOf(input.validationRecord, revise.baseValidationRecord);
  const work: ReviseWork = {
    ...(treeChanges !== undefined && { treeChanges }),
    ...(judgeCalled.length > 0 && { judgeCalled }),
  };
  return { ...(ctx as object), reviseWork: work } as TGateCtx;
}

async function treeChangesOf<TPayload, TGateCtx>(
  contract: ReviseScopeContract<TPayload, TGateCtx> & { id?: string },
  revise: ReviseBase,
  worktreeRoot: string | undefined,
): Promise<readonly TreeChange[] | null | undefined> {
  if (contract.writesWorktree !== true || revise.baseTree == null || worktreeRoot === undefined) {
    return undefined;
  }
  try {
    const git = getGitService();
    // Without the delivery-only paths, as the base's delivered tree was taken (4.3).
    const now = await git.snapshotWorkingTree(
      worktreeRoot,
      revise.treeExclude === undefined ? undefined : { exclude: revise.treeExclude },
    );
    const changes = await git.diffTrees(worktreeRoot, revise.baseTree, now);
    return await withoutMergedIn(contract, worktreeRoot, revise.baseTree, now, changes);
  } catch (error) {
    getLogger().warn(
      { contractId: contract.id, err: error },
      `${contract.id ?? 'contract'}: the revise tree diff failed — the work's changes are not checked`,
    );
    return null;
  }
}

// How far back the branch line is read for merges from origin.
const MERGES_READ = 20;

// A base brought in between two deliveries — the base branch merged into the CR branch, by a
// person or by the doer — changes every path the base changed, and none of that is the doer's
// work. A path whose change since the base delivery is exactly what a merge from origin did to it
// (from what the merge's first parent had, to what the merge left) is the merge's, and left out.
// A path changed again after the merge, or the doer's earlier work taken back, still counts. A
// merge whose merged-in side origin does not have is the worktree's own work: never left out.
// When the merges cannot be read every change is kept, as before.
export async function withoutMergedIn(
  contract: { id?: string },
  worktreeRoot: string,
  baseTree: string,
  now: string,
  changes: readonly TreeChange[],
): Promise<readonly TreeChange[]> {
  if (changes.length === 0) return changes;
  try {
    const git = getGitService();
    const merges = await git.originMerges(worktreeRoot, MERGES_READ);
    if (merges.length === 0) return changes;
    const own = await git.diffTreeBlobs(worktreeRoot, baseTree, now);
    const merged = await Promise.all(
      merges.map((merge) => git.diffTreeBlobs(worktreeRoot, merge.firstParent, merge.sha)),
    );
    const fromBase = mergedInPaths(own, merged.flat());
    const kept = changes.filter((change) =>
      [change.path, ...(change.from === undefined ? [] : [change.from])].some(
        (file) => !fromBase.has(file),
      ),
    );
    if (kept.length < changes.length) {
      getLogger().info(
        {
          contractId: contract.id,
          merges: merges.map((merge) => merge.sha),
          mergedIn: changes.length - kept.length,
          kept: kept.length,
        },
        'revise_scope.merged_in_left_out',
      );
    }
    return kept;
  } catch (error) {
    getLogger().warn(
      { contractId: contract.id, err: error },
      `${contract.id ?? 'contract'}: the merges from origin could not be read — every change since the base delivery counts`,
    );
    return changes;
  }
}

// The paths whose change (`own`) is exactly one a merge made (`merged`): same before, same after.
function mergedInPaths(
  own: readonly PathBlobChange[],
  merged: readonly PathBlobChange[],
): Set<string> {
  const key = (change: PathBlobChange): string =>
    `${change.path}\u0000${change.before ?? ''}\u0000${change.after ?? ''}`;
  const made = new Set(merged.map((change) => key(change)));
  return new Set(own.filter((change) => made.has(key(change))).map((change) => change.path));
}

// Obligations the judge called `contradicts` / `unsupported` in this run — an entry also on the
// base's record (the carry seeds it, 3.3) is the base run's call, not this one's.
function judgeCalledOf(record: ValidationRecord | undefined, base: unknown): string[] {
  if (record === undefined) return [];
  const carried = new Set(baseCallKeys(base));
  const ids = record.judge.results
    .filter((entry) => isProblemCall(entry) && !carried.has(callKey(entry)))
    .map((entry) => entry.obligationId);
  return [...new Set(ids)];
}

function baseCallKeys(base: unknown): string[] {
  if (typeof base !== 'object' || base === null) return [];
  const judge = (base as { judge?: { results?: unknown } }).judge;
  const results = judge?.results;
  if (!Array.isArray(results)) return [];
  return results.flatMap((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const fields = entry as Record<string, unknown>;
    return typeof fields['obligationId'] === 'string' && typeof fields['at'] === 'string'
      ? [callKey({ obligationId: fields['obligationId'], at: fields['at'] })]
      : [];
  });
}

function callKey(entry: { obligationId: string; at: string }): string {
  return `${entry.obligationId}\u0000${entry.at}`;
}
