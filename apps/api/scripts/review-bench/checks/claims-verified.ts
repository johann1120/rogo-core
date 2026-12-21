// `claims-verified` (verified-review-cycle 3.7): the one verifier as a doer's session runs it — the
// deterministic claim checks first, then the reading verifier on the claims they leave for reading
// — on each corpus design's claims at its base SHA; and, as a score of its own (`read_all`), every
// labelled claim sent to reading whatever the deterministic check says of it, so each claim kind
// gets a reading flip rate and catch rate: what a kind's admission to reading is set from (3.3,
// `structured-contract/completion/claim-reading-admission.ts`).
//
// Nothing re-implemented:
//   facts     the gate's resolver and rule (`resolveClaimFacts`, `checkClaims`) through a submit
//             reader on the base-SHA worktree under the claims' cap, as `claims-deterministic`.
//   routed    the claims whose disposition is `for_reading` (`CLAIMS_FOR_READING`) — every one,
//             whatever the admission list says: the bench is what the list is set from.
//   reading   the real port (`IClaimVerifier`), wired as the api wires it (`wireSharedPorts`) and
//             re-registered with a logger that keeps each `claim_verifier.asked` line (the adapter
//             reports its tokens nowhere else) — `SubscriptionClaimVerifier` on the global `claim_verifier` assignment.
//             Asked as the completion check asks it (`claim-verifier-check.ts`): each claim as its
//             item (id, kind, subject, expected — never its statement or locators), at most
//             `CLAIM_VERIFIER_MAX_ITEMS_PER_CALL` a run, each claim given the default turn and
//             wall-clock budget (`harnesses.headless.claimVerifier.*`), what a run leaves unanswered
//             asked again up to the default `attempts`; in the base-SHA worktree, with a look-only
//             copy of it for a harness that cannot hold a read-only run (`look-only.ts`). Scope `{}`:
//             the global settings, as `judge-today`. A design's batches run side by side (at most
//             `BATCH_CONCURRENCY`); no batch's answer depends on another.
//
// Items: one per claim. `labelled` (routed): a claim the deterministic check decided is scored as
// `claims-deterministic` scores it (refuted flagged, holds clear, the rest not checked); a routed one
// by its reading verdict — refuted flagged, holds clear, undeterminable not checked; `call`
// `read:<verdict>`. `read_all`: every claim by its reading verdict. A claim the verifier left
// unanswered after every attempt is not checked, `call` `unavailable:<reason>`, and the design's
// notes say so with the reason — never a silent gap.

import type { Claim } from '@rogo/api-schemas';
import { errorMessage, oneLine } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';

import { resolveClaimFacts } from '../../../src/change-requests/core/structured-contract/claim-facts.js';
import type { CheckedClaim } from '../../../src/change-requests/core/structured-contract/claim-rule.js';
import { checkClaims } from '../../../src/change-requests/core/structured-contract/claim-rule.js';
import { CLAIM_VERIFIER_MAX_ITEMS_PER_CALL } from '../../../src/change-requests/core/structured-contract/completion/claim-verifier-check.js';
import {
  createSubmitReader,
  MAX_CLAIM_FILES,
} from '../../../src/change-requests/core/structured-contract/worktree-read.js';
import { compileAreaIndex } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import type {
  ClaimVerification,
  ClaimVerifierItem,
  ClaimVerifierResult,
  IClaimVerifier,
} from '../../../src/governance/core/ports/ClaimVerifier.port.js';
import { registerClaimVerifier } from '../../../src/governance/core/ports/ClaimVerifier.port.js';
import { getLogger } from '../../../src/logger.js';
import { SubscriptionClaimVerifier } from '../../../src/models/infrastructure/agents/subscriptions/SubscriptionClaimVerifier.js';
import { defaultHeadlessRunCaps } from '../../../src/platform/core/domain/settings/headless-limits.js';
import type {
  BenchCheck,
  CheckedItem,
  CheckUsage,
  DesignCheckResult,
  DesignInput,
  OpenCheck,
} from '../check.js';
import { lookOnlyCopyOf } from '../look-only.js';

// A design's verifier runs side by side.
const BATCH_CONCURRENCY = 4;

const DETAIL_MAX = 400;

// What the check reads with: the verifier, and what its calls cost.
export interface VerifierWiring {
  verifier: IClaimVerifier;
  // The usage of the calls made since the last take; null when none reported any.
  takeUsage(): CheckUsage | null;
  close(): Promise<void>;
}

