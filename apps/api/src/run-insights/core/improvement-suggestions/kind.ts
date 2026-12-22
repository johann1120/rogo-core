// `improvement_suggestions@1` (_plans/tech-debt-from-retros/top-improvements-tool.md, 5.1, 5.3;
// arch.improvement-suggestions): the top N things to improve, chosen from a candidate set of open
// retrospective findings. It reads Rogo's running source (no target checkout), the records of the
// candidates' latest runs, and its context tools — open work, change requests in flight, commits
// since a candidate was last seen, past suggestions. It cites the record only. Its own check holds
// every group key to the candidate set, and every work item, change request and commit an
// exclusion names to what is there; a reference it could not read is not checked.

import { isTerminalCrStatus } from '@rogo/api-schemas';
import { z } from 'zod';

import type { GateFinding } from '../../../change-requests/core/structured-contract/index.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import { type AnalysisKind, citationSchema, ROGO_CODE } from '../run-analysis/kinds/kind.js';
import type { RecordToolId } from '../run-analysis/model/record-tools.js';
import { isRogoTarget } from './candidates.js';
import {
  type Candidate,
  type CandidateSet,
  EXCLUSION_REASONS,
  IMPROVEMENT_SUGGESTIONS_KIND,
} from './domain.js';
import { getImprovementReads, type ImprovementReads } from './reads.js';

const ROGO = Viewer.rogo('run insights read the runs they analyse');

// The context tool set this kind mounts (registered beside it, `context-tools.ts`).
export const IMPROVEMENT_CONTEXT_TOOLS = 'improvement-context';

// The record reads of the records it is given: none of the cross-run searches.
const RECORD_TOOLS: readonly RecordToolId[] = [
  'run_overview',
  'run_timeline',
  'run_attempt',
  'run_transcript',
  'run_search',
  'run_diff',
  'run_events',
  'run_findings',
  'run_parts',
  'run_rework',
];

const OPEN_WORK = new Set(['todo', 'in_progress']);
// The commits a check reads after a candidate was last seen, at most.
const CHECK_LOG_LIMIT = 500;
// A commit reference: an abbreviated or full SHA.
const SHA_REF = /^[0-9a-f]{7,40}$/i;
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

const shape = {
  top: z
    .array(
      z
        .object({
          rank: z.number().int().min(1).max(10),
          title: z.string().min(1).max(200),
          // Why this is worth doing now: the recurrence, what it cost, and — uncited — what Rogo's
          // current code says about it.
          why: z.string().min(1).max(4000),
          groupKeys: z.array(z.string().min(1)).min(1).max(10),
          suggestedChange: z.string().min(1).max(4000),
          confidence: z.enum(['high', 'medium', 'low']),
        })
        .strict(),
    )
    .max(10),
  excluded: z
    .array(
      z
        .object({
          groupKey: z.string().min(1),
          reason: z.enum(EXCLUSION_REASONS),
          // A work item's number (`TD-12`), a change request's (`CR-51`) or a commit's SHA.
          ref: z.string().min(1).max(200),
          note: z.string().max(1000),
        })
        .strict(),
    )
    .max(60),
  citations: z.array(citationSchema).max(50),
};
const schema = z.object(shape).strict();
export type ImprovementSuggestionsPayload = z.infer<typeof schema>;
export type Exclusion = ImprovementSuggestionsPayload['excluded'][number];

// Where a candidate's commits since it was last seen are read: its own repository from its
// target head, or Rogo's from the newest build it ran on; null when there is none to read.
export interface CommitSource {
  repositoryId: string;
  fromSha: string;
}

export function commitSourceOf(
  candidate: Pick<Candidate, 'target' | 'repositoryId' | 'lastTargetSha' | 'lastRogoShas'>,
  rogoRepositoryId: string | null,
): CommitSource | null {
  if (isRogoTarget(candidate.target)) {
    const newest = candidate.lastRogoShas.at(-1);
    return rogoRepositoryId === null || newest === undefined
      ? null
      : { repositoryId: rogoRepositoryId, fromSha: newest };
  }
  return candidate.repositoryId === null || candidate.lastTargetSha === null
    ? null
    : { repositoryId: candidate.repositoryId, fromSha: candidate.lastTargetSha };
}

