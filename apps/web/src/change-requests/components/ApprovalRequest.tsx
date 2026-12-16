'use client';

// The page an agent's approval link opens (_plans/change-request-agent-interface.md, 2.5): what
// the agent asked to do and to what, why, and Approve / Reject. Phone-width first — the link is
// often opened from a message — so one column, and the buttons full width until the screen has
// room. A decided request shows its outcome and no buttons; after a decision the page shows what
// the call came to: done, not done because the subject moved (STALE), failed, or rejected.

import {
  type ApprovalRequestWire,
  parseViaActorId,
  viaActorWords,
  type WorkItemStatus,
  workItemStatusSchema,
} from '@rogo/api-schemas';
import Link from 'next/link';
import { type ReactNode, useMemo, useState } from 'react';
import { changeRequestHref } from '@/change-requests/components/ChangeRequestRef';
import { Banner, type BannerTone } from '@/shared/components/ui/banner';
import { LocalTime } from '@/shared/components/ui/local-time';
import { OfferedActions } from '@/shared/components/ui/offered-actions';
import { PageHeader } from '@/shared/components/ui/page-header';
import { Pill } from '@/shared/components/ui/pill';
import { useOffers } from '@/shared/hooks/useOffers';
import { browserFetch, useBrowserApi } from '@/shared/lib/browserApi';
import { approvalStatusChip, approvalStatusLabel, WORK_ITEM_STATUS } from '@/shared/lib/status';
import { StatusIcon } from '@/work-tracking/components/work-items/StatusIcon';

// A string fact the request was made on, when it has one (`displayNumber`: "CR-12", "B-17").
function stringFact(request: ApprovalRequestWire, key: string): string | null {
  const value = Object.entries(request.facts).find(([k]) => k === key)?.[1];
  return typeof value === 'string' && value !== '' ? value : null;
}

// A work item's status as the request was made on it, when the facts carry one the screen knows.
function workItemStatusOf(
  request: ApprovalRequestWire,
): { readonly status: WorkItemStatus; readonly label: string } | null {
  const parsed = workItemStatusSchema.safeParse(stringFact(request, 'status'));
  return parsed.success
    ? { status: parsed.data, label: WORK_ITEM_STATUS[parsed.data].label }
    : null;
}

// A work item, as the request's facts name it: its number (`B-17`), its title and its status,
// each shown when the facts carry it. The link goes through `/work-items/open/<id>`, which opens
// it under its own customer: a number is only a work item within its customer, and the person may
// have another one picked. Phone width first: the number and title wrap above the status, never
// truncated, and sit on one row only once the screen has room.
function WorkItemSubject({ request }: { readonly request: ApprovalRequestWire }) {
  const number = stringFact(request, 'displayNumber');
  const title = stringFact(request, 'title');
  const status = workItemStatusOf(request);
  return (
    <div
      data-testid="approval-work-item"
      className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-3"
    >
      <Link
        href={`/work-items/open/${encodeURIComponent(request.subject.id)}`}
        className="min-w-0 break-words text-info underline-offset-4 hover:underline"
      >
        {/* The spaces are for the link's accessible name. */}
        {'Work item'}
        {number === null ? null : (
          <>
            {' '}
            <span className="font-mono">{number}</span>
          </>
        )}
        {title === null ? null : ` ${title}`}
      </Link>
      {status === null ? null : (
        <span
          data-testid="approval-work-item-status"
          className="inline-flex shrink-0 items-center gap-1.5 text-muted-foreground"
        >
          <StatusIcon status={status.status} />
          {status.label}
        </span>
      )}
    </div>
  );
}

// What the request is about, as a link to its page. A change request's page takes its id; a work
// item's is the Work Items screen under the item's customer (`WorkItemSubject`).
function SubjectLink({ request }: { readonly request: ApprovalRequestWire }) {
  if (request.subject.kind === 'work_item') return <WorkItemSubject request={request} />;
  if (request.subject.kind !== 'change_request') {
    const kind = request.subject.kind;
    const label =
      stringFact(request, 'name') ??
      stringFact(request, 'title') ??
      kind.charAt(0).toUpperCase() + kind.slice(1);
    return <span>{label}</span>;
  }
  const number = stringFact(request, 'displayNumber');
  return (
    <Link
      href={changeRequestHref(request.subject.id)}
      className="text-info underline-offset-4 hover:underline"
    >
      {number === null ? 'Change request' : `Change request ${number}`}
    </Link>
  );
}

function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</h2>
      <div className="min-w-0 text-sm">{children}</div>
    </section>
  );
}