export interface ClaimsVerifiedOptions {
  // Per claim; default: the settings' defaults (`harnesses.headless.claimVerifier.*`).
  budget?: { turnsPerClaim: number; msPerClaim: number };
  attempts?: number;
  concurrency?: number;
}

/** The check, reading through `wire`'s verifier (a spec hands a fake). */
export function claimsVerifiedCheckWith(
  wire: () => Promise<VerifierWiring>,
  options: ClaimsVerifiedOptions = {},
): BenchCheck {
  return {
    name: 'claims-verified',
    description:
      'The one claim verifier as the doer session runs it — the deterministic checks (resolveClaimFacts + checkClaims), then the reading verifier (IClaimVerifier → SubscriptionClaimVerifier, repo read tools in a look-only copy of the base SHA) on the claims they leave for reading; read_all sends every labelled claim to reading',
    targets: 'claims',
    readsEvery: true,
    open: async (): Promise<OpenCheck> => {
      const wiring = await wire();
      const caps = defaultHeadlessRunCaps();
      const settings = {
        budget: options.budget ?? {
          turnsPerClaim: caps.claimVerifierTurnsPerClaim,
          msPerClaim: caps.claimVerifierMsPerClaim,
        },
        attempts: options.attempts ?? caps.claimVerifierAttempts,
        concurrency: options.concurrency ?? BATCH_CONCURRENCY,
      };
      return {
        async run(input) {
          wiring.takeUsage();
          const result = await verifyDesign(input, wiring.verifier, settings);
          return { ...result, usage: wiring.takeUsage() };
        },
        close: () => wiring.close(),
      };
    },
  };
}

export const claimsVerifiedCheck: BenchCheck = claimsVerifiedCheckWith(wireSubscriptionVerifier);

// ── the real verifier ────────────────────────────────────────────────────────

// What one `claim_verifier.asked` line says of a call.
interface AskedLine {
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number | null;
}

async function wireSubscriptionVerifier(): Promise<VerifierWiring> {
  // Loaded here, never at import: a run of another check, and a spec, wire nothing.
  const { claimVerifierAgent, wireSharedPorts } = await import(
    '../../../src/infrastructure/wiring.js'
  );
  const handles = await wireSharedPorts();
  let asked: AskedLine[] = [];
  const verifier = new SubscriptionClaimVerifier(
    keepingAsked(getLogger(), (line) => asked.push(line)),
    () => claimVerifierAgent({}),
  );
  registerClaimVerifier(verifier);
  return {
    verifier,
    takeUsage() {
      const usage = usageOf(asked);
      asked = [];
      return usage;
    },
    async close() {
      await handles.stopEventDelivery().catch(() => null);
      await handles.database.close().catch(() => null);
      handles.redisClient.disconnect();
      await handles.temporalConnection.close().catch(() => null);
      await handles.sessionToolHost.close().catch(() => null);
    },
  };
}

// The api's logger, which also hands each `claim_verifier.asked` line's fields to `keep`.
function keepingAsked(
  base: Logger,
  keep: (line: AskedLine) => void,
): Pick<Logger, 'info' | 'warn'> {
  // pino's overloads take no spread; the arguments are passed on exactly as they came.
  const forward: (...args: unknown[]) => void = base.info.bind(base);
  const info = (fields: unknown, ...rest: unknown[]): void => {
    if (rest[0] === 'claim_verifier.asked' && typeof fields === 'object' && fields !== null) {
      keep(fields);
    }
    forward(fields, ...rest);
  };
  return { info, warn: base.warn.bind(base) };
}

/** What a set of `claim_verifier.asked` lines cost; null for none. */
function usageOf(asked: readonly AskedLine[]): CheckUsage | null {
  if (asked.length === 0) return null;
  const costs = asked.flatMap((line) => (typeof line.costUsd === 'number' ? [line.costUsd] : []));
  return {
    inputTokens: asked.reduce((sum, line) => sum + (line.inputTokens ?? 0), 0),
    outputTokens: asked.reduce((sum, line) => sum + (line.outputTokens ?? 0), 0),
    costUsd: costs.length === 0 ? null : costs.reduce((sum, cost) => sum + cost, 0),
    calls: asked.length,
  };
}

// ── one design ───────────────────────────────────────────────────────────────

interface Settings {
  budget: { turnsPerClaim: number; msPerClaim: number };
  attempts: number;
  concurrency: number;
}

