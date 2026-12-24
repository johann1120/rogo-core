// The replay bench's run (_plans/design-review-rework/verified-review-cycle.md 5.10):
// `pnpm review:bench -- --replay [--runs N] [--cr CR-14]`. For each pair `replay.ts` finds — CR-14
// and CR-15's recorded detailed-design rounds — the recorded round-N review and round-N+1 review
// are read out of the CR branch's step folders, the gate's history is rebuilt, and the real reviewer
// re-reviews N+1 with the briefs the gate now gives it; the answers are scored against the next
// recorded round (`replay.ts`). Writes `<out>/replay/<YYYY-MM-DD>.json` and `.md`.
//
// The reviewer, as the bench wires a model (`claims-verified`, `judge-today`): the api's shared
// ports (`wireSharedPorts`), the headless runner of the agent `detailed_design_review_l3` is
// assigned (Codex, GPT-6.1 Sol at medium — the seeded agent's profile and effort), its read tools
// only, in a look-only copy of a checkout of N+1's commit (`look-only.ts`). Its prompt is the one its
// run is given now, built from what git holds: the system prompt (`PromptResolver` over the stack's
// prompt root — the working tree's, never the CR branch's), the output schema section, and the user
// message (`userMessageSections`) with the cycle brief and the checkpoint brief (pages 2..P written
// into the checkout, where its Read reaches them) and the delivered detailed design to read. What
// the gate's database adds and git does not hold — the documents profile and the obligations it
// owes, the prior outputs inlined — is left out and said so in the report; the run is asked for its
// reply as one JSON object (the file-mode payload) rather than through the submit gate, which is
// what holds a reviewer to attest every owed obligation.

/* eslint-disable security/detect-non-literal-fs-filename -- the bench's own scratch checkouts and report folder */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

