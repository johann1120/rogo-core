'use client';

// "Checks before it delivered" (in-session-doer-validation 11.4) — on a doer's card, what its run
// went through before the work reached a reviewer, in order: each refused submit with the codes
// its refusal named ("› reason" opens the refusal, and the last one's text as the model was shown
// it), each ready-for-review turn with its questions and the doer's answers, each round of the
// independent judge with its calls ("› round" opens the calls: obligation, call, sentence, quote,
// and the doer's reply), every follow-up a bound dropped, then the accepted submit — numbered by
// the run's own count of its submits, with the resubmits a check led to. The header counts what an
// operator asks first: refused, changed, judged and fixed.
//
// Generic: any record carrying these fields (`validationTimelineOf`) — the doer panels and the
// review cards mount it alike, so a reviewer's refused submits show on its own card. A run with
// no checks shows nothing — no empty section.

import { countOf } from '@rogo/api-schemas/primitives';
import { useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { Dialog } from '@/shared/components/ui/dialog';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { Markdown } from '@/shared/components/ui/markdown';
import { Pill } from '@/shared/components/ui/pill';
import {
  AGENT_VOICE,
  evidenceCheckChip,
  judgeCallChip,
  obligationLevelChip,
  readyCheckChip,
} from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import type { ActivityRecordRow } from '../../lib/snapshotTypes';
import type { SubmitRefusal } from '../../lib/validationRecord';
import { CarriedFromPill, shortRecordId } from './CarriedFromPill';
import { EvidenceFold } from './EvidenceFold';
import { foldedBody, obligationTextOf } from './obligationTitles';
import { FOLD_HEADING, Fold, Section } from './stepPanelKit';
import {
  type CallAftermath,
  type ReadyQuestion,
  type RoundCall,
  submitTallyLine,
  type TimelineCounts,
  type TimelineEntry,
  validationTimelineOf,
} from './validationTimelineModel';

function words(value: string): string {
  return value.replaceAll('_', ' ');
}

/** The header's counts, as one line. */
export function timelineCountsLine(counts: TimelineCounts): string {
  const judged = [`${String(counts.judged)} judged`];
  if (counts.judged > 0) judged.push(`${String(counts.fixed)} fixed`);
  if (counts.replied > 0) judged.push(`${String(counts.replied)} answered`);
  return [
    `${String(counts.refused)} refused`,
    `${String(counts.changed)} changed`,
    judged.join(', '),
    ...(counts.carried > 0 ? [`${String(counts.carried)} carried`] : []),
  ].join(' · ');
}

export function ValidationTimeline({
  record,
  folded = false,
}: {
  readonly record: ActivityRecordRow | null;
  // Closed until opened, under the same title — a step panel that leads with its own result.
  readonly folded?: boolean;
}) {
  const model = validationTimelineOf(record);
  if (model === null) return null;
  const body = (
    <>
      <p className="text-xs text-muted-foreground" data-testid="validation-timeline-counts">
        {timelineCountsLine(model.counts)}
      </p>
      <ol className="space-y-1 border-l pl-3 text-xs">
        {model.entries.map((entry, i) => (
          <li key={entryKey(entry, i)} data-testid="validation-entry" data-kind={entry.kind}>
            <EntryLine entry={entry} />
          </li>
        ))}
      </ol>
    </>
  );
  return (
    <div data-testid="validation-timeline">
      {folded ? <Fold title={TITLE}>{body}</Fold> : <Section title={TITLE}>{body}</Section>}
    </div>
  );
}

const TITLE = 'Checks before it delivered';

function entryKey(entry: TimelineEntry, i: number): string {
  switch (entry.kind) {
    case 'refused': {
      return `refused-${String(entry.refusal.n)}`;
    }
    case 'judge_round': {
      return `round-${String(entry.round.round)}`;
    }
    case 'judge_carried': {
      return `carried-${entry.from}`;
    }
    case 'dropped': {
      return `dropped-${entry.dropped.checkId}-${entry.at}`;
    }
    case 'ready_check': {
      return `ready-${entry.at}-${String(i)}`;
    }
    case 'self_review': {
      return `self-review-${entry.at}`;
    }
    case 'accepted': {
      return 'accepted';
    }
  }
}

function EntryLine({ entry }: { readonly entry: TimelineEntry }) {
  switch (entry.kind) {
    case 'refused': {
      return <RefusedLine refusal={entry.refusal} text={entry.text} />;
    }
    case 'ready_check': {
      return <ReadyCheckLine questions={entry.questions} asked={entry.asked} />;
    }
    case 'self_review': {
      return (
        <span className="text-muted-foreground">
          Self-review — asked once to look at its own changes again before the independent review
        </span>
      );
    }
    case 'judge_round': {
      return (
        <JudgeRoundLine
          round={entry.round.round}
          exchange={entry.round.exchange}
          calls={entry.calls}
        />
      );
    }
    case 'judge_carried': {
      return <JudgeRoundLine round={null} carriedFrom={entry.from} calls={entry.calls} />;
    }
    case 'dropped': {
      return (
        <span className="text-muted-foreground">
          Follow-up dropped —{' '}
          <span className="font-mono text-foreground">{entry.dropped.checkId}</span> never reached
          the doer: the {entry.dropped.bound === 'host' ? "host's" : "runner's"} follow-up bound was
          spent
        </span>
      );
    }
    case 'accepted': {
      const tally = submitTallyLine(entry.submits);
      return (
        <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <Pill className={evidenceCheckChip('passed')}>accepted</Pill>
          <span className="text-foreground" data-testid="validation-accepted">
            {entry.submits.accepted === null
              ? 'Submit accepted'
              : `Submit ${String(entry.submits.accepted)} accepted`}
          </span>
          {tally !== null && (
            <span className="text-muted-foreground" data-testid="validation-submit-tally">
              · {tally}
            </span>
          )}
        </span>
      );
    }
  }
}

// A ghost link that opens a dialog: "› reason", "› round".
function OpenLink({ label, onOpen }: { readonly label: string; readonly onOpen: () => void }) {
  return (
    <Button variant="ghost" className="h-auto p-0 text-xs text-info" onClick={onOpen}>
      › {label}
    </Button>
  );
}

function RefusedLine({
  refusal,
  text,
}: {
  readonly refusal: SubmitRefusal;
  readonly text: string | null;
}) {
  const [open, setOpen] = useState(false);
  const what =
    refusal.kind === 'schema' ? 'the payload did not match the schema' : 'the gate refused it';
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
      <Pill className={evidenceCheckChip('refused')}>refused</Pill>
      <span className="text-foreground">Submit {refusal.n} refused</span>
      {refusal.codes.length > 0 && (
        <span className="text-muted-foreground">
          —{' '}
          <span className="font-mono" data-testid="validation-refusal-codes">
            {refusal.codes.join(', ')}
          </span>
        </span>
      )}
      <OpenLink
        label="reason"
        onOpen={() => {
          setOpen(true);
        }}
      />
      <Dialog
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        title={`Submit ${String(refusal.n)} refused`}
        data-testid="validation-refusal-dialog"
      >
        <div className="max-w-xl space-y-2 text-xs">
          <p className="text-foreground">Refused because {what}.</p>
          {refusal.codes.length > 0 && (
            <div>
              <div className={FOLD_HEADING}>Codes</div>
              <ul className="font-mono text-foreground">
                {refusal.codes.map((code) => (
                  <li key={code}>{code}</li>
                ))}
              </ul>
            </div>
          )}
          {refusal.issues.length > 0 && (
            <div>
              <div className={FOLD_HEADING}>Fields</div>
              <ul className="text-muted-foreground">
                {refusal.issues.map((issue) => (
                  <li key={`${issue.path}|${issue.code}`}>
                    <span className="font-mono text-foreground">{issue.path || '(payload)'}</span> ·{' '}
                    {words(issue.code)}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {refusal.obligationIds.length > 0 && (
            <div>
              <div className={FOLD_HEADING}>Obligations named</div>
              <ul className="font-mono text-foreground">
                {refusal.obligationIds.map((id) => (
                  <li key={id}>{id}</li>
                ))}
              </ul>
            </div>
          )}
          {text === null ? (
            <p className="text-muted-foreground">
              Only the last refusal&apos;s text is kept; this one is its codes.
            </p>
          ) : (
            <div>
              <div className={FOLD_HEADING}>What the model was told</div>
              <p
                className="whitespace-pre-wrap text-foreground"
                data-testid="validation-refusal-text"
              >
                {text}
              </p>
            </div>
          )}
        </div>
      </Dialog>
    </span>
  );
}

function ReadyCheckLine({
  questions,
  asked,
}: {
  readonly questions: readonly ReadyQuestion[];
  readonly asked: boolean;
}) {
  const changed = questions.filter((q) => q.answer?.outcome === 'changed').length;
  const must = questions.filter((q) => q.level === 'must').length;
  const ofMust = must > 0 ? ` (${String(must)} must)` : '';
  const head = asked
    ? `Ready check — ${String(questions.length)} asked${ofMust}, ${String(changed)} changed`
    : `Ready check — ${String(questions.length)} answered, ${String(changed)} changed`;
  return (
    <Disclosure
      summaryClassName="text-foreground"
      summary={<span data-testid="validation-ready-check">{head}</span>}
    >
      <ul className="mt-1 space-y-1" data-testid="validation-ready-questions">
        {questions.map((question) => (
          <li key={question.ref} className="space-y-0.5" data-testid="validation-ready-question">
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <code className="break-all font-mono text-foreground">{question.ref}</code>
              {question.level !== undefined && (
                <Pill className={obligationLevelChip(question.level)}>{question.level}</Pill>
              )}
              {question.answer === null ? (
                <span className="text-muted-foreground">no answer</span>
              ) : (
                <Pill className={readyCheckChip(question.answer.outcome)}>
                  {question.answer.outcome}
                </Pill>
              )}
            </span>
            {question.subject !== undefined && question.subject !== '' && (
              <div className="text-foreground" data-testid="validation-ready-subject">
                {question.subject}
              </div>
            )}
            {question.answer !== null && (
              <div className="text-muted-foreground">{question.answer.proof}</div>
            )}
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

const AFTERMATH = new Map<CallAftermath, string>([
  ['fixed', 'fixed'],
  ['replied', 'answered'],
  ['never_told', 'never told'],
  ['open', 'not answered'],
]);

// One round of this run's judge — or, with `carriedFrom`, the calls a revise carried from its
// base (3.3): made in that record's run, shown as carried, never as a round of this one.
function JudgeRoundLine({
  round,
  exchange,
  calls,
  carriedFrom,
}: {
  readonly round: number | null;
  readonly exchange?: 'sent' | 'dropped' | undefined;
  readonly calls: readonly RoundCall[];
  readonly carriedFrom?: string;
}) {
  const [open, setOpen] = useState(false);
  const problems = calls.filter((call) => call.aftermath !== null);
  const notChecked = calls.filter((call) => call.entry.result === 'not_checked').length;
  const title =
    carriedFrom === undefined
      ? `Judge round ${String(round ?? '')}`
      : `Judge calls carried from ${shortRecordId(carriedFrom)}`;
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
      {carriedFrom === undefined ? (
        <span className="text-foreground">
          Judge round {round} — {countOf(calls.length, 'answer', 'answers')}
        </span>
      ) : (
        <span className="inline-flex items-center gap-1.5" data-testid="validation-judge-carried">
          <CarriedFromPill from={carriedFrom} />
          <span className="text-foreground">
            {countOf(calls.length, 'answer keeps its', 'answers keep their')} judgement — not judged
            again in this run
          </span>
        </span>
      )}
      {problems.map((call) => (
        <span
          key={call.entry.obligationId}
          className="inline-flex items-center gap-1"
          data-testid="validation-judge-problem"
        >
          <code className="font-mono text-foreground">{call.entry.obligationId}</code>
          <Pill className={judgeCallChip(call.entry.call ?? call.entry.result)}>
            {words(call.entry.call ?? call.entry.result)}
          </Pill>
          {call.aftermath !== null && (
            <span className="text-muted-foreground">→ {AFTERMATH.get(call.aftermath)}</span>
          )}
        </span>
      ))}
      {problems.length === 0 && notChecked < calls.length && (
        <span className="text-muted-foreground">all supported</span>
      )}
      {notChecked > 0 && <span className="text-muted-foreground">{notChecked} not checked</span>}
      {exchange === 'dropped' && (
        <span className="text-warning">a follow-up bound kept it from the doer</span>
      )}
      {calls.length > 0 && (
        <OpenLink
          label="round"
          onOpen={() => {
            setOpen(true);
          }}
        />
      )}
      <Dialog
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        title={title}
        size="wide"
        data-testid="validation-round-dialog"
      >
        <ul className="space-y-3 text-xs">
          {calls.map((call) => (
            <RoundCallItem key={call.entry.obligationId} call={call} />
          ))}
        </ul>
      </Dialog>
    </span>
  );
}

function RoundCallItem({ call }: { readonly call: RoundCall }) {
  const { entry, obligation, reply } = call;
  const text = obligation === null ? null : obligationTextOf(obligation);
  const body = text === null ? null : foldedBody(text.title, text.body);
  return (
    <li className="space-y-1" data-testid="validation-round-call">
      <div className="flex flex-wrap items-center gap-1.5">
        <code className="break-all font-mono text-foreground">{entry.obligationId}</code>
        <Pill className={obligationLevelChip(entry.level)}>{entry.level}</Pill>
        <Pill className={judgeCallChip(entry.result)}>{words(entry.result)}</Pill>
        {entry.carriedFrom !== undefined && <CarriedFromPill from={entry.carriedFrom} />}
        {entry.result === 'dropped' && entry.call !== undefined && (
          <span className="text-muted-foreground">
            called {words(entry.call)}, never told to the doer
          </span>
        )}
        {entry.result === 'not_checked' && entry.reason !== undefined && (
          <span className="text-muted-foreground">{words(entry.reason)}</span>
        )}
      </div>
      {entry.result === 'not_checked' && entry.detail !== undefined && entry.detail !== '' && (
        <div className="break-all text-muted-foreground" data-testid="validation-round-detail">
          {entry.detail}
        </div>
      )}
      {entry.result === 'not_checked' && entry.evidence !== undefined && (
        <EvidenceFold
          evidence={entry.evidence}
          summary="The judge’s reply"
          testId="validation-round-evidence"
        />
      )}
      {text !== null && text.title !== '' && (
        <div className="text-foreground" data-testid="validation-round-title">
          {text.title}
        </div>
      )}
      {body !== null && (
        <Disclosure
          summary="Rule"
          summaryClassName="text-muted-foreground"
          data-testid="validation-round-body"
        >
          <Markdown source={body} className="mt-1 text-xs" />
        </Disclosure>
      )}
      {entry.locator !== '' && (
        <div className="break-all font-mono text-muted-foreground">{entry.locator}</div>
      )}
      {entry.sentence !== undefined && entry.sentence !== '' && (
        <div className={cn(AGENT_VOICE, 'text-foreground')}>{entry.sentence}</div>
      )}
      {entry.quote !== undefined && entry.quote !== '' && (
        <div className="border-l-2 pl-2 text-muted-foreground">{entry.quote}</div>
      )}
      {reply !== null && (
        <div className={cn(AGENT_VOICE, 'text-foreground')} data-testid="validation-round-reply">
          <span className="text-muted-foreground">Doer replied: </span>
          {reply}
        </div>
      )}
      {entry.model !== undefined && (
        <div className="text-muted-foreground">
          judged by {entry.model}
          {entry.family === undefined ? '' : ` (${entry.family})`}
        </div>
      )}
    </li>
  );
}