async function verifyDesign(
  input: DesignInput,
  verifier: IClaimVerifier,
  settings: Settings,
): Promise<Omit<DesignCheckResult, 'usage'>> {
  // A bench claim is the wire claim's shape (`corpus.ts`); its `expected` is checked against its
  // kind by the checks themselves, as a doer's is.
  const claims = input.claims as unknown as readonly Claim[];
  if (claims.length === 0) return { items: [], refusals: [], notes: ['no claims in this mode'] };
  const facts = await resolveClaimFacts(claims, {
    reader: createSubmitReader(input.worktree).budget(MAX_CLAIM_FILES),
    areaIndex: () => compileAreaIndex(input.worktree).catch(() => null),
  });
  const checked = checkClaims(claims, facts, 'review-bench');
  const due = input.readEvery
    ? checked
    : checked.filter((one) => one.disposition === 'for_reading');
  const read = await readAll(
    due.map((one) => one.claim),
    input,
    verifier,
    settings,
  );
  const items = checked.map((one): CheckedItem => {
    if (!due.includes(one)) return deterministicItem(one);
    return readingItem(
      one.claim,
      read.verified.get(one.claim.id),
      read.unanswered.get(one.claim.id),
    );
  });
  return {
    items,
    refusals: [],
    notes: [
      input.readEvery
        ? `read_all: ${String(due.length)} claim(s) sent to reading`
        : `routed: ${String(due.length)} of ${String(checked.length)} claim(s) left for reading (${dueWhy(due)})`,
      `${String(read.runs)} verifier run(s)`,
      ...read.failures.map((failure) => `verifier: ${failure}`),
    ],
  };
}

function dueWhy(due: readonly CheckedClaim[]): string {
  const counts = new Map<string, number>();
  for (const one of due) {
    const why = one.check.outcome === 'undeterminable' ? one.check.why : one.check.outcome;
    counts.set(`${one.claim.kind}:${why}`, (counts.get(`${one.claim.kind}:${why}`) ?? 0) + 1);
  }
  return [...counts].map(([name, n]) => `${name} ${String(n)}`).join(', ') || 'none';
}

// ── reading ──────────────────────────────────────────────────────────────────

interface ReadOutcome {
  verified: Map<string, ClaimVerification>;
  // Claim id → why it was left unanswered after every attempt.
  unanswered: Map<string, string>;
  runs: number;
  failures: string[];
}

async function readAll(
  claims: readonly Claim[],
  input: DesignInput,
  verifier: IClaimVerifier,
  settings: Settings,
): Promise<ReadOutcome> {
  const outcome: ReadOutcome = {
    verified: new Map(),
    unanswered: new Map(),
    runs: 0,
    failures: [],
  };
  const batches: Claim[][] = [];
  for (let start = 0; start < claims.length; start += CLAIM_VERIFIER_MAX_ITEMS_PER_CALL) {
    batches.push(claims.slice(start, start + CLAIM_VERIFIER_MAX_ITEMS_PER_CALL));
  }
  const queue = [...batches];
  const worker = async (): Promise<void> => {
    for (let batch = queue.shift(); batch !== undefined; batch = queue.shift()) {
      await readBatch(batch, input, verifier, settings, outcome);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(settings.concurrency, batches.length) }, () => worker()),
  );
  return outcome;
}

// One batch asked until every claim in it is answered, up to `attempts` runs — as the completion
// check asks it (`verifyWithAttempts`).
async function readBatch(
  batch: readonly Claim[],
  input: DesignInput,
  verifier: IClaimVerifier,
  settings: Settings,
  outcome: ReadOutcome,
): Promise<void> {
  let pending = [...batch];
  let last = 'omitted';
  for (let attempt = 1; attempt <= settings.attempts && pending.length > 0; attempt += 1) {
    if (input.signal?.aborted === true) break;
    outcome.runs += 1;
    const result = await askOnce(pending, input, verifier, settings);
    last = recordAnswer(result, pending, attempt, outcome);
    pending = pending.filter((claim) => !outcome.verified.has(claim.id));
  }
  for (const claim of pending) outcome.unanswered.set(claim.id, last);
}

