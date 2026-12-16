'use client';

import { errorMessage } from '@rogo/api-schemas/primitives';
import { useState } from 'react';
import { openVscodeWorkspace } from '@/agent-execution/lib/agentSessionClient';
import { Button } from '@/shared/components/ui/button';

interface OpenInVscodeProps {
  readonly crId: string;
  readonly ticketId: string;
  readonly apiUrl: string;
  readonly accessToken: string;
  // The derived link from the snapshot. Its only job here is to say whether
  // this viewer HAS a remote workspace available — null means they have no unix
  // account on the box, or no box is configured. Render nothing then: a dead
  // deep link is worse than no link. The href actually opened comes from the
  // server, which provisions the worktree first.
  readonly available: string | null | undefined;
}

export function OpenInVscode({
  crId,
  ticketId,
  apiUrl,
  accessToken,
  available,
}: OpenInVscodeProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (available == null || available === '') return null;

  const open = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const workspace = await openVscodeWorkspace(apiUrl, accessToken, crId, ticketId);
      // Navigating the top-level location is what hands the `vscode://` URI to
      // the OS handler. `window.open` on a custom scheme leaves a blank tab
      // behind in most browsers.
      globalThis.location.href = workspace.deepLink;
    } catch (error_) {
      setError(errorMessage(error_));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button
      type="button"
      variant="outline"
      className="gap-2 border-dashed"
      disabled={busy}
      // The conversation in a remote session never reaches Rogo — it runs in
      // the developer's own editor on their own Claude subscription. Saying so
      // here stops somebody hunting for a transcript that was never going to
      // exist.
      title={
        error ??
        'Open your own VS Code in your worktree on the Rogo box. That conversation stays there — Rogo records the committed result and the delivering commit, not the chat.'
      }
      onClick={() => void open()}
      data-testid="open-in-vscode"
    >
      <span aria-hidden>{error === null ? '⌁' : '⚠'}</span>
      <span className="text-xs">{busy ? 'Preparing…' : 'VS Code'}</span>
    </Button>
  );
}
