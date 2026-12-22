// The follow-up list (design-review-convergence 8.5, kept by obligation-list-review-and-scoped-
// revision decision 5): out-of-scope review findings, filed as pending Tech debt work item
// proposals linked to their change request — the way every System proposes a work item
// (`WorkItemProposals.propose`). A person accepts or declines each on the Work items page; nothing
// is filed until they do, and nothing here ever blocks the change.
//
// Fed by the reviewer's non-blocking out-of-scope findings themselves, at every gate — a single
// cycle's and a cycling one's alike (5.4: the review threads that fed a cycling gate's went). A
// concern a reviewer raises again in a later round of the same gate is filed once.
//
// The proposer is Rogo's built-in "Review follow-ups" System (seeded, `REVIEW_FOLLOW_UPS_SYSTEM_ID`),
// proposing into the change request's own customer.
//
// Before filing, a model writes each finding a short title and a plain summary (CR-12): the batch
// is asked through the `ask.review_follow_up_summary` model use, four at a time, under one 15 s
// deadline, and each finding is then proposed once, in order, with its checked enrichment — the
// summary, the obligation and step lines, the marker line and the finding verbatim — or with
// today's exact draft. A failed, refused, late or thrown enrichment only ever means today's draft.

import { REVIEW_FOLLOW_UPS_SYSTEM_ID, REVIEW_FOLLOW_UPS_SYSTEM_NAME } from '@rogo/api-schemas';
import { oneLine } from '@rogo/api-schemas/primitives';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { SystemActor } from '../../../shared/core/domain/actor.js';
import type { WorkItemProposals } from '../../../work-tracking/core/ports/WorkItemProposals.port.js';
import type { IReviewFollowUps, ReviewFollowUp } from '../ports/ReviewFollowUps.port.js';
import type { ProtocolEntry, ProtocolFinding } from './deliveries.js';
import {
  checkFollowUpSummary,
  composeEnrichedDescription,
  type FollowUpSummary,
  followUpSummaryPrompt,
} from './follow-up-summary.js';

const ROGO = Viewer.rogo('a review files the follow-ups it found');

// The built-in System review follow-ups are proposed as (`prisma/seed.ts`), shared with the web's
// proposal detail, which folds its findings.
export { REVIEW_FOLLOW_UPS_SYSTEM_ID, REVIEW_FOLLOW_UPS_SYSTEM_NAME } from '@rogo/api-schemas';

// One batch's enrichment: one deadline from its start (the use read included), four at a time.
export const ENRICH_DEADLINE_MS = 15_000;
export const ENRICH_WORKERS = 4;

// Where a reviewer's follow-ups are filed: its change request, the step — a cycling gate's own step
// id, so every round of the gate files under one — who raised them, and the gate round they were
// raised in (1 outside a gate that cycles).
export interface FollowUpScope {
  changeRequestId: string;
  stepId: string;
  raisedBy: string;
  round: number;
}

/**
 * The out-of-scope findings of a reviewer's submission, as follow-ups. `earlier`: the gate's
 * deliveries before it — an out-of-scope concern a reviewer of an earlier round already raised
 * (same obligation, anchor and text) is filed then, not again. The ref is the finding's id, and
 * from round 2 on its round too (`c1.r2`): a finding id is the reviewer's, numbered afresh each
 * round, and the proposal's key is one per ref.
 */
export function followUpsOfFindings(
  scope: FollowUpScope,
  findings: readonly ProtocolFinding[],
  earlier: readonly ProtocolEntry[] = [],
): ReviewFollowUp[] {
  const raised = new Set(
    earlier.flatMap((entry) =>
      entry.side === 'reviewer'
        ? entry.findings.filter((f) => f.outOfScope === true).map((f) => concernKey(f))
        : [],
    ),
  );
  return findings
    .filter((finding) => finding.outOfScope === true && !raised.has(concernKey(finding)))
    .map((finding) => ({
      changeRequestId: scope.changeRequestId,
      stepId: scope.stepId,
      ref: scope.round > 1 ? `${finding.id}.r${String(scope.round)}` : finding.id,
      raisedBy: scope.raisedBy,
      obligationId: finding.obligationId ?? null,
      anchor: finding.anchor,
      text: finding.text,
      toHold: finding.toHold ?? null,
    }));
}

