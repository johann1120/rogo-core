'use client';
import type { ConversationCaptureDestination } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { type ReactNode, useState } from 'react';
import { TrackedText } from '@/shared/components/TrackedText';
import { Button } from '@/shared/components/ui/button';
import { useOptionalBrowserApi } from '@/shared/lib/browserApi';
import type { ActItem } from '../agent-session/projection';
import {
  captureConversationMessage,
  fetchCaptureDestinations,
  undoConversationAct,
} from './conversationClient';

export function ActMessage({
  item,
  conversationId,
  locked,
}: {
  readonly item: ActItem;
  readonly conversationId: string | null;
  readonly locked: boolean;
}) {
  const api = useOptionalBrowserApi();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const undo = async () => {
    if (conversationId === null || api === null) return;
    setBusy(true);
    setError(null);
    try {
      await undoConversationAct(api, conversationId, { refId: item.refId, seq: item.seq });
      setDone(true);
    } catch (error_) {
      setError(errorMessage(error_, 'Undo failed.'));
    }
    setBusy(false);
  };
  const undone = done || item.undoneBy !== undefined;
  const undoLabel = busy ? 'Undoing…' : 'Undo';
  return (
    <div className="flex flex-col gap-2 rounded border p-3 text-sm" data-testid="act-message">
      <p>{item.summary}</p>
      {item.preview === undefined ? null : <TrackedText {...item.preview} />}{' '}
      {item.undo === undefined ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={locked || busy || undone || conversationId === null || api === null}
          onClick={() => {
            void undo();
          }}
        >
          {undone ? 'Undone' : undoLabel}
        </Button>
      )}
      {error === null ? null : <p role="alert">{error}</p>}
    </div>
  );
}
export function CapturableMessage({
  children,
  conversationId,
  source,
  locked,
}: {
  readonly children: ReactNode;
  readonly conversationId: string | null;
  readonly source: { refId: string; seq: number };
  readonly locked: boolean;
}) {
  const api = useOptionalBrowserApi();
  const [choices, setChoices] = useState<readonly ConversationCaptureDestination[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const choose = async () => {
    if (conversationId === null || api === null) return;
    setBusy(true);
    setError(null);
    try {
      setChoices(await fetchCaptureDestinations(api, conversationId));
    } catch (error_) {
      setError(errorMessage(error_, 'Could not load destinations.'));
    }
    setBusy(false);
  };
  const capture = async (choice: ConversationCaptureDestination) => {
    if (conversationId === null || api === null) return;
    setBusy(true);
    setError(null);
    try {
      await captureConversationMessage(api, conversationId, {
        ...source,
        destinationId: choice.id,
      });
      setSaved(choice.label);
      setChoices(null);
    } catch (error_) {
      setError(errorMessage(error_, 'Capture failed.'));
    }
    setBusy(false);
  };
  return (
    <div className="flex flex-col gap-1">
      {children}
      {locked || api === null || conversationId === null || source.seq <= 0 ? null : (
        <div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              void choose();
            }}
          >
            Capture
          </Button>
          {choices === null ? null : (
            <fieldset aria-label="Capture destination">
              {choices.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No idea or note destinations are available.
                </p>
              ) : (
                choices.map((choice) => (
                  <Button
                    key={choice.id}
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      void capture(choice);
                    }}
                  >
                    {choice.label}
                  </Button>
                ))
              )}
            </fieldset>
          )}
        </div>
      )}
      {saved === null ? null : <p role="status">Captured as {saved}</p>}
      {error === null ? null : <p role="alert">{error}</p>}
    </div>
  );
}
