'use client';

// `next_to_run` on the Dashboard (_plans/dispatcher-keeps-work-moving.md 4.4): which held change
// request of the customer moves next and how — every one the Dispatcher holds, roots first, each
// with what holds it, the act that would move it and why, and its history — and the one act's
// button. The same service the Dispatcher's pass and the `next_to_run` tool call.
//
// Read when the page opens, on a customer switch and whenever the view moves (`revision`). Shows
// nothing while nothing is held. One line — "Next to run", how many are held, the summary, the
// button — with the held ones folded under it, one line each (its act, its why cut, its history
// folded). The button sends the chosen one's act as this person: their click
// is the act's approval. A redo once code is committed is never sent on its own: with nothing else
// to send, the button sends it with this person's approval (the page says so). A refusal, a failure,
// or nothing sent (the Dispatcher switched off, no new work, another evaluation acting) is shown
// where it was pressed, with its reason.

import type { NextAction, NextCandidate, NextToRunResult } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { changeRequestHref } from '@/change-requests/components/ChangeRequestRef';
import { ActionHistory } from '@/dispatch/components/ActionHistory';
import { ItemOffers } from '@/dispatch/components/in-flight/ItemOffers';
import { runNextToRun } from '@/dispatch/lib/dispatchClient';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';
import { ChevronRightIcon } from '@/shared/components/ui/icons';
import { useBrowserApi } from '@/shared/lib/browserApi';

export function nextActionWords(action: NextAction): string {
  switch (action.kind) {
    case 'start': {
      return 'Start';
    }
    case 'release': {
      return 'Release into implementation';
    }
    case 'resume': {
      return 'Resume';
    }
    case 'redo': {
      return `Redo its ${action.step === 'detailed_design' ? 'detailed design' : 'high-level design'} with main taken in`;
    }
    case 'follow': {
      return 'Moves once its root moves';
    }
    case 'wait': {
      return 'Wait';
    }
    case 'escalate': {
      return `A person decides: ${action.personAction}`;
    }
  }
}

const STATE_WORDS: Record<NextCandidate['state'], string> = {
  held_draft: 'held draft',
  stop_point: 'at its stop point',
  paused: 'paused by the Dispatcher',
};

const HELD_WORDS: Record<NonNullable<NextToRunResult['heldBy']>, string> = {
  switched_off: 'the Dispatcher is switched off for this customer',
  no_new_work: 'no new work may start now',
  lock_busy: 'another evaluation is acting for this customer',
};

// What an act came to, in words.
function actedWords(result: NextToRunResult): {
  tone: 'success' | 'warning' | 'destructive';
  says: string;
} {
  const { acted } = result;
  if (acted === null) {
    const why = result.heldBy === null ? result.summary : HELD_WORDS[result.heldBy];
    return { tone: 'warning', says: `Nothing was sent: ${why}.` };
  }
  if (acted.outcome === 'done') return { tone: 'success', says: result.summary };
  return {
    tone: acted.outcome === 'failed' ? 'destructive' : 'warning',
    says: `${acted.outcome === 'failed' ? 'Failed' : 'Refused'}: ${acted.reason ?? result.summary}`,
  };
}

