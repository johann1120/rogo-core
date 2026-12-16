'use client';

// An act's card (_plans/mvp-rework/11-rogo-toolsets.md, "Act tools: the card"; 12-authorize-by-
// permissions B5): the model asked to act for the person, the act tool filed it as an approval
// request, and the conversation shows it here — the call in words, the model's reason, what the
// policy says of it over HTTP, the arguments — with Approve and Reject while it waits. The click is
// the approval: it posts to the conversation's own card route, which checks the clicker may make
// the call by hand, then runs it once.
//
// What it came to is the latest word of three: the log's `approval.decided` (any decision, from
// anywhere — this card, the standalone page, expiry, recovery), the click's own answer, and the
// request read when the card mounts (so an expired one says so without an event). The deciding
// person is "you" or "a person", never their id.

import type { ApprovalRequestWire } from '@rogo/api-schemas';
import { errorMessage, isRecord } from '@rogo/api-schemas/primitives';
import { type ReactNode, useEffect, useState } from 'react';
import { TrackedText } from '@/shared/components/TrackedText';
import { Banner, type BannerTone } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Pill } from '@/shared/components/ui/pill';
import { useOptionalBrowserApi } from '@/shared/lib/browserApi';
import { AGENT_VOICE, approvalStatusChip, approvalStatusLabel } from '@/shared/lib/status';

import { fetchApprovalRequest, postCardDecision } from '../conversation/conversationClient';
import type { ApprovalItem } from './projection';

type Decision = 'approve' | 'reject';

export interface ApprovalCardProps {
  readonly item: ApprovalItem;
  // The conversation the card belongs to; null: none to post to (nothing can be decided here).
  readonly conversationId: string | null;
  // Whether this person may make the call (12 B5, `/access`'s `tools`); undefined until read.
  readonly mayDecide?: boolean | undefined;
  // Nothing here is this person's to decide (a reader, a read-only view).
  readonly locked?: boolean;
  // Who is looking (`/access`'s `you`), so a decision of theirs reads "you".
  readonly viewer?: string | null | undefined;
}

// What a card knows of its request: its status, who decided it and what it came to.
interface Known {
  readonly status: ApprovalRequestWire['status'];
  readonly decidedBy: string | null;
  readonly resultCode?: 'done' | 'stale' | 'failed' | undefined;
  readonly says?: string | undefined;
}

function knownOfRequest(request: ApprovalRequestWire): Known {
  return {
    status: request.status,
    decidedBy: request.decidedBy,
    resultCode: request.result?.code,
    says: request.result?.message,
  };
}

// The log's outcome stands over anything read earlier; a request read or clicked to a final
// status stands over a card the log has not decided yet.
function latest(item: ApprovalItem, read: Known | null): Known {
  if (item.decided !== null) return item.decided;
  if (read !== null) return read;
  return { status: 'pending', decidedBy: null };
}

function who(decidedBy: string | null, viewer: string | null | undefined): string {
  if (decidedBy === null) return 'nobody';
  return viewer !== undefined && viewer !== null && decidedBy === viewer ? 'you' : 'a person';
}

function outcomeOf(
  known: Known,
  viewer: string | null | undefined,
): { readonly tone: BannerTone; readonly text: ReactNode } | null {
  const by = who(known.decidedBy, viewer);
  switch (known.status) {
    case 'pending': {
      return null;
    }
    case 'claimed': {
      return { tone: 'info', text: `Approved by ${by}; it is running.` };
    }
    case 'approved': {
      return { tone: 'success', text: `Approved by ${by}, and done.` };
    }
    case 'failed': {
      return known.resultCode === 'stale'
        ? { tone: 'warning', text: 'Not done: it changed since the assistant asked.' }
        : {
            tone: 'destructive',
            text:
              known.says === undefined
                ? `Approved by ${by}, but it did not go through.`
                : `Approved by ${by}, but it did not go through: ${known.says}`,
          };
    }
    case 'rejected': {
      return { tone: 'info', text: `Rejected by ${by}. Nothing was done.` };
    }
    case 'withdrawn': {
      return { tone: 'info', text: 'Withdrawn. Nothing was done.' };
    }
    case 'expired': {
      return { tone: 'info', text: 'Expired before anyone decided. Nothing was done.' };
    }
  }
}