// Where a candidate's open work and change requests are looked for: its own customer and
// repository, or Rogo's for a `rogo_*` one; null when Rogo's is not registered here.
export function workScopeOf(
  candidate: Pick<Candidate, 'target' | 'customerId' | 'repositoryId'>,
  rogo: { repositoryId: string; customerId: string } | null,
): { customerId: string; repositoryId: string } | null {
  if (isRogoTarget(candidate.target)) return rogo;
  return candidate.customerId === null || candidate.repositoryId === null
    ? null
    : { customerId: candidate.customerId, repositoryId: candidate.repositoryId };
}

// The first message's primer: the candidate set, each candidate with where its work and its commits
// are looked for.
export function primerOf(
  set: CandidateSet,
  n: number,
  rogo: { repositoryId: string; customerId: string } | null,
): string {
  const candidates = set.given.map((candidate) => ({
    ...candidate,
    work: workScopeOf(candidate, rogo),
    commits: commitSourceOf(candidate, rogo?.repositoryId ?? null),
  }));
  return [
    `Choose the top ${String(n)} improvements from these ${String(set.given.length)} candidates (${String(set.counted)} more were ranked lower and are not shown).`,
    rogo === null
      ? "Rogo's own repository is not registered here: a rogo_* candidate has no work, change requests or commits to look up (`work` and `commits` are null); say so where it matters."
      : `Rogo's own repository is ${rogo.repositoryId} (customer ${rogo.customerId}): a rogo_* candidate's work, change requests and commits are looked up there.`,
    '',
    'The candidates, as JSON:',
    JSON.stringify(candidates, null, 1),
  ].join('\n');
}

// ── the check (5.3) ──

// What one exclusion's reference was found to be; absent: not read.
export type RefFact =
  | { kind: 'work_item'; status: string | null }
  | { kind: 'cr'; status: string | null }
  | { kind: 'commit'; after: string[] };

export interface SuggestionCheckFacts {
  // The run's `n` and candidate keys; null when its row was not found.
  n: number | null;
  candidates: ReadonlySet<string> | null;
  // By the exclusion's index.
  refs: ReadonlyMap<number, RefFact>;
}

function finding(code: string, reason: string): GateFinding {
  return { code, reason };
}

function refProblem(exclusion: Exclusion, at: number, fact: RefFact): GateFinding | null {
  const where = `excluded[${String(at)}] (${exclusion.groupKey})`;
  if (fact.kind === 'work_item') {
    if (fact.status === null) {
      return finding(
        'work_item_unknown',
        `${where}: no work item ${exclusion.ref} where it is looked for`,
      );
    }
    return OPEN_WORK.has(fact.status)
      ? null
      : finding(
          'work_item_not_open',
          `${where}: work item ${exclusion.ref} is ${fact.status}, not open`,
        );
  }
  if (fact.kind === 'cr') {
    if (fact.status === null) {
      return finding(
        'cr_unknown',
        `${where}: no change request ${exclusion.ref} where it is looked for`,
      );
    }
    return isTerminalCrStatus(fact.status)
      ? finding(
          'cr_not_in_flight',
          `${where}: change request ${exclusion.ref} is ${fact.status}, not in flight`,
        )
      : null;
  }
  const ref = exclusion.ref.toLowerCase();
  return fact.after.some((sha) => sha.toLowerCase().startsWith(ref))
    ? null
    : finding(
        'commit_not_after_last_seen',
        `${where}: commit ${exclusion.ref} is not one made after the candidate was last seen`,
      );
}

