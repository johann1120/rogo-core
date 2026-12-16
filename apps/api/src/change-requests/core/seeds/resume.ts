// Where should the next run of a scenario start?
//
// A cr:test run captures a seed at every boundary it passes (`--seed`), so a
// failed run leaves behind proof of every stage that DID hold. The next run
// should resume from the furthest of those rather than paying for design and
// design review again — on ledgerly-payments that is ~40 minutes before
// implementation even starts.
//
// Choosing the point is a decision, not a lookup: a seed is only usable if the
// code it was captured against still asks the same question (`classify.ts`),
// and "furthest" means furthest through the pipeline, which is the boundary's
// step index and not the order a listing happens to arrive in.
//
// Kept pure and I/O-free on purpose. The CLI reads the seed library over HTTP
// and hands the classifications in; this module never learns where seeds live,
// so the rule can be unit-tested without a server, a filesystem or a fixture
// directory. A new staleness class or a new policy changes the table below and
// nothing that calls it.
//
// _plans/openrouter-presets.md — the loop this serves is in
// `.claude/skills/cr-test-ledgerly-payments/SKILL.md`.

import type { SeedClass } from './classify.js';

// One seed the library holds for the scenario being run.
export interface ResumeCandidate {
  // The boundary it was captured at — what `--from` takes.
  readonly step: string;
  // How far through the pipeline that boundary sits. Higher is further.
  readonly boundaryStepIndex: number;
  readonly classification: { readonly class: SeedClass; readonly hard: readonly string[] };
}

export interface ResumeRejection {
  readonly step: string;
  // Said in the words the operator will read, never a class name alone.
  readonly why: string;
}

export interface ResumeChoice {
  // The boundary to pass to `--from`, or null to run the whole pipeline.
  readonly from: string | null;
  // Always populated, including when `from` is null: a run that starts from
  // the beginning must be able to say why it is not resuming.
  readonly reason: string;
  // True when the chosen seed carries known drift (`soft`), so the caller
  // reports it rather than implying a clean resume.
  readonly carriesDrift: boolean;
  // Every seed that was passed over, furthest first. A rejection is not a
  // failure — it is the evidence for `reason`.
  readonly rejected: readonly ResumeRejection[];
}

export interface ResumePolicy {
  // A `soft` seed is structurally valid but its content came from a prompt,
  // model or target branch that has since moved. Usable by default — the drift
  // is reported, and refusing it would throw away a correct 40-minute stage
  // over a prompt tweak. Set false when the run must prove today's prompts end
  // to end.
  readonly allowSoft?: boolean;
}

// `hard` is never a candidate: the seed answers a question the pipeline no
// longer asks, and instantiating it would feed later steps a payload nobody
// validates any more. It is refused by the server too, so choosing it would
// only turn a clear "start from the beginning" into a failed run.
function usable(candidate: ResumeCandidate, policy: ResumePolicy): boolean {
  if (candidate.classification.class === 'hard') return false;
  if (candidate.classification.class === 'soft') return policy.allowSoft !== false;
  return true;
}

function why(candidate: ResumeCandidate, policy: ResumePolicy): string {
  const { class: cls, hard } = candidate.classification;
  if (cls === 'hard') {
    // The first reason is the one that matters; listing all of them turns a
    // one-line decision into a wall of text the operator skims past.
    return `stale: ${hard[0] ?? 'the code it was captured against changed'}`;
  }
  if (cls === 'soft' && policy.allowSoft === false) return 'carries drift, and drift is refused';
  return 'passed over for a later boundary';
}

/**
 * Pick the furthest boundary a new run can start from.
 *
 * Ties on `boundaryStepIndex` keep the first candidate given: two seeds at one
 * boundary are the same proof, so there is nothing to choose between them and
 * inventing a tiebreak would make the result depend on listing order.
 */
export function chooseResumePoint(
  candidates: readonly ResumeCandidate[],
  policy: ResumePolicy = {},
): ResumeChoice {
  if (candidates.length === 0) {
    return {
      from: null,
      reason:
        'no seeds for this scenario yet — running the whole pipeline and capturing as it goes',
      carriesDrift: false,
      rejected: [],
    };
  }

  // Furthest first, so the winner is the head and everything after it is a
  // rejection with a reason.
  const ordered = candidates.toSorted((a, b) => b.boundaryStepIndex - a.boundaryStepIndex);
  const chosen = ordered.find((c) => usable(c, policy));

  if (chosen === undefined) {
    return {
      from: null,
      reason:
        'every seed is unusable against the code running now — running the whole pipeline and capturing as it goes',
      carriesDrift: false,
      rejected: ordered.map((c) => ({ step: c.step, why: why(c, policy) })),
    };
  }

  const carriesDrift = chosen.classification.class === 'soft';
  return {
    from: chosen.step,
    reason: carriesDrift
      ? `resuming from @${chosen.step}, which carries drift: its content came from a prompt, model or target branch that has since moved`
      : `resuming from @${chosen.step}, the furthest boundary still valid against the code running now`,
    carriesDrift,
    rejected: ordered
      .filter((c) => c !== chosen)
      .map((c) => ({ step: c.step, why: why(c, policy) })),
  };
}