// One run's answer kept: each verification of a claim it was asked, and — for a failed run, or
// claims it left out — a note. Returns why what is still pending is.
function recordAnswer(
  result: ClaimVerifierResult,
  pending: readonly Claim[],
  attempt: number,
  outcome: ReadOutcome,
): string {
  const ids = pending.map((claim) => claim.id);
  if (!result.ok) {
    const why = result.detail === undefined ? result.reason : `${result.reason}: ${result.detail}`;
    const reply = result.evidence === undefined ? '' : ` (reply: ${oneLine(result.evidence, 200)})`;
    outcome.failures.push(
      `run ${String(attempt)} on ${ids.join(', ')} — ${oneLine(why, DETAIL_MAX)}${reply}`,
    );
    return why;
  }
  const asked = new Set(ids);
  for (const verification of result.verifications) {
    if (asked.has(verification.claimId)) outcome.verified.set(verification.claimId, verification);
  }
  const left = ids.filter((id) => !outcome.verified.has(id));
  if (left.length > 0) outcome.failures.push(`run ${String(attempt)} left ${left.join(', ')} out`);
  return 'omitted';
}

// One verifier run on the claims still pending, in the base-SHA worktree with a look-only copy of
// it for a harness that needs one.
async function askOnce(
  pending: readonly Claim[],
  input: DesignInput,
  verifier: IClaimVerifier,
  settings: Settings,
): Promise<ClaimVerifierResult> {
  try {
    return await verifier.verify({
      items: pending.map((claim) => itemOf(claim)),
      workspace: { cwd: input.worktree, lookOnlyCopy: lookOnlyCopyOf(input.worktree) },
      budget: settings.budget,
      scope: {},
      ...(input.signal !== undefined && { signal: input.signal }),
    });
  } catch (error) {
    // The port never throws; one that does is a failed call.
    return { ok: false, reason: 'failed', detail: errorMessage(error) };
  }
}

// What the verifier is asked of one claim, as the completion check asks it (`itemOf` there): its
// kind, subject and expected — the adapter compares; the model never sees the answer.
function itemOf(claim: Claim): ClaimVerifierItem {
  return { claimId: claim.id, kind: claim.kind, subject: claim.subject, expected: claim.expected };
}

// ── items ────────────────────────────────────────────────────────────────────

function readingItem(
  claim: Claim,
  verification: ClaimVerification | undefined,
  unanswered: string | undefined,
): CheckedItem {
  const base = { kind: 'claim' as const, id: claim.id };
  if (verification === undefined) {
    const reason = unanswered ?? 'not asked';
    return {
      ...base,
      verdict: 'not_checked',
      call: `unavailable:${reason.split(':')[0] ?? reason}`,
      detail: oneLine(reason, DETAIL_MAX),
    };
  }
  const [first] = verification.evidence;
  const place = first === undefined ? '' : ` @ ${spanPlace(first)}`;
  const said = verification.cannotTell ?? verification.answer;
  return {
    ...base,
    verdict: verdictOf(verification.verdict),
    call: `read:${verification.verdict}`,
    detail: oneLine(`${said}${place}`, DETAIL_MAX),
  };
}

function spanPlace(span: ClaimVerification['evidence'][number]): string {
  return span.line === undefined ? span.path : `${span.path}:${String(span.line)}`;
}

function verdictOf(verdict: ClaimVerification['verdict']): CheckedItem['verdict'] {
  if (verdict === 'refuted') return 'flagged';
  return verdict === 'holds' ? 'clear' : 'not_checked';
}

// A claim the deterministic check decided, as `claims-deterministic` scores it.
function deterministicItem(one: CheckedClaim): CheckedItem {
  const { check, disposition, claim } = one;
  const base = { kind: 'claim' as const, id: claim.id };
  switch (check.outcome) {
    case 'holds': {
      return { ...base, verdict: 'clear', call: 'holds' };
    }
    case 'refuted': {
      const { evidence } = check;
      const place =
        evidence.line === undefined ? evidence.path : `${evidence.path}:${String(evidence.line)}`;
      return {
        ...base,
        verdict: 'flagged',
        call: 'refuted',
        detail: oneLine(`${place} — ${evidence.found}`, DETAIL_MAX),
      };
    }
    case 'unreadable': {
      return {
        ...base,
        verdict: 'not_checked',
        call: `${disposition}:${check.why}`,
        detail: check.path,
      };
    }
    case 'undeterminable': {
      return {
        ...base,
        verdict: 'not_checked',
        call: `${disposition}:${check.why}`,
        detail: oneLine(check.reason, DETAIL_MAX),
      };
    }
  }
}
