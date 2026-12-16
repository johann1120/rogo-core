'use client';

// `unblock_cr` beside a stuck change request's banner (_plans/dispatcher-keeps-work-moving.md 4.4):
// what holds it, the act that would move it and why, whether that act needs a person's approval,
// the history of what was already tried — and the act's button. The same service the Dispatcher and
// the `unblock_cr` tool call, so the page and they never disagree.
//
// Read when the page shows the change request stuck (blocked, or stuck in its column), and again
// whenever it moves. Nothing shows when it is not `unblock_cr`'s to act on (a person's turn, a
// pause, a closed run). The button sends the act as this person: their click is the approval a row
// that never acts alone needs, said beside it. A refusal or failure is shown where it was pressed,
// with its reason; nothing was done. `wait`, `escalate` and `none` offer no button: the why says
// what is waited for, or what a person must do.

import type { UnblockAction, UnblockResult } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useEffect, useState } from 'react';
import { runUnblock } from '@/change-requests/lib/unblockClient';
import { ActionHistory } from '@/dispatch/components/ActionHistory';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Disclosure } from '@/shared/components/ui/disclosure';
import type { BrowserApi } from '@/shared/lib/browserApi';

const ACTION_WORDS = new Map<UnblockAction, string>([
  ['resume_interrupted', 'Resume the interrupted step'],
  ['park_resume', 'Resume'],
  ['retry_step', 'Retry the failed step'],
  ['retry_with_feedback', 'Retry the step with the refusal fed in'],
  ['resume_session', 'Resume the capped session'],
  ['merge_resolution', 'Resolve the merge conflict'],
  ['reconcile', 'Reconcile its tickets'],
  ['recover', 'Recover its workflow'],
  ['rerun_step', 'Run the step again'],
  ['wait', 'Wait'],
  ['escalate', 'A person decides'],
  ['none', 'Nothing to do'],
]);

// The actions that send something; the rest only say why.
const NO_ACT: ReadonlySet<UnblockAction> = new Set(['wait', 'escalate', 'none']);

export function unblockActionWords(action: UnblockAction): string {
  return ACTION_WORDS.get(action) ?? action;
}

// The button's words: an act that needs approval says the click is it.
function actLabel(shown: UnblockResult, sending: boolean): string {
  if (sending) return 'Sending…';
  const words = unblockActionWords(shown.action);
  return shown.needsApproval ? `Approve: ${words}` : words;
}

type Outcome = ReturnType<typeof outcomeOf>;

// What an act came to, in words; null for a read.
function outcomeOf(
  result: UnblockResult,
): { tone: 'success' | 'warning' | 'destructive'; says: string } | null {
  const detail = result.outcomeDetail ?? result.why;
  switch (result.outcome) {
    case 'read': {
      return null;
    }
    case 'acted': {
      return { tone: 'success', says: `Sent: ${unblockActionWords(result.action)}. ${detail}` };
    }
    case 'claimed': {
      return { tone: 'warning', says: `Already being sent by another caller: ${detail}` };
    }
    case 'failed': {
      return { tone: 'destructive', says: `It did not take effect: ${detail}` };
    }
    default: {
      return { tone: 'warning', says: `Refused (${result.outcome}), nothing was done: ${detail}` };
    }
  }
}

export function UnblockPanel({
  api,
  crId,
  stuck,
  moved,
}: {
  readonly api: BrowserApi;
  readonly crId: string;
  // Whether the page shows it stuck or blocked: only then is it read.
  readonly stuck: boolean;
  // Changes when the change request moves on: read again.
  readonly moved: string;
}) {
  const [read, setRead] = useState<UnblockResult | null>(null);
  const [acted, setActed] = useState<UnblockResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `moved` is the trigger — the change request moved, so read again
  useEffect(() => {
    if (!stuck) return;
    const gone = new AbortController();
    runUnblock(api, crId, 'read').then(
      (result) => {
        if (!gone.signal.aborted) setRead(result);
      },
      () => {
        // Best-effort: without a read the page shows nothing here.
      },
    );
    return () => {
      gone.abort();
    };
  }, [api, crId, stuck, moved]);

  if (!stuck) return null;
  const shown = acted ?? read;
  if (shown === null || (!shown.mine && acted === null)) return null;

  const send = (): void => {
    setSending(true);
    setError(null);
    runUnblock(api, crId, 'act').then(
      (result) => {
        setActed(result);
        setSending(false);
      },
      (error_: unknown) => {
        setError(errorMessage(error_, 'the act could not be sent'));
        setSending(false);
      },
    );
  };

  return (
    <UnblockView
      shown={shown}
      offersAct={read?.mine === true && !NO_ACT.has(read.action) && acted === null}
      sending={sending}
      onSend={send}
      outcome={acted === null ? null : outcomeOf(acted)}
      error={error}
    />
  );
}

function UnblockView({
  shown,
  offersAct,
  sending,
  onSend,
  outcome,
  error,
}: {
  readonly shown: UnblockResult;
  readonly offersAct: boolean;
  readonly sending: boolean;
  readonly onSend: () => void;
  readonly outcome: Outcome;
  readonly error: string | null;
}) {
  const classLabel = shown.classification?.class ?? null;
  // One line, folded: the act (and its button); the why, the approval note and the history
  // behind it. An outcome or an error stays open: it answers a click.
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1 text-sm" data-testid="unblock-panel">
      <div className="flex flex-wrap items-center gap-2">
        <Disclosure
          className="min-w-0 flex-1"
          summaryClassName="select-none text-muted-foreground"
          summary={
            <>
              <span className="font-medium text-foreground" data-testid="unblock-action">
                {unblockActionWords(shown.action)}
              </span>
              {classLabel === null ? null : (
                <span className="ml-2 text-xs">({classLabel.replaceAll('_', ' ')})</span>
              )}
            </>
          }
        >
          <div className="mt-1 flex flex-col gap-1 pl-3">
            <p className="text-muted-foreground" data-testid="unblock-why">
              {shown.why}
            </p>
            {offersAct && shown.needsApproval ? (
              <p className="text-xs text-muted-foreground" data-testid="unblock-approval">
                Needs a person’s approval: it never acts on its own. Sending it is your approval.
              </p>
            ) : null}
            <ActionHistory items={shown.history} testId="unblock-history" />
          </div>
        </Disclosure>
        {offersAct ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={sending}
            onClick={onSend}
            data-testid="unblock-act"
          >
            {actLabel(shown, sending)}
          </Button>
        ) : null}
      </div>
      {outcome === null ? null : (
        <Banner tone={outcome.tone} data-testid="unblock-outcome">
          {outcome.says}
        </Banner>
      )}
      {error === null ? null : (
        <Banner tone="destructive" data-testid="unblock-error">
          {error}
        </Banner>
      )}
    </div>
  );
}
