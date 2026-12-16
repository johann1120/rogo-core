'use client';

// The actions a step owes a person, rendered INSIDE the step's own card
// (git-derived done-ness Phase 5: one card per step, one name per card). A
// human ticket offers Approve / Reject (reviewers) or Done (producers); an
// auto-session ticket docks the step session's one view by its conversation
// id, the ticket's (conversation-windows-and-detail-level 3.4: the view loads
// the rest itself); a user-session ticket says where the brief is and how to
// deliver. Every button is a scribe — the server writes the result file into
// the step folder, commits it in your name, and the reconciler does the rest.

import { useMemo, useState } from 'react';
import { StepSessionView } from '@/agent-execution/components/interactive-session/StepSessionView';
import { Button } from '@/shared/components/ui/button';
import { Facts } from '@/shared/components/ui/facts';
import {
  OfferedActions,
  type OfferFormProps,
  OfferFormsProvider,
} from '@/shared/components/ui/offered-actions';
import { Textarea } from '@/shared/components/ui/textarea';
import { useOffers } from '@/shared/hooks/useOffers';
import { BrowserApiProvider } from '@/shared/lib/browserApi';
import type { PreviewDeploy } from '../../lib/previewUrl';
import type { InteractiveTicketRow } from '../../lib/snapshotTypes';
import { STUCK_CONTROL_TITLE } from '../../lib/workflowStuck';
import { PersonAskStep } from './person-ask/PersonAskStep';

