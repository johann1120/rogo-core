'use client';

// Every review step — design, plan — rendered for whoever has to act on the
// verdict.
//
// Facts before words: the verdict sentence names the outcome and the count
// that matters, then must-fix/questions/conditions as rows, and the
// obligation list it attested. An approve with nothing to say is the sentence and nothing
// else — no chip row underneath it pretending there is more.

import { asFacts } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import type { ReactNode } from 'react';

import { Banner } from '@/shared/components/ui/banner';
import { Brief } from '@/shared/components/ui/brief';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { Markdown } from '@/shared/components/ui/markdown';
import { Pill } from '@/shared/components/ui/pill';
import {
  AGENT_VOICE,
  levelChip,
  reviewVerdictLabel,
  reviewVerdictMeaning,
} from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import { reviewPayloadOf, verdictPartsOf } from '../../lib/delivery';
import { Verdict, type VerdictTone } from './kit/Verdict';
import { ReviewObligationLedgers } from './ObligationLedger';
import type { PanelFileProps } from './panelFileProps';
import { ReviewFollowUps } from './ReviewFollowUps';
import { ReviewAndFixBlock } from './review/ReviewAndFix';
import { isUnfinalized, Section, str } from './stepPanelKit';
import { ValidationTimeline } from './ValidationTimeline';

// The level the gate told this validator step it is running at
// (`inputData.parameters.assuranceLevel`), a number (1|2|3) — never on the
// payload itself, and never inferred from the activity type string.
const LEVEL_STRING = new Map<number, 'L1' | 'L2' | 'L3'>([
  [1, 'L1'],
  [2, 'L2'],
  [3, 'L3'],
]);

function levelOf(record: PanelFileProps['record']): 'L1' | 'L2' | 'L3' | null {
  const parameters = record?.inputData?.['parameters'];
  if (typeof parameters !== 'object' || parameters === null || Array.isArray(parameters)) {
    return null;
  }
  const told = (parameters as Record<string, unknown>)['assuranceLevel'];
  return typeof told === 'number' ? (LEVEL_STRING.get(told) ?? null) : null;
}

// The design_review gate runs three single-concern validators alongside the
// ordinary reviewer at L2/L3 — the concern is the activity TYPE's own suffix,
// never a payload field: the gate assigned the concern by choosing which
// activity type to run.
function concernOf(activityType: string): string | null {
  if (activityType.endsWith('_security')) return 'security';
  if (activityType.endsWith('_ops')) return 'ops';
  if (activityType.endsWith('_cost')) return 'cost';
  return null;
}

const KIND: Record<string, { tone: string; label: string }> = {
  must_fix: { tone: 'text-destructive', label: 'must fix' },
  question: { tone: 'text-info', label: 'question' },
  suggestion: { tone: 'text-muted-foreground', label: 'suggestion' },
  // Below the review's level: carried into the next level's brief, never sent back
  // (design-levels-adoption 8.1).
  note_down: { tone: 'text-muted-foreground', label: 'passed down' },
};
const KIND_INDEX = new Map(Object.entries(KIND));

const CHECK_AT: Record<string, string> = {
  planning: 'checked in planning',
  final_review: 'checked at final review',
};
const CHECK_AT_INDEX = new Map(Object.entries(CHECK_AT));

const VERDICT_TONE = new Map<string, VerdictTone>([
  ['approve', 'success'],
  ['approved', 'success'],
  ['approve_with_conditions', 'success'],
  ['revise', 'warning'],
  ['rejected', 'warning'],
  ['defer', 'muted'],
  ['hold', 'warning'],
  ['kill', 'destructive'],
]);

function verdictSentence(
  verdictKey: string,
  conditions: readonly Record<string, unknown>[],
  comments: readonly Record<string, unknown>[],
): { verdict: string; qualifier?: string | undefined } {
  if (verdictKey === 'defer' || verdictKey === 'hold' || verdictKey === 'kill') {
    const meaning = reviewVerdictMeaning(verdictKey);
    return {
      verdict: capitalize(reviewVerdictLabel(verdictKey)),
      qualifier: meaning === undefined ? undefined : `: ${meaning}`,
    };
  }
  if (verdictKey.startsWith('approve')) {
    if (conditions.length === 0) return { verdict: 'Approved' };
    return {
      verdict: 'Approved',
      qualifier: ` with ${String(conditions.length)} condition${conditions.length === 1 ? '' : 's'}`,
    };
  }
  if (comments.length === 0) return { verdict: 'Needs revision' };
  return {
    verdict: 'Needs revision',
    qualifier: `: ${String(comments.length)} comment${comments.length === 1 ? '' : 's'}`,
  };
}

function capitalize(word: string): string {
  return word.length === 0 ? word : word.charAt(0).toUpperCase() + word.slice(1);
}

