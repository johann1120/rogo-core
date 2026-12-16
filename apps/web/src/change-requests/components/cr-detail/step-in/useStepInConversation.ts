'use client';

// A person and a running headless step, as one conversation (_plans/run-thread-as-conversation.md,
// Phase 3): the run's `headless_run` conversation from the first moment, its composer following
// the step-in. The first message steps in — the run stops at its next tool boundary — and waits in
// an outbox until the run has stopped and the change request is parked on it; then it is posted,
// and the stopped run answers. Continue carries the run on with the chat in its context.
//
// The logic only; the run's one view (`RunView`) renders it, docked on the step's card or in its own
// window. Everything is asked of the server: what may be done with the run (`offer`) is read again
// when the run's record or the change request moves, and after each act; the change request's
// step-ins are the view's read (it finds the run's current record by them), asked for again after
// each act.
//
// The outbox: the message and a client-made id (`l-<uuid>`), kept in localStorage under the
// conversation until the post is accepted, so a reload, or the other window, posts it under the
// same id — the server skips an id it already has (`ConversationService`'s duplicate check), so it
// is never a second message. While it waits it shows as the person's bubble, "Sent when the run
// stops…". A refusal that passes (`NO_HOLD`: the hold is not open yet; a 5xx: no slot of the
// subscription free) is tried again on a bounded backoff while the run stays parked; one that will
// not (`NOT_RESUMABLE`, `NOT_AVAILABLE`), or a harness that cannot be talked to once stopped
// (`offer.chat === false`), offers the message as what the run carries on with.

import type { StepInOffer, StepInWire } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  composerDraftKey,
  restoreComposerDraft,
} from '@/agent-execution/components/agent-session/composerDraft';
import { projectSession } from '@/agent-execution/components/agent-session/projection';
import { postConversationMessage } from '@/agent-execution/components/conversation/conversationClient';
import {
  type ConversationApi,
  type Deliver,
  useConversation,
} from '@/agent-execution/components/conversation/useConversation';
import {
  readStoredString,
  useStoredString,
  writeStoredString,
} from '@/shared/hooks/useStoredString';
import { BrowserApiError, useBrowserApi } from '@/shared/lib/browserApi';

import { runThreadKey } from '../../../lib/runThreadClient';
import {
  carryOn,
  fetchStepInOffer,
  requestStepIn,
  withdrawStepIn,
} from '../../../lib/stepInClient';
import { openCopiesOf, type StepInBarState, stepInBarState } from './stepInState';

// The first message, waiting for the run to stop. `refused` says why the run cannot take it as a
// chat message: it is then offered as the carry-on message.
export interface OutboxEntry {
  readonly text: string;
  readonly localId: string;
  readonly ts: string;
  readonly refused?: string;
}

export function outboxKey(conversationId: string): string {
  return `rogo.stepin.outbox.${conversationId}`;
}

function parseOutbox(raw: string | null): OutboxEntry | null {
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as Partial<OutboxEntry>;
    if (typeof value.text !== 'string' || typeof value.localId !== 'string') return null;
    return {
      text: value.text,
      localId: value.localId,
      ts: typeof value.ts === 'string' ? value.ts : new Date(0).toISOString(),
      ...(typeof value.refused === 'string' && { refused: value.refused }),
    };
  } catch {
    return null;
  }
}

function writeOutbox(conversationId: string, entry: OutboxEntry | null): void {
  writeStoredString(outboxKey(conversationId), entry === null ? null : JSON.stringify(entry));
}

// What the composer does in each state (the plan's 3.1 table).
//   step_in   running, a step-in on offer: Send steps in and the message waits in the outbox
//   chat      parked, the stopped run answers: Send is a chat message
//   carry_on  parked, the run cannot be talked to: Send carries it on with the message
//   read_only nothing can be typed now — and until the offer is read: the step-ins (the view's)
//             can say the run is parked before the offer says whether it can be talked to, and
//             that is not a run that cannot be
export type ComposerMode = 'step_in' | 'chat' | 'carry_on' | 'read_only';

export function composerModeOf(state: StepInBarState, offer: StepInOffer | null): ComposerMode {
  if (offer === null) return 'read_only';
  if (state.kind === 'offer') return offer.stepIn ? 'step_in' : 'read_only';
  if (state.kind === 'parked') return offer.chat ? 'chat' : 'carry_on';
  return 'read_only';
}

// A refusal of the outbox's post: passing (tried again), final (offered as the carry-on message),
// or anything else ("Not sent", with Retry).
function refusalOf(error: unknown): 'passing' | 'final' | 'other' {
  if (!(error instanceof BrowserApiError)) return 'other';
  if (error.code === 'NO_HOLD' || error.status >= 500) return 'passing';
  if (error.code === 'NOT_RESUMABLE' || error.code === 'NOT_AVAILABLE') return 'final';
  return 'other';
}

