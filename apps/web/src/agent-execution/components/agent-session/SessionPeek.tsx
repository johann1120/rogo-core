'use client';

// How an activity's screen offers the session view without being reorganised
// around it.
//
// The activity UI is the primary surface. This is the "see the actual
// conversation with Claude" affordance underneath it: collapsed by default,
// one line, opens the step session's one view in place, docked
// (conversation-windows-and-detail-level 3.4: the same view the step's card
// docks and its window shows, by the conversation id, the ticket's). Its ⧉ is
// the base conversation's, in the view's status line, keyed by that id.
//
// **Nothing happens until it is opened.** `useSession` fetches the transcript
// and joins a socket room, and a collapsed panel has no business doing either
// — so the view only mounts on expand. The first version called the hook
// unconditionally, which put a REST round-trip on every render of a screen
// that was not showing a session, and widened a race in the intake → pipeline
// handover enough to make an e2e flake.

import { useState } from 'react';

import { OpenInVscode } from '@/agent-execution/components/interactive-session/OpenInVscode';
import { StepSessionView } from '@/agent-execution/components/interactive-session/StepSessionView';
import { Button } from '@/shared/components/ui/button';
import { BrowserApiProvider } from '@/shared/lib/browserApi';
import { cn } from '@/shared/lib/utils';

interface SessionPeekProps {
  readonly apiUrl: string;
  readonly accessToken: string;
  readonly crId: string;
  readonly ticketId: string | null;
  // Who resolves the open ticket and how. Only an `auto_session` has a
  // conversation to peek at; a `user_session` runs in the developer's own
  // editor, so the bar offers the editor and nothing to open here
  // (harness-session-modes D3).
  readonly kind: 'human' | 'auto_session' | 'user_session' | undefined;
  readonly roleName: string;
  // `vscode://…` for THIS viewer, or null when they have no unix account on the
  // box / no box is configured. Non-null is what puts the VS Code button on the
  // bar; the href actually opened comes from the server, which provisions the
  // worktree first. See OpenInVscode.
  readonly vscodeDeepLink?: string | null | undefined;
  readonly className?: string | undefined;
}

export function SessionPeek({
  ticketId,
  kind,
  roleName,
  vscodeDeepLink,
  className,
  ...rest
}: SessionPeekProps) {
  const [open, setOpen] = useState(false);
  if (ticketId === null) return null;
  if (kind === 'user_session') {
    return (
      <div
        className={cn(
          'sticky bottom-0 z-20 mt-8 border-border border-t bg-background pt-2 pb-2',
          className,
        )}
        data-testid="session-peek"
      >
        <div className="flex items-stretch gap-2">
          <div
            className="flex flex-1 items-center gap-2 rounded-md border border-dashed px-3 text-sm"
            data-testid="session-peek-user-session"
          >
            <span className="font-medium">Worked in your own editor</span>
            <span className="text-muted-foreground text-xs">
              the {roleName} runs where you open it; deliver with /rogo-verdict
            </span>
          </div>
          <OpenInVscode
            crId={rest.crId}
            ticketId={ticketId}
            apiUrl={rest.apiUrl}
            accessToken={rest.accessToken}
            available={vscodeDeepLink}
          />
        </div>
      </div>
    );
  }

  return (
    <div
      // Pinned to the bottom of the viewport, not the bottom of the document.
      // At the end of a long page it was below the fold and nobody found it —
      // and "I can always go into the session" only means something if the way
      // in is always on screen.
      className={cn(
        'sticky bottom-0 z-20 mt-8 border-border border-t bg-background pt-2 pb-2',
        className,
      )}
      data-testid="session-peek"
    >
      {/* Deliberately findable. It sits under the whole page, so a muted
          one-liner reads as a footnote and nobody sees it — this is the way
          into the conversation, and it should look like a way in. */}
      <div className="flex items-stretch gap-2">
        <Button
          type="button"
          variant="outline"
          className="flex-1 justify-start gap-2 border-dashed"
          aria-expanded={open}
          onClick={() => {
            setOpen((current) => !current);
          }}
          data-testid="session-peek-toggle"
        >
          <span aria-hidden className="text-muted-foreground">
            {open ? '▾' : '▸'}
          </span>
          <span className="font-medium">Session with Claude</span>
          <span className="text-muted-foreground text-xs">
            {open ? 'the raw conversation' : 'see and talk to it directly'}
          </span>
        </Button>
      </div>
      {/* Mounted only while the peek is open: the conversation's fetch and socket join stay off
          a screen that is not showing a session. */}
      {/* A size container under the bar, so the docked thread (`DOCKED_HEIGHT`, sized by `cqh`) is
          sized to it and the open bar stays on screen; outside one `cqh` is the whole viewport. */}
      {open && (
        <div className="mt-2 h-[34rem] [container-type:size]">
          <BrowserApiProvider apiUrl={rest.apiUrl} accessToken={rest.accessToken}>
            <StepSessionView conversationId={ticketId} placement="dock" />
          </BrowserApiProvider>
        </div>
      )}
    </div>
  );
}