// The open findings a person accepts over a review. Out-of-scope findings already filed by
// that reviewer (including the same concern in an earlier round) keep their existing proposal.
export function followUpsFromOverride(
  scope: FollowUpScope,
  findings: readonly ProtocolFinding[],
  earlier: readonly ProtocolEntry[] = [],
): ReviewFollowUp[] {
  const raised = new Set(
    earlier.flatMap((entry) =>
      entry.side === 'reviewer'
        ? entry.findings
            .filter((finding) => finding.outOfScope === true)
            .map((finding) => concernKey(finding))
        : [],
    ),
  );
  return findings.flatMap((finding) => {
    const key = concernKey(finding);
    if (finding.outOfScope === true || raised.has(key)) return [];
    raised.add(key);
    return [
      {
        changeRequestId: scope.changeRequestId,
        stepId: scope.stepId,
        ref: scope.round > 1 ? `${finding.id}.r${String(scope.round)}` : finding.id,
        raisedBy: scope.raisedBy,
        obligationId: finding.obligationId ?? null,
        anchor: finding.anchor,
        text: finding.text,
        toHold: finding.toHold ?? null,
        origin: 'person_override' as const,
      },
    ];
  });
}

// One finding's title and summary from the model; `ok: false` for any answer that is not one.
export type FollowUpSummaryAnswer =
  | { ok: true; value: FollowUpSummary }
  | { ok: false; reason: string };
export type Summarise = (input: {
  prompt: string;
  changeRequestId: string;
}) => Promise<FollowUpSummaryAnswer>;

// What a batch's enrichment came to: numbers only, never a finding's words.
export interface EnrichmentOutcome {
  findings: number;
  enriched: number;
  legacy: number;
  // The findings whose enrichment had not finished when the deadline fired.
  timedOut: number;
  durationMs: number;
}

// The batch's span, as the composition root opens it: one child of the span in force (the
// reviewer step's activity), ended when `run` settles.
export interface EnrichmentSpan {
  outcome(outcome: EnrichmentOutcome): void;
}
export type TraceEnrichment = <T>(run: (span: EnrichmentSpan) => Promise<T>) => Promise<T>;

// A draft's text: what the model may change.
interface DraftText {
  title: string;
  description: string;
}

export interface WorkItemReviewFollowUpsDeps {
  proposals: Pick<WorkItemProposals, 'propose'>;
  // The customer a change request belongs to; null when it is not known.
  customerOf(changeRequestId: string, viewer: Viewer): Promise<string | null>;
  // Reads the summary's model use once for a batch under `signal`, and answers how to ask it.
  summariser(signal: AbortSignal): Promise<Summarise>;
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
  // The batch's span; none when absent.
  traceEnrichment?: TraceEnrichment;
  // ENRICH_DEADLINE_MS, unless a spec says otherwise.
  enrichDeadlineMs?: number;
}

const untraced: TraceEnrichment = (run) =>
  run({
    outcome: () => {
      // No span to set it on.
    },
  });

export class WorkItemReviewFollowUps implements IReviewFollowUps {
  constructor(private readonly deps: WorkItemReviewFollowUpsDeps) {}