// The backoff between tries of a passing refusal, and how many before the message is offered as
// the carry-on message instead.
export const RETRY_DELAYS_MS: readonly number[] = [1000, 2000, 4000, 8000, 15_000, 30_000, 30_000];

// The first message the run cannot answer (its harness holds no chat, or the chat was refused for
// good), offered once it is parked as what it carries on with; null otherwise.
export function carryOnTextOf(
  run: Pick<StepInConversation, 'state' | 'outbox' | 'pending' | 'mode'>,
): string | null {
  const { outbox } = run;
  if (run.state.kind !== 'parked' || outbox === null || !run.pending) return null;
  return outbox.refused !== undefined || run.mode === 'carry_on' ? outbox.text : null;
}

export interface StepInConversationInput {
  readonly crId: string;
  readonly crStatus: string;
  readonly record: { readonly id: string; readonly status: string };
  // Who the run is ("Solution architect").
  readonly roleName: string;
  // The run's `headless_run` conversation: the view's.
  readonly conversationId: string;
  // The change request's step-ins, as the view read them; `reread` asks for them again.
  readonly stepIns: readonly StepInWire[];
  readonly reread: () => void;
}

export interface StepInConversation {
  readonly state: StepInBarState;
  readonly offer: StepInOffer | null;
  readonly conversationId: string;
  // The run's conversation, with the outbox's bubble in its thread while it waits.
  readonly conversation: ConversationApi;
  readonly mode: ComposerMode;
  readonly outbox: OutboxEntry | null;
  // The outbox's bubble is the controller's own (not yet handed to the conversation).
  readonly pending: boolean;
  // The person's open copies of this run.
  readonly copies: readonly StepInWire[];
  readonly busy: boolean;
  readonly error: string | null;
  // The composer's Send in the current mode; false keeps the draft.
  readonly send: (text: string) => boolean;
  readonly askCopy: () => void;
  readonly withdraw: () => void;
  // Carries the run on with the outbox's message, or the composer's draft, if any.
  readonly carryOn: () => void;
}