export function NextToRunPanel({
  customerId,
  revision,
}: {
  readonly customerId: string;
  // Changes when the view moves: read again.
  readonly revision: number;
}) {
  const api = useBrowserApi();
  const [read, setRead] = useState<NextToRunResult | null>(null);
  const [actedAny, setActed] = useState<NextToRunResult | null>(null);
  // Which customer the error is about: a switch must not carry it over.
  const [failed, setFailed] = useState<{ customerId: string; message: string } | null>(null);
  const [sending, setSending] = useState(false);

  const [reads, setReads] = useState(0);
  const reread = (): void => {
    setReads((n) => n + 1);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: reads is the re-read trigger
  useEffect(() => {
    const gone = new AbortController();
    runNextToRun(api, customerId, 'read').then(
      (result) => {
        if (!gone.signal.aborted) setRead(result);
      },
      () => {
        // Best-effort: without a read the panel shows nothing.
      },
    );
    return () => {
      gone.abort();
    };
  }, [api, customerId, revision, reads]);

  // An act's result belongs to the customer it was sent for: after a switch (or one still in flight
  // when the person switched) it is not this panel's, and the new customer's read shows instead.
  const acted = actedAny?.customerId === customerId ? actedAny : null;
  const error = failed?.customerId === customerId ? failed.message : null;
  const shown = acted ?? read;
  // A body that is not this customer's answer (an older api, a stub) reads as nothing held.
  if (
    shown?.customerId !== customerId ||
    !Array.isArray(shown.candidates) ||
    shown.candidates.length === 0
  ) {
    return null;
  }
  // What the button sends: the one that moves alone, else the one awaiting this person's approval.
  const target = read?.chosen ?? read?.awaitingApproval ?? null;
  const chosen = read?.candidates.find((c) => c.changeRequestId === target) ?? null;

  const send = (): void => {
    setSending(true);
    setFailed(null);
    const sentFor = customerId;
    runNextToRun(api, sentFor, 'act').then(
      (result) => {
        setActed(result);
        setSending(false);
      },
      (error_: unknown) => {
        setFailed({
          customerId: sentFor,
          message: errorMessage(error_, 'the act could not be sent'),
        });
        setSending(false);
      },
    );
  };

  const outcome = acted === null ? null : actedWords(acted);

  return (
    <section
      aria-label="Next to run"
      className="flex flex-col gap-1.5 rounded-md border bg-card px-3 py-1.5 text-xs"
      data-testid="next-to-run"
    >
      <div className="flex items-start gap-2">
        <Disclosure
          data-testid="next-to-run-candidates"
          className="group/held min-w-0 flex-1"
          summaryClassName="flex min-h-7 min-w-0 list-none items-center gap-2 [&::-webkit-details-marker]:hidden"
          summary={
            <>
              <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground transition-transform group-open/held:rotate-90 motion-reduce:transition-none" />
              <h2 className="shrink-0 font-medium">Next to run</h2>
              <span className="shrink-0 text-muted-foreground tabular-nums">
                {`${String(shown.candidates.length)} held`}
              </span>
              <span
                className="min-w-0 truncate text-muted-foreground"
                title={shown.summary}
                data-testid="next-to-run-summary"
              >
                {shown.summary}
              </span>
            </>
          }
        >
          <ul className="mt-1 mb-0.5 flex flex-col pl-5">
            {shown.candidates.map((candidate) => (
              <li
                key={candidate.changeRequestId}
                className="flex flex-col gap-0.5 py-1 [&+&]:border-t [&+&]:border-border/70"
                data-testid="next-to-run-candidate"
              >
                <div className="flex min-w-0 items-baseline gap-2">
                  <Link
                    href={changeRequestHref(candidate.changeRequestId)}
                    className="shrink-0 font-medium hover:underline"
                  >
                    {candidate.display}
                  </Link>
                  <span className="shrink-0">{nextActionWords(candidate.action)}</span>
                  <span className="min-w-0 truncate text-muted-foreground" title={candidate.why}>
                    {`${STATE_WORDS[candidate.state]}: ${candidate.why}`}
                  </span>
                  <span className="ml-auto shrink-0">
                    <ActionHistory items={candidate.history} testId="next-to-run-history" />
                  </span>
                </div>
                {candidate.approvalNeeded ? (
                  <p className="text-warning" data-testid="next-to-run-approval">
                    Needs a person’s approval: its code is committed, so it is never redone on its
                    own. Sending it here is your approval; or redo it from{' '}
                    <Link href={changeRequestHref(candidate.changeRequestId)} className="underline">
                      its page
                    </Link>
                    .
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </Disclosure>
        {acted === null && (read?.offers?.length ?? 0) > 0 ? (
          // Its one offer (_plans/next-actions.md 6.3): sent through `act` on the choice shown —
          // refused, with what it offers now, when the choice changed.
          <ItemOffers offers={read?.offers} onDone={reread} />
        ) : null}
        {chosen !== null && acted === null && (read?.offers?.length ?? 0) === 0 ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 shrink-0 px-2.5"
            disabled={sending}
            onClick={send}
            data-testid="next-to-run-act"
          >
            {sending ? 'Sending…' : `${nextActionWords(chosen.action)}: ${chosen.display}`}
          </Button>
        ) : null}
      </div>
      {outcome === null ? null : (
        <Banner tone={outcome.tone} data-testid="next-to-run-outcome">
          {outcome.says}
        </Banner>
      )}
      {error === null ? null : (
        <Banner tone="destructive" data-testid="next-to-run-error">
          {error}
        </Banner>
      )}
    </section>
  );
}