// Every group key the answer names that is not one of the run's candidates.
function unknownKeys(
  payload: ImprovementSuggestionsPayload,
  known: ReadonlySet<string>,
): GateFinding[] {
  const top = payload.top.flatMap((item, at) =>
    item.groupKeys
      .filter((key) => !known.has(key))
      .map((key) =>
        finding(
          'group_key_unknown',
          `top[${String(at)}]: ${key} is not one of this run's candidates`,
        ),
      ),
  );
  const excluded = payload.excluded.flatMap((exclusion, at) =>
    known.has(exclusion.groupKey)
      ? []
      : [
          finding(
            'group_key_unknown',
            `excluded[${String(at)}]: ${exclusion.groupKey} is not one of this run's candidates`,
          ),
        ],
  );
  return [...top, ...excluded];
}

// Each exclusion of a key also in the top, and each whose reference was read and does not hold.
function exclusionProblems(
  payload: ImprovementSuggestionsPayload,
  refs: ReadonlyMap<number, RefFact>,
): GateFinding[] {
  const topKeys = new Set(payload.top.flatMap((item) => item.groupKeys));
  return payload.excluded.flatMap((exclusion, at) => {
    const both = topKeys.has(exclusion.groupKey)
      ? [
          finding(
            'key_in_top_and_excluded',
            `excluded[${String(at)}]: ${exclusion.groupKey} is also in top; it is one or the other`,
          ),
        ]
      : [];
    const fact = refs.get(at);
    const problem = fact === undefined ? null : refProblem(exclusion, at, fact);
    return problem === null ? both : [...both, problem];
  });
}

// The kind's judgement: pure, on the facts `prepareCheck` read.
export function checkSuggestions(
  payload: ImprovementSuggestionsPayload,
  facts: SuggestionCheckFacts | undefined,
): GateFinding[] {
  const known = facts?.candidates ?? null;
  const n = facts?.n ?? null;
  const overN =
    n !== null && payload.top.length > n
      ? [
          finding(
            'top_over_n',
            `top holds ${String(payload.top.length)} items; this run asks for at most ${String(n)}`,
          ),
        ]
      : [];
  return [
    ...(known === null ? [] : unknownKeys(payload, known)),
    ...overN,
    ...exclusionProblems(payload, facts?.refs ?? new Map()),
  ];
}

// What the check needs for this payload: the run's candidates and `n`, and each exclusion's
// reference read where its candidate's work or commits are. Reads, never judges: a reference it
// cannot read is left out ("not checked").
export async function prepareSuggestionCheck(
  reads: ImprovementReads,
  payload: ImprovementSuggestionsPayload,
  analysisId: string,
): Promise<SuggestionCheckFacts> {
  const run = analysisId === '' ? null : await reads.suggestions.byAnalysis(analysisId);
  if (run === null) return { n: null, candidates: null, refs: new Map() };
  const byKey = new Map(run.candidates.given.map((c) => [c.groupKey, c]));
  const rogo = await reads.rogoRepository();
  const refs = new Map<number, RefFact>();
  for (const [at, exclusion] of payload.excluded.entries()) {
    const candidate = byKey.get(exclusion.groupKey);
    if (candidate === undefined) continue;
    // silent-catch-ok: a reference that could not be read is not checked, never refused
    // (arch.improvement-suggestions #7); the dry run says what it could not read.
    const fact = await refFactOf(reads, candidate, exclusion, rogo).catch(() => null);
    if (fact !== null) refs.set(at, fact);
  }
  return { n: run.params.n, candidates: new Set(byKey.keys()), refs };
}