import type { AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { detailedDesignReviewContract } from '../../src/change-requests/core/activities/design-review/index.js';
import { registerActivityContracts } from '../../src/change-requests/core/activities/index.js';
import { readSubmissionFile } from '../../src/change-requests/core/deliverables/submission-file.js';
import type { OwedClosedRow } from '../../src/change-requests/core/review-protocol/closed-rows.js';
import { outputSchemaSection } from '../../src/change-requests/core/structured-contract/index.js';
import {
  SECTION_SEPARATOR,
  userMessageSections,
} from '../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import { readJsonReply } from '../../src/shared/core/domain/model-reply.js';
import type { CorpusDesign } from './corpus.js';
import { crDirOf, readDelivered } from './corpus.js';
import { lookOnlyCopyOf } from './look-only.js';
import type {
  RecordedFinding,
  ReplayedReview,
  ReplayMode,
  ReplayPair,
  ReplayRunInput,
  RunScore,
} from './replay.js';
import {
  flipsOf,
  REPLAY_REVIEWER,
  readReplayedReview,
  recordedFindingsOf,
  replayBriefOf,
  replayDeliveriesOf,
  replayFailedListOf,
  replayPairsOf,
  scoreReplayRun,
  storedDetailOf,
  storedReviewOf,
} from './replay.js';
import type { RepoHistory } from './worktrees.js';
import { openWorktreePool } from './worktrees.js';

// The change requests replayed when `--cr` names none.
export const REPLAY_CRS = ['CR-14', 'CR-15'];

// The reviewer's agent: the profile and effort of the seeded agent every detailed-design reviewer
// level is assigned (codex, gpt-6.1-sol, medium).
export const REPLAY_REVIEWER_PROFILE = 'headless-codex-gpt-6-1-sol';
const REPLAY_REVIEWER_EFFORT = 'medium';
const REVIEWER_TOOLS = ['Read', 'Grep', 'Glob'];
// The run's bounds: its turns and its wall clock.
const MAX_TURNS = 200;
const RUN_MS = 45 * 60_000;

// What one reviewer run answered.
export interface ReviewerReply {
  finalText: string | null;
  stopReason: string;
  numTurns: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  seconds: number;
  error?: string;
}

export interface ReplayReviewer {
  review(input: { prompt: string; worktree: string }): Promise<ReviewerReply>;
  // The prompt the reviewer's run is given, its system part from the stack's prompt root.
  systemPrompt(context: AgentContext): Promise<string>;
  close(): Promise<void>;
}

export const replayMode: ReplayMode = {
  name: 'replay',
  description:
    "CR-14 and CR-15's recorded detailed-design rounds re-reviewed with the checkpoint brief (renderCycleBrief/renderCheckpointBrief over the rebuilt gate history) by the real detailed_design_review_l3 (headless Codex, read tools, look-only copy), each closed row and finding scored against the next recorded round",
  run: (input) => runReplay(input, wireReplayReviewer),
};

// ── one pair ─────────────────────────────────────────────────────────────────

interface PairReport {
  pair: string;
  cr: string;
  notes: string[];
  open: string[];
  removed: string[];
  rows: number;
  recorded: RecordedFinding[];
  runs: (RunScore & { usage: Omit<ReviewerReply, 'finalText'>; error?: string })[];
  flips: { rows: string[]; flagged: string[] };
}

const reviewSpec = (crDir: string, cycle: number): string =>
  `:(glob)${crDir}/steps/*--${REPLAY_REVIEWER}/cycle-${String(cycle)}/result.json`;

// The recorded review of `cycle` committed in (from, to]: the last one when `last`, else the first.
async function recordedReview(
  history: RepoHistory,
  crDir: string,
  cycle: number,
  from: string,
  to: string,
  last: boolean,
): Promise<Record<string, unknown> | null> {
  const spec = reviewSpec(crDir, cycle);
  const commits = await history.commitsBetween(from, to, spec);
  const sha = last ? commits.at(-1) : commits.at(0);
  if (sha === undefined) return null;
  const [file] = await history.changedFiles(sha, spec);
  if (file === undefined) return null;
  const text = await history.readAt(sha, file);
  // The bare submission; a delivery-shaped file reads as the payload it carries.
  return text === null ? null : readSubmissionFile(text);
}

function contextOf(input: {
  design: CorpusDesign;
  crDir: string;
  worktree: string;
  cycleBrief: AgentContext['cycleBrief'];
}): AgentContext {
  const match = /CR-(\d+)-(.*)$/.exec(input.crDir);
  return {
    correlationId: `review-bench-replay-${input.design.id}`,
    activityType: REPLAY_REVIEWER,
    activityRecordId: `review-bench-replay-${input.design.id}`,
    changeRequestId: `review-bench-${input.design.cr}`,
    changeRequestNumber: Number(match?.[1] ?? 0),
    changeRequestTitle: input.design.cr,
    changeRequestSlug: match?.[2] ?? 'replay',
    changeRequestBranch: input.design.branch,
    repositoryId: 'review-bench',
    repositoryName: input.design.repo,
    worktreePath: input.worktree,
    crDocsDir: path.join(input.worktree, input.crDir),
    stepKey: `default-cr-5--${REPLAY_REVIEWER}/cycle-${String(input.design.cycle)}`,
    activityRole: 'reviewer',
    activityOutputShape: 'structured',
    structuredContract: detailedDesignReviewContract.id,
    files: {
      requirements: null,
      design: null,
      plan: null,
      phasePlan: null,
      designDocs: [`${input.crDir}/design/detailed-design.md`],
    },
    priorOutputs: {},
    stepParameters: { assuranceLevel: 3 },
    decisionMemory: [],
    documents: null,
    reviewComments: [],
    history: '',
    ...(input.cycleBrief !== undefined && { cycleBrief: input.cycleBrief }),
    phase: null,
    areas: null,
    agentConfig: agentConfigFromProfile(REPLAY_REVIEWER_PROFILE, {
      id: 'review-bench-replay',
      name: 'review-bench-replay',
      type: 'model',
    }),
  };
}

const REPLY_NOTE = [
  '## Your reply (the review bench replays this round)',
  '',
  'This round is re-run by Rogo’s review bench: there is no submit tool. When you have reviewed, end with your verdict as ONE JSON object — the payload the schema above describes — and nothing after it.',
  'It must carry `verdict`, `closedRows` (one row per finding under "Findings to answer", by its id) and `comments` (each blocking one a `must_fix` with its `obligationId`, its `target` part and its `toHold`). The documents profile and the obligation ledger are not given here: leave `upstreamConformance` and `documentConformance` out.',
].join('\n');

// What a pair's run needs, built from the corpus and git; or why it cannot be.
interface PairState {
  ids: { base: string; review: string; next: string };
  nextPayload: unknown;
  rows: OwedClosedRow[];
  open: string[];
  removed: string[];
  pageCount: number;
  recorded: RecordedFinding[];
  prompt: string;
  worktree: string;
}

function emptyReport(pair: ReplayPair, notes: string[]): PairReport {
  return {
    pair: labelOf(pair),
    cr: pair.cr,
    notes,
    open: [],
    removed: [],
    rows: 0,
    recorded: [],
    runs: [],
    flips: { rows: [], flagged: [] },
  };
}

function labelOf(pair: ReplayPair): string {
  return `${pair.base.id}→${pair.next.id}`;
}

type PairInput = ReplayRunInput & { history: RepoHistory; at: (sha: string) => Promise<string> };

async function payloadsOf(
  pair: ReplayPair,
  input: PairInput,
): Promise<{ base: unknown; next: unknown; markdown: string } | string> {
  const [base, next] = await Promise.all([
    readDelivered(input.corpus.dir, pair.base),
    readDelivered(input.corpus.dir, pair.next),
  ]);
  const basePayload = storedDetailOf(base.result);
  const nextPayload = storedDetailOf(next.result);
  if (basePayload === null || nextPayload === null) {
    return 'a delivery no longer reads with the detailed design’s stored schema';
  }
  return { base: basePayload, next: nextPayload, markdown: next.designMarkdown };
}

// The recorded round-N+1 review's anchors, by comment id; none when it is not in git.
async function nextAnchorsOf(
  pair: ReplayPair,
  input: PairInput,
  crDir: string,
  notes: string[],
): Promise<Map<string, string | null>> {
  const raw = await recordedReview(
    input.history,
    crDir,
    pair.next.cycle,
    pair.next.commit,
    pair.next.branch,
    false,
  );
  const review = raw === null ? null : storedReviewOf(raw);
  if (review === null) {
    notes.push(
      `no readable round-${String(pair.next.cycle)} review: findings located by their evidence only`,
    );
    return new Map();
  }
  const findings =
    detailedDesignReviewContract.attestsObligations?.findingsOf(review as never) ?? [];
  return new Map(findings.map((finding) => [finding.id, finding.anchor ?? null] as const));
}

async function pairStateOf(
  pair: ReplayPair,
  input: PairInput,
  reviewer: ReplayReviewer,
  notes: string[],
): Promise<PairState | null> {
  const crDir = crDirOf(pair.next);
  if (crDir === null) {
    notes.push('no CR folder in the step path');
    return null;
  }
  const payloads = await payloadsOf(pair, input);
  if (typeof payloads === 'string') {
    notes.push(payloads);
    return null;
  }
  const raw = await recordedReview(
    input.history,
    crDir,
    pair.base.cycle,
    pair.base.commit,
    pair.next.commit,
    true,
  );
  const review = raw === null ? null : storedReviewOf(raw);
  if (review === null) {
    notes.push(`no readable round-${String(pair.base.cycle)} review between the deliveries`);
    return null;
  }
  const ids = {
    base: `replay:${pair.base.id}`,
    review: `replay:${pair.base.id}:review`,
    next: `replay:${pair.next.id}`,
  };
  const failedList = replayFailedListOf(review, { payload: payloads.base, recordId: ids.base });
  const deliveries = replayDeliveriesOf({
    base: { recordId: ids.base, payload: payloads.base },
    review: { recordId: ids.review, payload: review, failedList },
    next: { recordId: ids.next, payload: payloads.next },
  });
  const worktree = await input.at(pair.next.commit);
  const pagesPath = `${crDir}/steps/review-bench-replay/checkpoint-diff.md`;
  const briefs = replayBriefOf(deliveries, pagesPath);
  const checkpoint = briefs.checkpoint;
  if (checkpoint === null || briefs.context === null) {
    notes.push('the gate gives this reviewer no checkpoint brief for the pair');
    return null;
  }
  if (checkpoint.pages !== null) {
    await mkdir(path.dirname(path.join(worktree, pagesPath)), { recursive: true });
    await writeFile(path.join(worktree, pagesPath), checkpoint.pages);
  }
  const open = checkpoint.open.map((part) => part.part);
  const recorded = recordedFindingsOf({
    pair,
    next: { recordId: ids.next, payload: payloads.next, markdown: payloads.markdown },
    anchors: await nextAnchorsOf(pair, input, crDir, notes),
    open,
  });
  const context = contextOf({ design: pair.next, crDir, worktree, cycleBrief: briefs.context });
  const prompt = [
    await reviewer.systemPrompt(context),
    outputSchemaSection(detailedDesignReviewContract, 'file'),
    userMessageSections(context)
      .map((section) => section.text)
      .join(SECTION_SEPARATOR),
    REPLY_NOTE,
  ].join(SECTION_SEPARATOR);
  return {
    ids,
    nextPayload: payloads.next,
    rows: checkpoint.rows,
    open,
    removed: checkpoint.removed,
    pageCount: checkpoint.pageCount,
    recorded,
    prompt,
    worktree,
  };
}

// One reviewer run of a pair, read and scored.
async function replayRunOf(
  state: PairState,
  reviewer: ReplayReviewer,
): Promise<{ run: PairReport['runs'][number]; answered: ReplayedReview | null }> {
  const { finalText, ...usage } = await reviewer.review({
    prompt: state.prompt,
    worktree: state.worktree,
  });
  const read = readJsonReply(finalText, z.record(z.string(), z.unknown()), {
    mode: 'first_object',
  });
  const answered = read.ok
    ? readReplayedReview(
        read.value,
        { recordId: state.ids.next, payload: state.nextPayload },
        state.open,
      )
    : null;
  const score = scoreReplayRun({ rows: state.rows, recorded: state.recorded, review: answered });
  const error = read.ok ? undefined : (usage.error ?? `${read.kind}: ${read.detail}`);
  return { run: { ...score, usage, ...(error !== undefined && { error }) }, answered };
}

function runLine(
  label: string,
  n: number,
  run: PairReport['runs'][number],
  answered: ReplayedReview | null,
): string {
  const usage = `${run.usage.stopReason}, ${String(run.usage.seconds)} s, ${String(run.usage.inputTokens)}+${String(run.usage.outputTokens)} tokens`;
  const verdict =
    answered === null
      ? 'no readable verdict'
      : `verdict ${answered.verdict ?? '?'}, ${String(answered.closedRows.length)} row(s), ${String(answered.findings.length)} blocking`;
  return `replay ${label} run ${String(n)}: ${usage}; ${verdict}`;
}

async function replayPair(
  pair: ReplayPair,
  input: PairInput,
  reviewer: ReplayReviewer,
  log: (line: string) => void,
): Promise<PairReport> {
  const label = labelOf(pair);
  const notes: string[] = [];
  const state = await pairStateOf(pair, input, reviewer, notes);
  if (state === null) return emptyReport(pair, notes);
  log(
    `replay ${label}: ${String(state.rows.length)} finding(s) to answer, ${String(state.open.length)} part(s) open, ${String(state.pageCount)} diff page(s); prompt ${String(state.prompt.length)} chars`,
  );
  const runs: PairReport['runs'] = [];
  const reviews: (ReplayedReview | null)[] = [];
  for (let n = 1; n <= input.runs; n += 1) {
    const { run, answered } = await replayRunOf(state, reviewer);
    runs.push(run);
    reviews.push(answered);
    log(runLine(label, n, run, answered));
  }
  return {
    pair: label,
    cr: pair.cr,
    notes,
    open: state.open,
    removed: state.removed,
    rows: state.rows.length,
    recorded: state.recorded,
    runs,
    flips: flipsOf(runs, reviews),
  };
}

// ── the report ───────────────────────────────────────────────────────────────

export interface ReplayTotals {
  fixIntroduced: number;
  fixInOpenPart: number;
  // Fix-introduced findings scored, summed over the runs (each run scores every one of its pair's).
  fixScored: number;
  // Per run, summed over the pairs.
  fixCaught: number;
  falseFlags: number;
  untargeted: number;
  unchangedRaised: number;
  rowsAgree: number;
  rowsTotal: number;
  rowsMissing: number;
  flips: number;
  runs: number;
  parsed: number;
  inputTokens: number;
  outputTokens: number;
  seconds: number;
}

export function replayTotals(pairs: readonly PairReport[]): ReplayTotals {
  const runs = pairs.flatMap((pair) => pair.runs);
  const fix = pairs.flatMap((pair) =>
    pair.recorded.filter((finding) => finding.origin === 'new_from_fix'),
  );
  const sum = (of: (run: PairReport['runs'][number]) => number): number =>
    runs.reduce((total, run) => total + of(run), 0);
  return {
    fixIntroduced: fix.length,
    fixInOpenPart: fix.filter((finding) => finding.inOpenPart).length,
    fixScored: sum((run) => run.fixIntroduced.length),
    fixCaught: sum((run) => run.fixIntroduced.filter((finding) => finding.caught).length),
    falseFlags: sum((run) => run.falseFlags.length),
    untargeted: sum((run) => run.untargeted.length),
    unchangedRaised: sum((run) => run.unchangedRaised.length),
    rowsAgree: sum((run) => run.rows.filter((row) => row.agrees).length),
    rowsTotal: sum((run) => run.rows.length),
    rowsMissing: sum((run) => run.rows.filter((row) => row.answered === 'missing').length),
    flips: pairs.reduce(
      (total, pair) => total + pair.flips.rows.length + pair.flips.flagged.length,
      0,
    ),
    runs: runs.length,
    parsed: runs.filter((run) => run.parsed).length,
    inputTokens: sum((run) => run.usage.inputTokens),
    outputTokens: sum((run) => run.usage.outputTokens),
    seconds: sum((run) => run.usage.seconds),
  };
}

function codesOf(items: readonly string[], none: string): string {
  return items.length === 0 ? none : items.map((item) => `\`${item}\``).join(', ');
}

function recordedLine(finding: RecordedFinding): string {
  const where = finding.inOpenPart ? 'in an open part' : 'not in an open part';
  return `  - ${finding.id} (${finding.origin}, ${finding.obligation ?? '-'}): ${where} — ${codesOf(finding.parts, 'located nowhere')} (${finding.where})`;
}

function runLines(run: PairReport['runs'][number], n: number): string[] {
  const verdict = run.parsed
    ? `verdict ${run.verdict ?? '?'}`
    : `no readable verdict (${run.error ?? '?'})`;
  return [
    `- run ${String(n)}: ${verdict}; ${String(run.usage.seconds)} s, ${String(run.usage.inputTokens)}+${String(run.usage.outputTokens)} tokens`,
    ...run.fixIntroduced.map((finding) => {
      const caught = finding.caught ? `caught by ${finding.by ?? '?'}` : 'missed';
      return `  - ${finding.id}: ${caught}`;
    }),
    ...run.rows.map(
      (row) =>
        `  - row ${row.obligationId ?? '-'}: ${row.answered}, next round says ${row.expected}${row.agrees ? '' : ' — disagrees'}`,
    ),
    ...run.falseFlags.map(
      (finding) =>
        `  - false flag ${finding.id} (${finding.obligationId ?? '-'}) on ${finding.parts.join(', ')}`,
    ),
  ];
}

function pairLines(pair: PairReport): string[] {
  const flips = pair.flips.rows.length + pair.flips.flagged.length;
  return [
    `## ${pair.pair}`,
    '',
    ...pair.notes.map((note) => `- note: ${note}`),
    `- open for review: ${codesOf(pair.open, '(none)')}`,
    `- findings to answer: ${String(pair.rows)}`,
    '- next recorded round:',
    ...pair.recorded.map((finding) => recordedLine(finding)),
    ...pair.runs.flatMap((run, index) => runLines(run, index + 1)),
    ...(flips === 0
      ? []
      : [
          `- flips: rows ${pair.flips.rows.join(', ') || '-'}; flagged ${pair.flips.flagged.join(', ') || '-'}`,
        ]),
    '',
  ];
}

function markdownOf(date: string, pairs: readonly PairReport[], totals: ReplayTotals): string {
  return [
    `# Replay bench — ${date}`,
    '',
    replayMode.description,
    '',
    '## Scoreboard (P5)',
    '',
    `- Fix-introduced findings recorded: ${String(totals.fixIntroduced)}; inside a part open for review: ${String(totals.fixInOpenPart)}`,
    `- Caught by the replay (summed over the runs): ${String(totals.fixCaught)} of ${String(totals.fixScored)}`,
    `- False flags (a blocking finding on a part not open for review): ${String(totals.falseFlags)}; naming no part: ${String(totals.untargeted)}`,
    `- Recorded findings on unchanged parts the replay raised all the same: ${String(totals.unchangedRaised)}`,
    `- Closed rows agreeing with the next recorded round: ${String(totals.rowsAgree)} of ${String(totals.rowsTotal)} (${String(totals.rowsMissing)} unanswered)`,
    `- Flips across runs: ${String(totals.flips)}`,
    `- Runs: ${String(totals.runs)} (${String(totals.parsed)} with a readable verdict); tokens ${String(totals.inputTokens)} in, ${String(totals.outputTokens)} out; ${String(totals.seconds)} s`,
    '',
    ...pairs.flatMap((pair) => pairLines(pair)),
  ].join('\n');
}

// ── the run ──────────────────────────────────────────────────────────────────

export async function runReplay(
  input: ReplayRunInput,
  wire: () => Promise<ReplayReviewer>,
  log: (line: string) => void = (line) => {
    console.log(line);
  },
): Promise<number> {
  registerActivityContracts();
  const pairs = replayPairsOf(input.corpus, input.crs ?? REPLAY_CRS);
  if (pairs.length === 0) {
    log(JSON.stringify({ verdict: 'FAIL', mode: 'replay', reason: 'no pairs to replay' }));
    return 1;
  }
  const source = await openWorktreePool(input.repo);
  const reviewer = await wire();
  const startedAt = new Date().toISOString();
  const reports: PairReport[] = [];
  try {
    for (const pair of pairs) {
      try {
        reports.push(
          await replayPair(
            pair,
            { ...input, history: source, at: (sha) => source.at(sha) },
            reviewer,
            log,
          ),
        );
      } catch (error) {
        log(`replay ${pair.base.id}→${pair.next.id}: failed — ${errorMessage(error)}`);
        reports.push({
          pair: `${pair.base.id}→${pair.next.id}`,
          cr: pair.cr,
          notes: [`failed: ${errorMessage(error)}`],
          open: [],
          removed: [],
          rows: 0,
          recorded: [],
          runs: [],
          flips: { rows: [], flagged: [] },
        });
      }
    }
  } finally {
    await reviewer.close();
    await source.close();
  }
  const totals = replayTotals(reports);
  const date = startedAt.slice(0, 10);
  const dir = path.join(input.out, 'replay');
  await mkdir(dir, { recursive: true });
  const json = path.join(dir, `${date}.json`);
  const md = path.join(dir, `${date}.md`);
  await writeFile(
    json,
    `${JSON.stringify({ startedAt, runs: input.runs, totals, pairs: reports }, null, 2)}\n`,
  );
  await writeFile(md, markdownOf(date, reports, totals));
  log(`review-bench: wrote ${json} and ${md}`);
  const ran = totals.parsed > 0;
  log(
    JSON.stringify({
      verdict: ran ? 'DONE' : 'FAIL',
      mode: 'replay',
      pairs: reports.length,
      totals,
      report: json,
    }),
  );
  return ran ? 0 : 1;
}

// ── the real reviewer ────────────────────────────────────────────────────────

async function wireReplayReviewer(): Promise<ReplayReviewer> {
  // Loaded here, never at import: a spec wires nothing.
  const { wireSharedPorts } = await import('../../src/infrastructure/wiring.js');
  const { getHeadlessRunner } = await import(
    '../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js'
  );
  const { PromptResolver } = await import(
    '../../src/change-requests/infrastructure/agents/execution/prompt-resolver.js'
  );
  const { env } = await import('../../src/env.js');
  const handles = await wireSharedPorts();
  const profile = agentConfigFromProfile(REPLAY_REVIEWER_PROFILE, {
    id: 'review-bench-replay',
    name: 'review-bench-replay',
    type: 'model',
  });
  if (profile.model === null || profile.authMode === null) {
    throw new Error(`replay: profile ${REPLAY_REVIEWER_PROFILE} names no model or authMode`);
  }
  const { model, authMode } = profile;
  // The prompt root's templates, never a checkout's override (a CR branch's own `_docs/prompts`).
  const noOverrides = await mkdtemp(path.join(os.tmpdir(), 'rogo-replay-prompts-'));
  const resolver = new PromptResolver(env.PROMPT_ROOT);
  return {
    systemPrompt: (context) =>
      resolver.resolve(REPLAY_REVIEWER, { ...context, worktreePath: noOverrides }),
    async review({ prompt, worktree }) {
      const started = Date.now();
      const clock = AbortSignal.timeout(RUN_MS);
      try {
        const result = await getHeadlessRunner(profile.harness).run({
          prompt,
          cwd: worktree,
          model,
          authMode,
          effort: REPLAY_REVIEWER_EFFORT,
          maxTurns: MAX_TURNS,
          tools: [...REVIEWER_TOOLS],
          allowedTools: [...REVIEWER_TOOLS],
          settingSources: [],
          subscription: {
            holder: `review-bench-replay:${String(started)}`,
            leaseKind: 'analysis',
            lookOnlyCopy: lookOnlyCopyOf(worktree),
          },
          signal: clock,
          identity: { purpose: 'review_bench_replay' },
        });
        return {
          finalText: result.finalText,
          stopReason: result.stopReason,
          numTurns: result.numTurns,
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          costUsd: result.totalCostUsd,
          seconds: Math.round((Date.now() - started) / 1000),
        };
      } catch (error) {
        return {
          finalText: null,
          stopReason: clock.aborted ? 'timeout' : 'failed',
          numTurns: 0,
          inputTokens: 0,
          outputTokens: 0,
          costUsd: null,
          seconds: Math.round((Date.now() - started) / 1000),
          error: errorMessage(error),
        };
      }
    },
    async close() {
      await rm(noOverrides, { recursive: true, force: true });
      await handles.stopEventDelivery().catch(() => null);
      await handles.database.close().catch(() => null);
      handles.redisClient.disconnect();
      await handles.temporalConnection.close().catch(() => null);
      await handles.sessionToolHost.close().catch(() => null);
    },
  };
}
