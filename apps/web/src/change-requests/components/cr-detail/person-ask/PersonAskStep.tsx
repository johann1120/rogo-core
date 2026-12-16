'use client';

// A step waiting on a run's ask of the person (_plans/mvp-rework/05-asking-the-person.md): the
// ask's panel, read by its ticket, answered from here. "Talk about it" docks the run's one view on
// the asking session's conversation (`RunView`, the one chat a person has with a headless run's
// session; _plans/conversation-windows-and-detail-level.md, 3.4): the view shows the ask in its
// thread — the panel the person answers from, while they talk — so it is not repeated here. Once
// the answers go from the view's panel, the view reads the change request again (the page's own
// read on the CR page), and the step's card moves on.

import type { PersonAskAnswerItem } from '@rogo/api-schemas';
import { useMemo, useState } from 'react';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { RunView } from '../step-in/RunView';
import { PersonAskPanel } from './PersonAskPanel';
import { usePersonAsk } from './usePersonAsk';

export function PersonAskStep({
  crId,
  ticketId,
  apiUrl,
  accessToken,
  onResolved,
  stuck = false,
}: {
  readonly crId: string;
  readonly ticketId: string;
  readonly apiUrl: string;
  readonly accessToken: string;
  readonly onResolved: () => void;
  readonly stuck?: boolean;
}) {
  const api = useMemo(() => ({ apiUrl, accessToken }), [apiUrl, accessToken]);
  const which = useMemo(() => ({ ticketId }), [ticketId]);
  const { ask, loading, error, send } = usePersonAsk(api, crId, which);
  // The conversation the person opened "Talk about it" on.
  const [talking, setTalking] = useState<string | null>(null);
  if (ask === null) {
    return (
      <p className="text-xs text-muted-foreground" data-testid="person-ask-loading">
        {loading ? 'Reading the question…' : (error ?? 'The question could not be read.')}
      </p>
    );
  }
  const onSend = async (answers: readonly PersonAskAnswerItem[]): Promise<void> => {
    await send(answers);
    onResolved();
  };
  const open = ask.ticketStatus === 'pending' && ask.answers === null;
  if (open && talking !== null) {
    return (
      <BrowserApiProvider apiUrl={apiUrl} accessToken={accessToken}>
        <div data-testid="person-ask-chat">
          <RunView conversationId={talking} placement="dock" />
        </div>
      </BrowserApiProvider>
    );
  }
  return <PersonAskPanel ask={ask} disabled={stuck} onSend={onSend} onTalk={setTalking} />;
}