async function refFactOf(
  reads: ImprovementReads,
  candidate: Candidate,
  exclusion: Exclusion,
  rogo: { repositoryId: string; customerId: string } | null,
): Promise<RefFact | null> {
  if (exclusion.reason === 'stopped_after_commit') {
    const source = commitSourceOf(candidate, rogo?.repositoryId ?? null);
    if (source === null || !SHA_REF.test(exclusion.ref)) return null;
    const after = await reads.log.log(source.repositoryId, {
      fromSha: source.fromSha,
      limit: CHECK_LOG_LIMIT,
    });
    return after === null ? null : { kind: 'commit', after: after.map((c) => c.sha) };
  }
  const scope = workScopeOf(candidate, rogo);
  if (scope === null) return null;
  if (exclusion.reason === 'covered_by_work_item') {
    const items = await reads.workItems.list(
      scope.customerId,
      { q: exclusion.ref, limit: 20 },
      ROGO,
    );
    const ref = exclusion.ref.toUpperCase();
    const item = items.find((i) => i.displayNumber.toUpperCase() === ref || i.id === exclusion.ref);
    return { kind: 'work_item', status: item?.status ?? null };
  }
  const found = UUID.test(exclusion.ref)
    ? await reads.crs.summaries([exclusion.ref], ROGO)
    : await reads.crs.search(
        { repositoryIds: [scope.repositoryId], q: exclusion.ref, limit: 20 },
        ROGO,
      );
  const ref = exclusion.ref.toUpperCase();
  const cr = found.find(
    (c) =>
      c.repositoryId === scope.repositoryId &&
      (c.id === exclusion.ref || c.displayNumber.toUpperCase() === ref),
  );
  return { kind: 'cr', status: cr?.status ?? null };
}

// ── the kind ──

export function improvementSuggestionsKind(
  reads: () => ImprovementReads = getImprovementReads,
): AnalysisKind<ImprovementSuggestionsPayload, SuggestionCheckFacts> {
  return {
    id: IMPROVEMENT_SUGGESTIONS_KIND,
    title: 'The top things to improve, from the retrospectives',
    instructions: [
      'Choose the top N improvements to Rogo and the repositories it governs from the candidates in the first message: groups of open retrospective findings, each with its recurrence, severity, the records of its latest runs, the paths its evidence names, when it was last seen and what past suggestion runs said of it.',
      'For each candidate, before you choose:',
      '- look for open work that covers it with open_work (its `work.customerId`), and change requests in flight with crs_in_flight (its `work.repositoryId`);',
      '- look for commits since it was last seen that touch its paths with commits_since (its `commits.repositoryId` and `commits.fromSha`); a candidate with `commits: null` has none to read — say so in `why` if it matters;',
      "- read Rogo's current source (Read, Grep, Glob: the running build) to check the problem still holds there;",
      '- read the records (run_overview, then what you need) when the findings alone do not say what went wrong.',
      'Leave a candidate out (`excluded`) when an open work item covers it (`covered_by_work_item`, ref its number, e.g. TD-12), a change request in flight covers it (`covered_by_cr`, ref its number, e.g. CR-51), or it stopped after a commit that fixed it (`stopped_after_commit`, ref the commit SHA). Every exclusion names its reference; one that does not hold is refused.',
      'Then choose at most N for `top`, most worth doing first: each with the group keys it covers (one or more candidates), why — the recurrence and the cost, and what the current code shows (stated in `why`, never cited: code citations resolve only at commits a record names) — the suggested change and your confidence. A group key is in `top` or in `excluded`, never both, and only a key from the candidates.',
      'Cite the record only (a part, an attempt, a session line). Check the answer with check_answer, then submit it.',
    ].join('\n'),
    schema,
    shape,
    tools: RECORD_TOOLS,
    code: ROGO_CODE,
    contextTools: [IMPROVEMENT_CONTEXT_TOOLS],
    prepareCheck: (payload, input) => prepareSuggestionCheck(reads(), payload, input.analysisId),
    check: (payload, facts) => checkSuggestions(payload, facts),
    answerOf: (payload) => ({
      text:
        payload.top.length === 0
          ? 'No improvement to suggest.'
          : payload.top.map((item) => `${String(item.rank)}. ${item.title}`).join('\n'),
      answer: { top: payload.top, excluded: payload.excluded },
      citations: payload.citations,
    }),
    nullPayload: () => ({ top: [], excluded: [], citations: [] }),
  };
}
