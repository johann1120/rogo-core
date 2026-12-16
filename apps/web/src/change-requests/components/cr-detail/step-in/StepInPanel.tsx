'use client';

// A person and a running headless step, on the step's card (_plans/mvp-rework/04-join-any-session.md,
// "Web"; _plans/run-thread-as-conversation.md): the run's one view (`RunView`), docked — its thread,
// watched live and typed into to step in, the row of what else may be done with it, the person's
// copies of the run. The host passes the conversation and nothing else
// (_plans/conversation-windows-and-detail-level.md, 3.4): it finds the run's conversation by one
// read of the offer, and the view loads the rest from it. The view's ⧉ (the base's) opens it in its
// own window; while it is out, the thread is one line with Bring back.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { useEffect, useState } from 'react';

import { fetchStepInOffer } from '@/change-requests/lib/stepInClient';
import { BrowserApiProvider, useBrowserApi } from '@/shared/lib/browserApi';

import { RunView } from './RunView';

export interface StepInPanelProps {
  readonly crId: string;
  // The run's record on the card.
  readonly recordId: string;
  readonly apiUrl: string;
  readonly accessToken: string;
}

export function StepInPanel({ apiUrl, accessToken, ...props }: StepInPanelProps) {
  return (
    <BrowserApiProvider apiUrl={apiUrl} accessToken={accessToken}>
      <StepInPanelBody {...props} />
    </BrowserApiProvider>
  );
}

// The run's conversation: null for a run that keeps none.
type Found =
  | { readonly recordId: string; readonly conversationId: string | null }
  | { readonly recordId: string; readonly error: string };

function StepInPanelBody({ crId, recordId }: { readonly crId: string; readonly recordId: string }) {
  const api = useBrowserApi();
  const [found, setFound] = useState<Found | null>(null);

  useEffect(() => {
    let live = true;
    fetchStepInOffer(api, crId, recordId).then(
      (offer) => {
        if (live) setFound({ recordId, conversationId: offer.conversationId });
      },
      (error_: unknown) => {
        if (live) setFound({ recordId, error: errorMessage(error_, 'The run could not be read') });
      },
    );
    return () => {
      live = false;
    };
  }, [api, crId, recordId]);

  // A read for another record (the card moved on) is not this one's.
  const current = found?.recordId === recordId ? found : null;
  return (
    <div className="flex flex-col gap-3" data-testid="step-in-panel">
      {bodyOf(current)}
    </div>
  );
}

function bodyOf(found: Found | null) {
  if (found === null) return <Note>Reading the run…</Note>;
  if ('error' in found) return <Note>{found.error}</Note>;
  if (found.conversationId === null) return <Note>This run keeps no thread.</Note>;
  return <RunView conversationId={found.conversationId} placement="dock" />;
}

function Note({ children }: { readonly children: string }) {
  return (
    <p className="text-xs text-muted-foreground" data-testid="step-in-panel-note">
      {children}
    </p>
  );
}
