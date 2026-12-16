'use client';

// A route-segment error boundary. Without it, a bad payload (a snapshot shape
// the client can't parse, a render throw deep in the rail/graph) blanks the
// whole CR page — the admin loses the one place that tells them what's going
// on, at the exact moment something has gone wrong. The error is reported to
// `/api/client-events` under the action's correlation id (17.2).

import { useReportRenderError } from '@/platform/components/useReportRenderError';
import { Button } from '@/shared/components/ui/button';

export default function ChangeRequestError({
  error,
  reset,
}: {
  readonly error: Error & { readonly digest?: string };
  readonly reset: () => void;
}) {
  useReportRenderError('change_request', error);
  return (
    <div
      role="alert"
      className="mx-auto mt-12 max-w-lg space-y-3 rounded-lg border border-destructive/30 bg-destructive/10 p-6 text-center"
    >
      <h1 className="text-sm font-medium text-destructive">This change request could not load</h1>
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
