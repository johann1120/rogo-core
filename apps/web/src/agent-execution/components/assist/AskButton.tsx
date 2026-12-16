'use client';

// The one Ask button (_plans/intake-reruns-and-ask-about-intake.md, 4.7): "Ask about this CR",
// "Ask about this intake", plain "Ask" — each is this button with its start (`kind`, `subjectId`)
// and its label, nothing else. It opens the Ask's own window straight from the click (Safari
// blocks one opened after an await): the opener route finds the person's open Ask on the start or
// opens one (the server's — the browser remembers nothing), and a second click focuses the same
// window.
//
// Only when the browser blocks the window does the Ask open here, in a dialog with a strip saying
// so: the same registered view (`ConversationView`, the `dialog` placement), whose ⧉ opens it in its
// window once the person allows it.

import type { ConversationViewWire } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useCallback, useEffect, useState } from 'react';

import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import { Dialog } from '@/shared/components/ui/dialog';
import { BrowserApiProvider, useBrowserApi } from '@/shared/lib/browserApi';
import { cn } from '@/shared/lib/utils';

import { AskView } from './AskView';
import { openAsk } from './askClient';
import { type AskKind, type AskStart, askKindTitle } from './askRef';
import { useAskWindow } from './useAskWindow';

export interface AskButtonProps {
  readonly kind: AskKind;
  readonly subjectId?: string;
  // Plain Ask: the customer it runs under (the header's tenant); absent, the person's only one, or
  // the opener asks.
  readonly customerId?: string;
  // What the button says ("Ask about this CR").
  readonly label: string;
  // The dialog's title when the window is blocked ("Ask about CR-12"); the kind's by default.
  readonly title?: string;
  readonly apiUrl: string;
  readonly accessToken: string;
}

export function AskButton({
  kind,
  subjectId,
  customerId,
  label,
  title,
  apiUrl,
  accessToken,
}: AskButtonProps) {
  const start: AskStart = {
    kind,
    ...(subjectId !== undefined && { subjectId }),
    ...(customerId !== undefined && { customerId }),
  };
  const ask = useAskWindow(start);
  // The browser blocked the window: the dialog, until closed.
  const [blocked, setBlocked] = useState(false);
  const close = useCallback(() => {
    setBlocked(false);
  }, []);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          if (ask.open() === null) setBlocked(true);
        }}
        data-testid="ask-button"
        data-ask-kind={kind}
      >
        {label}
      </Button>
      <Dialog
        open={blocked}
        onClose={close}
        title={title ?? askKindTitle(kind)}
        size="wide"
        aria-label={label}
      >
        {blocked ? (
          <BrowserApiProvider apiUrl={apiUrl} accessToken={accessToken}>
            <Banner tone="warning" variant="strip" data-testid="ask-blocked">
              Your browser blocked the assistant’s window, so it opened here. Allow pop-ups to keep
              it beside the page.
            </Banner>
            <AskPanel start={start} />
          </BrowserApiProvider>
        ) : null}
      </Dialog>
    </>
  );
}

// The person's Ask on the start, opened (or found again) by the server, in the dialog: the
// `assist` purpose's registered view (`AskView`) itself — not `ConversationView`, whose registry
// holds pages that carry an Ask button themselves (the intake's), which would make an import cycle.
export function AskPanel({
  start,
  placement = 'dialog',
}: {
  readonly start: AskStart;
  readonly placement?: 'dock' | 'dialog';
}) {
  const api = useBrowserApi();
  const [opened, setOpened] = useState<ConversationViewWire | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { kind, subjectId, customerId } = start;

  // Opens (or finds again) the person's Ask; `mounted` says whether the answer is still wanted.
  const openNow = useCallback(
    (mounted: () => boolean): void => {
      openAsk(api, {
        kind,
        ...(subjectId !== undefined && { subjectId }),
        ...(customerId !== undefined && { customerId }),
      }).then(
        (view) => {
          if (mounted()) setOpened(view);
        },
        (error_: unknown) => {
          if (mounted()) setError(errorMessage(error_, '') || 'It could not be opened.');
        },
      );
    },
    [api, kind, subjectId, customerId],
  );
  useEffect(() => {
    let live = true;
    openNow(() => live);
    return () => {
      live = false;
    };
  }, [openNow]);

  if (opened === null) {
    return (
      <div className="flex flex-col gap-3 pt-3" data-testid="ask">
        {error === null ? (
          <p className="text-muted-foreground text-sm">Opening the assistant…</p>
        ) : (
          <>
            <Banner tone="destructive" role="alert" data-testid="ask-error">
              {error}
            </Banner>
            <Button
              type="button"
              size="sm"
              className="self-start"
              onClick={() => {
                setError(null);
                openNow(() => true);
              }}
            >
              Try again
            </Button>
          </>
        )}
      </div>
    );
  }
  return (
    <div
      className={cn('pt-3', placement === 'dock' && 'flex min-h-0 flex-1 flex-col')}
      data-testid="ask"
    >
      <AskView conversationId={opened.id} placement={placement} />
    </div>
  );
}