export function StepActions({
  ticket,
  crId,
  crNumber,
  apiUrl,
  accessToken,
  onResolved,
  stuck = false,
  preview,
}: {
  readonly ticket: InteractiveTicketRow;
  readonly crId: string;
  readonly crNumber: number;
  readonly apiUrl: string;
  readonly accessToken: string;
  readonly onResolved: () => void;
  // Phase 10 — the workflow cannot act on a verdict while it is stuck. The
  // buttons stay, greyed, so the owner sees what they would do once it is not.
  readonly stuck?: boolean;
  // preview-deploy plan, Phase 3 — set only for an `integration_review`
  // ticket, from `derivePreviewUrl(snapshot)`. Undefined for every other
  // reviewer, which has no preview to try.
  readonly preview?: PreviewDeploy | null | undefined;
}) {
  // What the ticket offers (_plans/next-actions.md 5.2): Approve / Reject (or Integrate / Decline)
  // for a review, Mark done for a task — the ticket subject's, sent through `act`.
  const api = useMemo(() => ({ apiUrl, accessToken }), [apiUrl, accessToken]);
  const ticketRef = useMemo(
    () => (ticket.kind === 'human' ? { type: 'ticket', id: ticket.id } : null),
    [ticket.kind, ticket.id],
  );
  const offered = useOffers(api, ticketRef, `${ticket.id}:${ticket.status}`);
  const commands = (offered.offers ?? []).filter((offer) => offer.mode === 'command');
  const decision = (
    <OfferFormsProvider forms={TICKET_FORMS}>
      <OfferedActions offers={stuck ? [] : commands} onAct={offered.act} onDone={onResolved} />
    </OfferFormsProvider>
  );
  // The server's own declared role for this activity, not a guess off its
  // name — a `code_review_l3`-shaped type doesn't end in `_review` and used
  // to fall through to the producer/"Done" branch below (CR-10).
  const reviewer = ticket.activityRole === 'reviewer';
  // The running-thing gate reads "Integrate" / "Decline" — the outcomes it
  // writes are still `approved` / `rejected`, same as every other reviewer.
  const isIntegrationDecision = ticket.activityType === 'integration_review';

  return (
    <div className="space-y-3" data-testid="step-actions">
      {ticket.priorComments.length > 0 && (
        <div className="text-xs">
          <div className="font-medium text-muted-foreground">Prior notes:</div>
          <Facts items={ticket.priorComments} muted className="mt-1 font-mono" />
        </div>
      )}

      {/* A run asked the person (05-asking-the-person): its questions and tasks, answered here. */}
      {ticket.kind === 'ask' && (
        <PersonAskStep
          crId={crId}
          ticketId={ticket.id}
          apiUrl={apiUrl}
          accessToken={accessToken}
          onResolved={onResolved}
          stuck={stuck}
        />
      )}

      {ticket.kind === 'auto_session' && stuck && (
        <p className="text-xs text-muted-foreground" data-testid="session-stuck">
          {STUCK_CONTROL_TITLE}
        </p>
      )}

      {/* The session view starts a session the moment it mounts, so while
          the workflow is stuck it is not mounted at all — a conversation
          whose verdict can never land is a trap, not a wait. Only an
          `auto_session` mounts it: that is the one kind Rogo hosts. Its id is
          the ticket's; it reads its role, its deliverable and its verdict's
          effect from the CR itself. */}
      {ticket.kind === 'auto_session' && !stuck && (
        <div className="space-y-2 text-xs">
          <BrowserApiProvider apiUrl={apiUrl} accessToken={accessToken}>
            <StepSessionView conversationId={ticket.id} placement="dock" />
          </BrowserApiProvider>

          {/* The session view does NOT live here. It used to, and that made it
              move: nested in the selected step's panel, it sat at a different
              height for every step and vanished when you clicked another one.
              A way into the conversation you have to hunt for is not a way in.
              `CrLiveView` mounts it once, pinned to the bottom of the page,
              for whichever ticket is open. */}
        </div>
      )}

      {/* A `user_session` is the developer's own editor (harness-session-modes
          D3). Nothing starts here: the brief is committed in the step folder on
          the CR branch, the VS Code button (on the session bar below the page)
          opens their worktree, and `/rogo-verdict` delivers the result. */}
      {ticket.kind === 'user_session' && (
        <div className="space-y-1 text-xs" data-testid="user-session-brief">
          <p>
            Worked in your own editor. Open CR-{String(crNumber)} with the VS Code button, follow{' '}
            <code>instructions.md</code> in this step's folder, and deliver with{' '}
            <code>/rogo-verdict</code>. The step parks until your commit lands on{' '}
            <code>{ticket.branch}</code>.
          </p>
          {ticket.deepLink != null && ticket.deepLink !== '' && (
            <p>
              <a
                className="underline"
                href={ticket.deepLink}
                target="_blank"
                rel="noreferrer"
                data-testid="user-session-web-link"
              >
                Or work it in a claude.ai/code session
              </a>
            </p>
          )}
        </div>
      )}

      {ticket.kind === 'human' && reviewer && (
        <div className="space-y-2">
          {isIntegrationDecision && preview != null && (
            <p className="text-xs" data-testid="preview-link-row">
              {'url' in preview ? (
                <a
                  href={preview.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-accent underline"
                  data-testid="preview-link"
                >
                  Open the preview
                </a>
              ) : (
                <span className="text-muted-foreground" data-testid="preview-skipped">
                  Not deployed — {preview.skipped}
                </span>
              )}
            </p>
          )}
          {decision}
        </div>
      )}

      {ticket.kind === 'human' && !reviewer && (
        <div className="space-y-1 text-xs">
          <p>Edit files in the worktree, then mark done.</p>
          {decision}
        </div>
      )}
    </div>
  );
}

// A reject's notes: required, what must change — the producer revises the work with them.
function RejectCommentsForm({ offer, pending, onSubmit, onCancel }: OfferFormProps) {
  const [comments, setComments] = useState('');
  const empty = comments.trim() === '';
  return (
    <div className="space-y-2">
      <Textarea
        className="w-full p-1 text-xs"
        rows={3}
        placeholder="What must change (required)"
        aria-label="What must change"
        value={comments}
        onChange={(e) => {
          setComments(e.target.value);
        }}
        data-testid="reject-comments"
      />
      <div className="flex gap-2">
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={pending || empty}
          onClick={() => {
            onSubmit({ comments: comments.trim() });
          }}
          data-testid="submit-reject"
        >
          {`Submit ${offer.label.toLowerCase()}`}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

const TICKET_FORMS = {
  reject_comments: (props: OfferFormProps) => <RejectCommentsForm {...props} />,
};
