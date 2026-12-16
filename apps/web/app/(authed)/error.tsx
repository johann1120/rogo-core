'use client';

// The authed pages' error boundary: a render that throws on any authed page
// shows this inside the shell (nav, banner and all) instead of blanking the
// app, and is reported to `/api/client-events` under the action's
// correlation id (17.2). A change request's page has its own, nearer one.

import { useReportRenderError } from '@/platform/components/useReportRenderError';
import { Button } from '@/shared/components/ui/button';

export default function AuthedError({
  error,
  reset,
}: {
  readonly error: Error & { readonly digest?: string };
  readonly reset: () => void;
}) {
  useReportRenderError('authed', error);
  return (
    <div
      role="alert"
      className="mx-auto mt-12 max-w-lg space-y-3 rounded-lg border border-destructive/30 bg-destructive/10 p-6 text-center"
    >
      <h1 className="text-sm font-medium text-destructive">This page could not load</h1>
      <p className="text-xs text-muted-foreground">{error.message}</p>
      {error.digest !== undefined && (
        <p className="font-mono text-xs text-muted-foreground">digest: {error.digest}</p>
      )}
      <Button type="button" variant="outline" onClick={reset}>
        Try again
      </Button>
    </div>
  );
}