  async file(followUps: readonly ReviewFollowUp[]): Promise<void> {
    await this.fileBatch(followUps, false);
  }
  async fileRequired(followUps: readonly ReviewFollowUp[]): Promise<void> {
    await this.fileBatch(followUps, true);
  }
  private async fileBatch(followUps: readonly ReviewFollowUp[], required: boolean): Promise<void> {
    const [first] = followUps;
    if (first === undefined) return;
    const batch = { changeRequestId: first.changeRequestId, stepId: first.stepId };
    const legacy = followUps.map((followUp) => legacyDraft(followUp));
    this.deps.info({ ...batch, findings: followUps.length }, 'review_follow_up.enrichment_started');
    // The drafts are frozen before the first propose: nothing that settles later can change them.
    let enriched: Enriched = { drafts: legacy, enriched: 0, timedOut: 0, durationMs: 0 };
    try {
      enriched = await (this.deps.traceEnrichment ?? untraced)(async (span) => {
        const done = await this.enrichAll(followUps, legacy);
        span.outcome(outcomeOf(done));
        return done;
      });
    } catch {
      // silent-catch-ok: a span that failed to open or close never stops filing; today's drafts
      // are filed, and the batch's outcome line below says none was enriched
    }
    const failed: unknown[] = [];
    for (const [index, followUp] of followUps.entries()) {
      try {
        await this.fileOne(followUp, enriched.drafts.at(index) ?? legacyDraft(followUp));
      } catch (error) {
        failed.push(error);
        this.deps.warn(
          {
            changeRequestId: followUp.changeRequestId,
            stepId: followUp.stepId,
            ref: followUp.ref,
            err: error,
          },
          'review_follow_up.not_filed',
        );
      }
    }
    this.deps.info({ ...batch, ...outcomeOf(enriched) }, 'review_follow_up.enriched');
    if (required && failed.length > 0)
      throw new Error(
        `${String(failed.length)} override follow-up(s) were not filed; retry this override.`,
        { cause: failed[0] },
      );
  }

  // Every finding's enriched draft, or its legacy one. Never throws. One AbortController, one
  // timer and a `settled` flag: when the deadline fires, the batch settles at once — unfinished
  // findings keep their legacy draft, no worker takes another, no late answer is stored — and the
  // timer is cleared and the in-flight asks aborted in `finally`, abandoned work never awaited.
  private async enrichAll(
    followUps: readonly ReviewFollowUp[],
    legacy: readonly DraftText[],
  ): Promise<Enriched> {
    const started = Date.now();
    const controller = new AbortController();
    const results = new Map<number, DraftText>();
    const finished = new Set<number>();
    let settled = false;
    // Read through a call: the flag changes while a task awaits.
    const isSettled = (): boolean => settled;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        settled = true;
        controller.abort();
        resolve();
      }, this.deps.enrichDeadlineMs ?? ENRICH_DEADLINE_MS);
    });
    // The use read is inside the deadline.
    const summarise = this.deps.summariser(controller.signal);
    summarise.catch(() => {
      // silent-catch-ok: every task that awaits it warns review_follow_up.enrichment_failed; a
      // batch that settled first files today's drafts without it
    });
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (!isSettled() && cursor < followUps.length) {
        const index = cursor;
        cursor += 1;
        const followUp = followUps.at(index);
        if (followUp === undefined) return;
        const draft = await this.enrichOne(followUp, summarise, isSettled);
        // A late answer is never stored, and an unfinished finding counts as timed out.
        if (isSettled()) return;
        if (draft !== null) results.set(index, draft);
        finished.add(index);
      }
    };
    try {
      const workers = Array.from({ length: Math.min(ENRICH_WORKERS, followUps.length) }, () =>
        worker(),
      );
      await Promise.race([Promise.allSettled(workers), deadline]);
    } finally {
      settled = true;
      clearTimeout(timer);
      controller.abort();
    }
    return {
      drafts: Object.freeze(legacy.map((draft, index) => results.get(index) ?? draft)),
      enriched: results.size,
      timedOut: followUps.length - finished.size,
      durationMs: Date.now() - started,
    };
  }

  // One finding's enriched draft, or null for today's. Never throws: a thrown summariser or call
  // warns with a fixed classification — the error itself may quote the finding — unless the batch
  // has settled.
  private async enrichOne(
    followUp: ReviewFollowUp,
    summarise: Promise<Summarise>,
    isSettled: () => boolean,
  ): Promise<DraftText | null> {
    let stage = 'summariser_unavailable';
    try {
      const ask = await summarise;
      if (isSettled()) return null;
      stage = 'summarise_threw';
      const answer = await ask({
        prompt: followUpSummaryPrompt(followUp),
        changeRequestId: followUp.changeRequestId,
      });
      // The dependency's check is not trusted: the answer is checked again here.
      if (!answer.ok || checkFollowUpSummary(answer.value) !== null) return null;
      const description = composeEnrichedDescription(followUp, answer.value.summary);
      return description === null ? null : { title: answer.value.title, description };
    } catch {
      if (!isSettled()) {
        this.deps.warn(
          {
            changeRequestId: followUp.changeRequestId,
            stepId: followUp.stepId,
            ref: followUp.ref,
            error: stage,
          },
          'review_follow_up.enrichment_failed',
        );
      }
      return null;
    }
  }

  private async fileOne(followUp: ReviewFollowUp, draft: DraftText): Promise<void> {
    const customerId = await this.deps.customerOf(followUp.changeRequestId, ROGO);
    if (customerId === null) {
      throw new Error(`change request ${followUp.changeRequestId} has no customer`);
    }
    const system: SystemActor = {
      kind: 'system',
      systemId: REVIEW_FOLLOW_UPS_SYSTEM_ID,
      name: REVIEW_FOLLOW_UPS_SYSTEM_NAME,
      customerId,
    };
    await this.deps.proposals.propose(
      system,
      {
        kind: 'tech_debt',
        key: followUpKey(followUp),
        changeRequestId: followUp.changeRequestId,
        proposedBy: followUp.raisedBy.slice(0, 120),
        rationale:
          followUp.origin === 'person_override'
            ? `From a person's override: ${followUp.raisedBy} raised this finding and the person accepted the work as it stands. Accept it to file it as Tech debt, or decline it.`
            : `${followUp.raisedBy} raised this in review as real but outside the change request's ` +
              'scope, so it did not block the change. Accept it to file it as Tech debt, or decline it.',
        draft: {
          title: draft.title,
          description: draft.description,
          // A Tech debt item says what carrying it costs (`kinds.ts`, required). A reviewer judging
          // a change does not measure that; the proposal says so, for the person who accepts it.
          cost: `Not assessed in review: ${followUp.raisedBy} judged it outside the change. Say what carrying it costs when you accept it.`,
          ...(followUp.toHold !== null && { proposedFix: followUp.toHold }),
          ...(followUp.anchor !== null && { foundIn: followUp.anchor.slice(0, 255) }),
        },
      },
      ROGO,
    );
  }
}