export function ReviewPanel({
  record,
  snapshot,
  crId,
  apiUrl,
  accessToken,
  reviewFlow,
}: PanelFileProps) {
  const flow =
    record?.reviewTurn?.role === 'review' ? (
      <ReviewAndFixBlock
        record={record}
        snapshot={snapshot}
        crId={crId}
        apiUrl={apiUrl}
        accessToken={accessToken}
        reviewFlow={reviewFlow}
      />
    ) : null;
  if (record?.reviewTurn?.outcome === 'revised') {
    return <RevisedReviewPanel record={record} flow={flow} />;
  }
  const payload = reviewPayloadOf(record);
  if (payload === null || str(payload['verdict']) === '') {
    return <ProseReviewPanel record={record} flow={flow} />;
  }
  const unfinalized = isUnfinalized(record);

  const verdictKey = str(payload['verdict']);
  const revisionId = typeof payload['revisionId'] === 'number' ? payload['revisionId'] : null;
  const level = levelOf(record);
  const concern = concernOf(record?.activityType ?? '');
  const comments = list(payload['comments']);
  const conditions = list(payload['conditions']);
  const mustAnswer = list(payload['mustAnswer']);
  const outOfScope = list(payload['acceptedOutOfScope']);
  const mustFix = comments.filter((c) => kindOf(c) === 'must_fix');
  const questions = comments.filter((c) => kindOf(c) === 'question');
  const suggestions = comments.filter((c) => kindOf(c) === 'suggestion');
  const passedDown = comments.filter((c) => kindOf(c) === 'note_down');
  const { verdict, qualifier } = verdictSentence(verdictKey, conditions, mustFix);

  return (
    <div className="space-y-4 text-sm" data-testid="review-panel">
      <Verdict
        tone={VERDICT_TONE.get(verdictKey) ?? 'muted'}
        verdict={verdict}
        qualifier={qualifier}
      />
      <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {level !== null && <Pill className={levelChip(level)}>{level}</Pill>}
        {concern !== null && <span>{concern}</span>}
        {revisionId !== null && <span>revision {revisionId}</span>}
      </p>
      {unfinalized && (
        <Banner tone="warning">
          Verdict accepted but not finalized — the review documents were never rendered and no
          decision was hoisted, so later steps cannot route on this.
        </Banner>
      )}
      {flow}

      <CommentList
        title={`Must fix (${String(mustFix.length)})`}
        hint="Each is anchored to the design section it objects to."
        comments={mustFix}
      />
      <CommentList
        title={`Questions (${String(questions.length)})`}
        hint="Asked of the design, not of you — answering them is the designer's job."
        comments={questions}
      />
      <CommentList
        title={`Passed down (${String(passedDown.length)})`}
        hint="Below this review's level: carried into the next level's brief, never sent back."
        comments={passedDown}
      />
      <OutOfScope items={outOfScope} />
      {/* The reviewer's own run before its verdict reached the gate: its refused submits (an
          attestation refused for want of a reason, say) and the accepted one
          (in-session-doer-validation 11.4). Nothing when it went through none. */}
      <ValidationTimeline record={record} />
      {/* Every producer list this review attested, its word on each obligation beside the
          doer's answer (design-review-convergence 7.8). A review stored before the ledger shows
          the documents it did not hold the work to, as before. */}
      <ReviewObligationLedgers
        record={record}
        snapshot={snapshot}
        crId={crId}
        apiUrl={apiUrl}
        accessToken={accessToken}
      />
      {/* The follow-ups it raised at its gate: outside this change, for a person to accept or
          decline on the Work items page (design-review-convergence 8.5). */}
      <ReviewFollowUps record={record} snapshot={snapshot} />

      {conditions.length > 0 && (
        <Section
          title={`Conditions (${String(conditions.length)})`}
          hint="Approval holds only if each is discharged at its checkpoint."
        >
          <ul className="space-y-1.5">
            {conditions.map((c, i) => (
              <li key={str(c['id'], String(i))} className="flex items-start gap-2">
                <span className="shrink-0 text-xs text-info">
                  {CHECK_AT_INDEX.get(str(c['checkAt'], 'final_review')) ?? 'checked later'}
                </span>
                <div className="min-w-0">
                  <div>{str(c['condition'])}</div>
                  <div className="text-xs text-muted-foreground">{str(c['id'])}</div>
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {suggestions.length > 0 && (
        <Disclosure
          className="rounded border"
          summaryClassName="px-2 py-1.5 text-xs font-medium text-muted-foreground"
          summary={`Suggestions (${String(suggestions.length)})`}
        >
          <ul className="space-y-2 border-t p-2">
            {suggestions.map((c, i) => (
              <li key={str(c['id'], String(i))}>
                <Anchor comment={c} />
                <Brief items={asFacts(c['comment'])} className={cn('mt-0.5 block', AGENT_VOICE)} />
              </li>
            ))}
          </ul>
        </Disclosure>
      )}

      {mustAnswer.length > 0 && (
        <Disclosure
          className="rounded border"
          summaryClassName="px-2 py-1.5 text-xs font-medium text-muted-foreground"
          summary={`Open questions answered (${String(mustAnswer.length)})`}
        >
          <ul className="space-y-1.5 border-t p-2">
            {mustAnswer.map((a, i) => (
              <li key={str(a['questionId'], String(i))}>
                <div className="font-mono text-xs text-muted-foreground">
                  {str(a['questionId'])}
                </div>
                {/* A list since 2026-09-25; a verdict stored before holds a
                    string, which `asFacts` reads as a one-entry list. */}
                <Brief items={asFacts(a['answer'])} className={cn('block', AGENT_VOICE)} />
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
    </div>
  );
}

function OutOfScope({ items }: { readonly items: readonly Record<string, unknown>[] }) {
  if (items.length === 0) return null;
  return (
    <Section
      title={`Accepted as out of scope (${String(items.length)})`}
      hint="Each is a requirement this plan deliberately does not cover, and who said so."
    >
      <ul className="space-y-1.5">
        {items.map((item, i) => (
          <li key={str(item['id'], String(i))} className="flex items-start gap-2">
            <span className="shrink-0 text-xs text-warning">{str(item['id'])}</span>
            <div className="min-w-0">{str(item['reason'])}</div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function RevisedReviewPanel({
  record,
  flow,
}: {
  readonly record: PanelFileProps['record'];
  readonly flow: ReactNode;
}) {
  const level = levelOf(record);
  return (
    <div className="space-y-4 text-sm" data-testid="review-panel">
      <Verdict
        tone="info"
        verdict="Corrected the design"
        qualifier=": this review approved nothing. A different reviewer checks its revision next."
      />
      {level !== null && (
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Pill className={levelChip(level)}>{level}</Pill>
        </p>
      )}
      {flow}
      <ValidationTimeline record={record} />
    </div>
  );
}

function ProseReviewPanel({
  record,
  flow,
}: {
  readonly record: PanelFileProps['record'];
  readonly flow: ReactNode;
}) {
  const verdict = verdictPartsOf(record);
  const decision = str(verdict?.decision);
  const comments = str(verdict?.comments);
  if (decision === '') {
    const none = (
      <p className="text-sm text-muted-foreground">
        No verdict yet — this review hasn&apos;t produced one.
      </p>
    );
    if (flow === null) return none;
    return (
      <div className="space-y-3 text-sm">
        {none}
        {flow}
      </div>
    );
  }
  const level = levelOf(record);
  const concern = concernOf(record?.activityType ?? '');
  return (
    <div className="space-y-3 text-sm" data-testid="review-panel">
      <Verdict
        tone={VERDICT_TONE.get(decision) ?? 'muted'}
        verdict={decision === 'approved' ? 'Approved' : 'Needs revision'}
      />
      <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {level !== null && <Pill className={levelChip(level)}>{level}</Pill>}
        {concern !== null && <span>{concern}</span>}
      </p>
      {flow}
      {comments !== '' && (
        <Section title="What the reviewer said">
          <div className={AGENT_VOICE}>
            <Markdown source={comments} />
          </div>
        </Section>
      )}
      <ValidationTimeline record={record} />
    </div>
  );
}

function Anchor({ comment }: { readonly comment: Record<string, unknown> }) {
  const doc = str(comment['doc']);
  const section = str(comment['sectionId']);
  // A plan review comment points at a phase, or one step of it (`P2.S1`).
  const step = str(comment['stepId']);
  const phase = str(comment['phaseId']);
  if (doc === '' && section === '' && phase === '') return null;
  return (
    <div className="font-mono text-xs text-muted-foreground">
      {phase === '' ? '' : phase}
      {phase === '' || step === '' ? '' : `.${step}`}
      {doc}
      {section === '' ? '' : ` § ${section}`}
    </div>
  );
}

function CommentList({
  title,
  hint,
  comments,
}: {
  readonly title: string;
  readonly hint: string;
  readonly comments: readonly Record<string, unknown>[];
}) {
  if (comments.length === 0) return null;
  return (
    <Section title={title} hint={hint}>
      <ul className="space-y-2">
        {comments.map((c, i) => {
          const kind = KIND_INDEX.get(kindOf(c));
          return (
            <li key={str(c['id'], String(i))} className="border-b pb-2 last:border-b-0">
              <div className="flex flex-wrap items-center gap-2">
                {kind !== undefined && (
                  <span className={`text-xs font-medium ${kind.tone}`}>{kind.label}</span>
                )}
                <Anchor comment={c} />
              </div>
              {/* A list since 2026-09-24; a comment stored before that is one
                  string, which `asFacts` reads as a one-entry list. */}
              <Brief
                items={asFacts(c['comment'])}
                className={cn('mt-1 block whitespace-pre-wrap text-foreground', AGENT_VOICE)}
              />
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function kindOf(comment: Record<string, unknown>): string {
  return str(comment['kind'], 'must_fix');
}

function rec(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((v): v is Record<string, unknown> => rec(v) !== null)
    : [];
}
