'use client';

// The row under the run's conversation (_plans/run-thread-as-conversation.md, Phase 3): what a
// person may do with the run besides typing, in the order it happens. Typing is the step-in — the
// composer above sends the first message, and the run stops at its next tool boundary — so there
// is no Step in button.
//
//   running      "Ask a copy" where the harness forks (talk with a copy; the run goes on); why a
//                run cannot be stepped into, when it cannot
//   stopping     "Stopping after the current tool call…", with Withdraw
//   waiting      "Stopped; waiting for the other reviewers" — nothing to press until the change
//                request is parked on the step-in
//   parked       Continue: the step runs again from where it stopped, with the chat (and what is
//                in the composer) in its context; in a review round, the reviewers run first
//   carrying on  the step is running again
//
// Presentational: `useStepInConversation` fetches and acts.

import type { StepInOffer } from '@rogo/api-schemas';

import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';

import type { StepInBarState } from './stepInState';

export interface StepInBarProps {
  readonly state: StepInBarState;
  readonly offer: StepInOffer | null;
  // In a review gate: the carried-on step waits for the round's reviewers.
  readonly inGate?: boolean;
  readonly busy?: boolean;
  readonly error?: string | null;
  // The first message the run cannot answer (its harness holds no chat, or the chat was refused):
  // offered as what the run carries on with.
  readonly carryOnText?: string | null;
  readonly onAskCopy: () => void;
  readonly onWithdraw: () => void;
  readonly onCarryOn: () => void;
}

export function StepInBar(props: StepInBarProps) {
  const { state, error = null } = props;
  if (state.kind === 'none') return null;
  return (
    <section aria-label="Step in" className="flex flex-col gap-2" data-testid="step-in-bar">
      <BarBody {...props} />
      {error === null ? null : (
        <Banner tone="destructive" role="alert">
          {error}
        </Banner>
      )}
    </section>
  );
}

function BarBody(props: StepInBarProps) {
  const { state, busy = false } = props;
  switch (state.kind) {
    case 'offer': {
      return <Offer {...props} />;
    }
    case 'stopping': {
      return (
        <div className="flex flex-wrap items-center gap-2 text-sm" data-state="stopping">
          <span role="status" className="text-muted-foreground">
            Stopping after the current tool call…
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={props.onWithdraw}
            title="Let the run go on; your message goes back into the box"
          >
            Withdraw
          </Button>
        </div>
      );
    }
    case 'waiting': {
      return (
        <p className="text-sm" data-state="waiting">
          <span role="status" className="text-muted-foreground">
            Stopped; waiting for the other reviewers.
          </span>
        </p>
      );
    }
    case 'parked': {
      return <Parked {...props} />;
    }
    case 'carrying_on': {
      return (
        <p role="status" className="text-sm text-muted-foreground" data-state="carrying_on">
          Carried on: the step is running again with what you said.
        </p>
      );
    }
    case 'none': {
      return null;
    }
  }
}

function Offer({ offer, busy = false, onAskCopy }: StepInBarProps) {
  if (offer === null) return null;
  const reason = offer.stepIn ? null : offer.reason;
  if (!offer.copy && reason === null && offer.chat) return null;
  return (
    <div className="flex flex-wrap items-center gap-2" data-state="offer">
      {reason === null ? null : <span className="text-xs text-muted-foreground">{reason}</span>}
      {offer.stepIn && !offer.chat && (
        <span className="text-xs text-muted-foreground">
          A run on this harness cannot be talked to once stopped: what you send is what it carries
          on with.
        </span>
      )}
      {offer.copy && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="ml-auto"
          disabled={busy}
          onClick={onAskCopy}
          title="Talk with a copy of the run; the run itself goes on"
        >
          Ask a copy
        </Button>
      )}
    </div>
  );
}

function Parked({ busy = false, inGate = false, carryOnText = null, onCarryOn }: StepInBarProps) {
  return (
    <div className="flex flex-col gap-2" data-state="parked">
      {carryOnText === null ? null : (
        <p className="text-sm" data-testid="step-in-carry-on-offer">
          This run cannot answer; send{' '}
          <q className="whitespace-pre-wrap text-muted-foreground">{carryOnText}</q> as what it
          should do next?
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">
          {inGate
            ? 'The step runs again from where it stopped, after the round’s reviewers.'
            : 'The step runs again from where it stopped, remembering the chat.'}
        </span>
        <Button
          type="button"
          size="sm"
          className="ml-auto"
          disabled={busy}
          onClick={onCarryOn}
          title="Carry the run on, with what is in the box (if anything)"
        >
          Continue
        </Button>
      </div>
    </div>
  );
}