interface Enriched {
  drafts: readonly DraftText[];
  enriched: number;
  timedOut: number;
  durationMs: number;
}

function outcomeOf(enriched: Enriched): EnrichmentOutcome {
  return {
    findings: enriched.drafts.length,
    enriched: enriched.enriched,
    legacy: enriched.drafts.length - enriched.enriched,
    timedOut: enriched.timedOut,
    durationMs: enriched.durationMs,
  };
}

/** Today's draft text: what a finding is filed with whenever its enrichment is not. */
export function legacyDraft(followUp: ReviewFollowUp): DraftText {
  return {
    title: `Review follow-up: ${oneLine(followUp.text, 220)}`,
    description: [
      followUp.text,
      followUp.obligationId === null ? null : `Obligation: ${followUp.obligationId}.`,
      `Raised in review step ${followUp.stepId} (${followUp.ref}).`,
      followUp.origin === 'person_override' ? "From a person's override." : null,
    ]
      .filter((line): line is string => line !== null)
      .join('\n\n'),
  };
}

/** The proposal's key: one per change request, step and ref, so filing again files once. */
export function followUpKey(
  followUp: Pick<ReviewFollowUp, 'changeRequestId' | 'stepId' | 'ref'>,
): string {
  return `review/${followUp.changeRequestId}/${safe(followUp.stepId)}/${safe(followUp.ref)}`.slice(
    0,
    200,
  );
}

// A key part in the proposal key's alphabet (letters, digits and . / : _ -).
function safe(part: string): string {
  return part.replaceAll(/[^\w./:-]/g, '-');
}

// What makes two out-of-scope findings one concern: the same obligation, the same anchor (a file's,
// not its line: `src/a.ts:14` is `src/a.ts`) and the same text, case, punctuation and spacing aside.
function concernKey(finding: Pick<ProtocolFinding, 'obligationId' | 'anchor' | 'text'>): string {
  const anchor = (finding.anchor ?? '')
    .trim()
    .replace(/:\d[\d–-]*$/u, '')
    .toLowerCase();
  const text = finding.text
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return [finding.obligationId ?? '', anchor, text].join('\u0000');
}