function readableArgument(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map((child) => readableArgument(child)).join(', ');
  if (isRecord(value))
    return Object.entries(value)
      .map(([key, child]) => `${key}: ${readableArgument(child)}`)
      .join('\n');
  return String(value);
}

export function ApprovalCard({
  item,
  conversationId,
  mayDecide,
  locked = false,
  viewer,
}: ApprovalCardProps) {
  const api = useOptionalBrowserApi();
  const [read, setRead] = useState<Known | null>(null);
  const [busy, setBusy] = useState<Decision | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);

  // The request as it stands, once, when the card mounts: an expiry has no event.
  useEffect(() => {
    if (api === null || item.decided !== null) return;
    const controller = new AbortController();
    fetchApprovalRequest(api, item.requestId, controller.signal).then(
      (request) => {
        setRead(knownOfRequest(request));
      },
      () => {
        // Unreadable: the card shows what the log says.
      },
    );
    return () => {
      controller.abort();
    };
  }, [api, item.requestId, item.decided]);

  const known = latest(item, read);
  const outcome = outcomeOf(known, viewer);
  const pending = known.status === 'pending';
  const refused = mayDecide === false;

  async function decide(decision: Decision): Promise<void> {
    if (api === null || conversationId === null) return;
    setBusy(decision);
    setRefusal(null);
    try {
      const result = await postCardDecision(api, conversationId, item.requestId, decision);
      setRead(knownOfRequest(result.request));
    } catch (error) {
      setRefusal(errorMessage(error, 'The server did not answer.'));
    }
    setBusy(null);
  }

  return (
    <Banner
      tone={pending ? 'warning' : 'info'}
      className="flex flex-col gap-2 p-2"
      data-testid="approval-card"
      data-status={known.status}
    >
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 text-foreground">
          <span className="text-muted-foreground">The assistant asks to: </span>
          <span className="font-medium" data-testid="approval-card-says">
            {item.toolSays}
          </span>
        </p>
        <Pill data-testid="approval-card-status" className={approvalStatusChip(known.status)}>
          {approvalStatusLabel(known.status)}
        </Pill>
      </div>
      {item.reason === '' ? null : <p className="text-foreground">{item.reason}</p>}
      <p className="text-muted-foreground text-xs">Policy: {item.policy}</p>
      {item.preview === undefined ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          {Object.entries(item.args)
            .filter(([key]) => !['customerId', 'opId', 'baseVersion'].includes(key))
            .map(([key, value]) => (
              <div key={key} className="contents">
                <dt className="text-muted-foreground">{key}</dt>
                <dd className="whitespace-pre-wrap break-words">{readableArgument(value)}</dd>
              </div>
            ))}
        </dl>
      ) : (
        <TrackedText before={item.preview.before} after={item.preview.after} />
      )}
      {outcome === null ? null : (
        <p className="text-foreground" role="status" data-testid="approval-card-outcome">
          {outcome.text}
        </p>
      )}
      {pending && !locked ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            disabled={refused || busy !== null || conversationId === null}
            onClick={() => {
              void decide('approve');
            }}
            data-testid="approval-approve"
          >
            {busy === 'approve' ? 'Approving…' : 'Approve'}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={refused || busy !== null || conversationId === null}
            onClick={() => {
              void decide('reject');
            }}
            data-testid="approval-reject"
          >
            {busy === 'reject' ? 'Rejecting…' : 'Reject'}
          </Button>
          {refused ? (
            <span className="text-muted-foreground text-xs" data-testid="approval-card-needs">
              You may not do this by hand here, so you cannot approve it; someone who may can.
            </span>
          ) : null}
        </div>
      ) : null}
      {refusal === null ? null : (
        <p className="text-destructive text-xs" role="alert" data-testid="approval-card-refusal">
          {refusal}
        </p>
      )}
    </Banner>
  );
}

// The card's row where no conversation draws it (a session view of the transcript): what was
// asked and what it came to, nothing to click.
export function ApprovalRow({ item }: { readonly item: ApprovalItem }) {
  const status = item.decided?.status ?? 'pending';
  return (
    <div className="flex flex-col gap-1 text-sm" data-testid="approval-row">
      <div className="text-muted-foreground text-xs">
        asked to {item.toolSays} · {approvalStatusLabel(status)}
      </div>
      {item.reason === '' ? null : <p className={AGENT_VOICE}>{item.reason}</p>}
    </div>
  );
}