export function useStepInConversation({
  crId,
  crStatus,
  record,
  roleName,
  conversationId,
  stepIns,
  reread,
}: StepInConversationInput): StepInConversation {
  const api = useBrowserApi();
  const [offer, setOffer] = useState<StepInOffer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  // Read again when the run or the change request moves, and after each act (`tick`).
  // biome-ignore lint/correctness/useExhaustiveDependencies: `record.status`, `crStatus` and `tick` are the triggers — a move of the run or the change request, or an act here, reads it again
  useEffect(() => {
    let live = true;
    fetchStepInOffer(api, crId, record.id).then(
      (nextOffer) => {
        if (live) setOffer(nextOffer);
      },
      (error_: unknown) => {
        if (live) setError(errorMessage(error_, 'The request failed'));
      },
    );
    return () => {
      live = false;
    };
  }, [api, crId, record.id, record.status, crStatus, tick]);

  // After each act: the offer here, the step-ins the view's.
  const act = useCallback(
    async (run: () => Promise<unknown>): Promise<boolean> => {
      setBusy(true);
      setError(null);
      try {
        await run();
        return true;
      } catch (error_) {
        setError(errorMessage(error_, 'The request failed'));
        return false;
      } finally {
        setBusy(false);
        setTick((n) => n + 1);
        reread();
      }
    },
    [reread],
  );

  const state = stepInBarState({
    recordId: record.id,
    recordStatus: record.status,
    crStatus,
    stepIns,
  });
  const mode = composerModeOf(state, offer);

  const base = useConversation({
    id: conversationId,
    sessionKey: runThreadKey(conversationId),
    roleName: roleName.toLowerCase(),
  });

  // The outbox, under this conversation.
  const [rawOutbox] = useStoredString(outboxKey(conversationId), 'local');
  const outbox = parseOutbox(rawOutbox);
  const draftKey = conversationId;

  // A passing refusal waits for its next try; `tries` counts them.
  const [waiting, setWaiting] = useState(false);
  const tries = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  // The transcript has it: the post was taken (here, in the other window, or before a reload).
  const { events } = base.session;
  const echoed =
    outbox !== null &&
    events.some(
      (event) => event.kind === 'owner.text' && event.clientId === outbox.localId && event.seq > 0,
    );
  useEffect(() => {
    if (echoed) writeOutbox(conversationId, null);
  }, [echoed, conversationId]);

  // The outbox's message handed to the conversation shows as its own row ("Not sent" and Retry
  // included); until then — and again when a refusal hands it back — the bubble is the controller's.
  const handed =
    outbox !== null &&
    base.projection.items.some((item) => item.kind === 'owner.text' && item.id === outbox.localId);
  const pending = outbox !== null && !echoed && !handed;

  // The outbox's bubble in the thread while it is the controller's own.
  const projection = useMemo(
    () =>
      pending
        ? projectSession([
            ...events,
            {
              kind: 'owner.text',
              actor: 'owner',
              id: outbox.localId,
              seq: 0,
              ticketId: base.sessionKey ?? '',
              turnId: 'pending',
              ts: outbox.ts,
              text: outbox.text,
              clientId: outbox.localId,
            },
          ])
        : base.projection,
    [pending, outbox, base.projection, base.sessionKey, events],
  );
  const conversation = useMemo(() => ({ ...base, projection }), [base, projection]);

  // The outbox's post: a passing refusal is tried again on the backoff, a final one offers the
  // message as the carry-on message; both hand the bubble back (`false`: the conversation drops
  // its row). Anything else is the conversation's "Not sent", with Retry.
  const deliverOutbox = useCallback(
    (to: string): Deliver =>
      async (message) => {
        try {
          await postConversationMessage(api, to, { text: message.text, localId: message.localId });
          tries.current = 0;
          writeOutbox(to, null);
          return true;
        } catch (error_) {
          const kind = refusalOf(error_);
          if (kind === 'other') throw error_;
          const delay = RETRY_DELAYS_MS[tries.current];
          if (kind === 'final' || delay === undefined) {
            const current = parseOutbox(readStoredString(outboxKey(to)));
            if (current !== null)
              writeOutbox(to, { ...current, refused: errorMessage(error_, 'The request failed') });
            return false;
          }
          tries.current += 1;
          setWaiting(true);
          timer.current = setTimeout(() => {
            timer.current = null;
            setWaiting(false);
          }, delay);
          return false;
        }
      },
    [api],
  );

  // Parked, and the run answers: the outbox goes.
  const { send: sendMessage } = base;
  useEffect(() => {
    if (outbox === null || !pending || waiting) return;
    if (outbox.refused !== undefined || mode !== 'chat') return;
    void sendMessage(outbox.text, {
      localId: outbox.localId,
      deliver: deliverOutbox(conversationId),
    });
  }, [conversationId, outbox, pending, waiting, mode, sendMessage, deliverOutbox]);

  const stepInId = state.kind === 'none' || state.kind === 'offer' ? null : state.stepIn.id;

  const send = (text: string): boolean => {
    const trimmed = text.trim();
    if (trimmed === '') return false;
    if (mode === 'step_in') {
      const entry: OutboxEntry = {
        text: trimmed,
        localId: `l-${crypto.randomUUID()}`,
        ts: new Date().toISOString(),
      };
      writeOutbox(conversationId, entry);
      tries.current = 0;
      void act(() => requestStepIn(api, crId, record.id, 'steer')).then((ok) => {
        if (ok) return;
        writeOutbox(conversationId, null);
        restoreComposerDraft(draftKey, trimmed);
      });
      return true;
    }
    if (mode === 'chat') {
      void base.send(trimmed);
      return true;
    }
    if (mode === 'carry_on' && stepInId !== null) {
      // The first message, still waiting, goes first.
      const message = outbox !== null && !echoed ? `${outbox.text}\n\n${trimmed}` : trimmed;
      void act(() => carryOn(api, stepInId, message)).then((ok) => {
        if (ok) writeOutbox(conversationId, null);
        else restoreComposerDraft(draftKey, trimmed);
      });
      return true;
    }
    return false;
  };

  const withdraw = (): void => {
    if (state.kind !== 'stopping') return;
    const id = state.stepIn.id;
    void act(() => withdrawStepIn(api, id)).then((ok) => {
      if (!ok || outbox === null) return;
      writeOutbox(conversationId, null);
      restoreComposerDraft(draftKey, outbox.text);
    });
  };

  const carryOnNow = (): void => {
    if (state.kind !== 'parked') return;
    const id = state.stepIn.id;
    // The outbox's message while the run has not taken it, and whatever is in the composer.
    const draft = readStoredString(composerDraftKey(draftKey))?.trim() ?? '';
    const waitingText = outbox !== null && !echoed ? outbox.text : '';
    const message = [waitingText, draft].filter((part) => part !== '').join('\n\n');
    void act(() => carryOn(api, id, message)).then((ok) => {
      if (!ok) return;
      writeOutbox(conversationId, null);
      writeStoredString(composerDraftKey(draftKey), null);
    });
  };

  return {
    state,
    offer,
    conversationId,
    conversation,
    mode,
    outbox,
    pending,
    copies: openCopiesOf(stepIns, record.id, null),
    busy,
    error,
    send,
    askCopy: () => void act(() => requestStepIn(api, crId, record.id, 'copy')),
    withdraw,
    carryOn: carryOnNow,
  };
}