function Json({ value, testId }: { readonly value: unknown; readonly testId: string }) {
  return (
    <pre
      data-testid={testId}
      className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted p-3 font-mono text-xs"
    >
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

function Who({ who }: { readonly who: string | null }) {
  return <>{who ?? 'someone'}</>;
}

// What the request came to, in words; null while it waits.
function outcomeOf(request: ApprovalRequestWire): {
  readonly tone: BannerTone;
  readonly title: ReactNode;
  readonly message: string | null;
} | null {
  const message = request.result?.message ?? null;
  switch (request.status) {
    case 'pending': {
      return null;
    }
    case 'claimed': {
      return {
        tone: 'info',
        title: (
          <>
            Approved by <Who who={request.decidedBy} />; the call is running.
          </>
        ),
        message,
      };
    }
    case 'approved': {
      return {
        tone: 'success',
        title: (
          <>
            Approved by <Who who={request.decidedBy} />, and done.
          </>
        ),
        message,
      };
    }
    case 'failed': {
      return request.result?.code === 'stale'
        ? {
            tone: 'warning',
            title: 'Not done: it changed since the request was made.',
            message,
          }
        : { tone: 'destructive', title: 'Approved, but the call failed.', message };
    }
    case 'rejected': {
      return {
        tone: 'info',
        title: (
          <>
            Rejected by <Who who={request.decidedBy} />. Nothing was done.
          </>
        ),
        message,
      };
    }
    case 'withdrawn': {
      return { tone: 'info', title: 'Withdrawn by the agent. Nothing was done.', message };
    }
    case 'expired': {
      return { tone: 'info', title: 'Expired before anyone decided. Nothing was done.', message };
    }
  }
}

// Who filed the request: a System's id as the api keeps it, or a person through a model as
// "<person> via chat" (11-rogo-toolsets).
function requesterWords(requestedBy: string): string {
  const via = parseViaActorId(requestedBy);
  return via === null ? requestedBy : viaActorWords(via);
}

export function ApprovalRequest({ initial }: { readonly initial: ApprovalRequestWire }) {
  const api = useBrowserApi();
  const [request, setRequest] = useState(initial);
  const approvalRef = useMemo(() => ({ type: 'approval', id: initial.id }), [initial.id]);
  const approvalOffers = useOffers(api, approvalRef, `${request.id}:${request.status}`);

  async function reread(): Promise<ApprovalRequestWire | null> {
    try {
      const res = await browserFetch<{ data: ApprovalRequestWire }>(
        api,
        `/api/agent-approvals/${encodeURIComponent(request.id)}`,
      );
      return res.data;
    } catch {
      return null;
    }
  }

  const outcome = outcomeOf(request);

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <PageHeader
        sticky={false}
        title={request.toolSays}
        meta={
          <Pill data-testid="approval-status" className={approvalStatusChip(request.status)}>
            {approvalStatusLabel(request.status)}
          </Pill>
        }
        description={
          <>
            {`Asked by ${requesterWords(request.requestedBy)} · `}
            <LocalTime iso={request.createdAt} style="stamp" />
          </>
        }
      />

      {outcome === null ? null : (
        <Banner tone={outcome.tone} role="status" data-testid="approval-outcome">
          <p className="font-medium">{outcome.title}</p>
          {outcome.message === null ? null : <p>{outcome.message}</p>}
        </Banner>
      )}

      <Section title="About">
        <SubjectLink request={request} />
      </Section>

      <Section title="Why">
        <p className="whitespace-pre-wrap break-words">{request.reason}</p>
      </Section>

      <Section title="The call">
        <div className="flex flex-col gap-2">
          <code className="break-all font-mono text-xs">{request.tool}</code>
          <Json value={request.args} testId="approval-args" />
        </div>
      </Section>

      {request.status === 'pending' ? (
        <div className="flex flex-col gap-3 border-t pt-4">
          <p className="text-xs text-muted-foreground">
            {'Expires '}
            <LocalTime iso={request.expiresAt} style="stamp" />
            {'. Approving runs the call once, on the state it was asked on.'}
          </p>
          {/* The request's offers (_plans/next-actions.md 7.4): Approve and Reject, a person's only,
              sent through the one act route; the page reads the request again once one is done. */}
          <OfferedActions
            className="sm:items-end"
            offers={approvalOffers.offers ?? []}
            onAct={approvalOffers.act}
            onDone={() => {
              void reread().then((now) => {
                if (now !== null) setRequest(now);
              });
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
