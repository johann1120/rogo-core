'use client';

// The root error boundary (Next's `global-error`): a throw in the root layout
// or anywhere no nearer boundary catches. It replaces the whole document, so
// it renders its own <html> and <body> and imports the global styles itself.
// The error is reported to `/api/client-events` under the action's
// correlation id, to the api URL the page handed over before it broke (17.2).

import { useReportRenderError } from '@/platform/components/useReportRenderError';
import { Button } from '@/shared/components/ui/button';

import './globals.css';

export default function GlobalError({
  error,
  reset,
}: {
  readonly error: Error & { readonly digest?: string };
  readonly reset: () => void;
}) {
  useReportRenderError('global', error);
  return (
    <html lang="en">
      <body className="min-h-screen bg-background text-foreground antialiased">
        <div
          role="alert"
          className="mx-auto mt-12 max-w-lg space-y-3 rounded-lg border border-destructive/30 bg-destructive/10 p-6 text-center"
        >
          <h1 className="text-sm font-medium text-destructive">Something went wrong</h1>
          <p className="text-xs text-muted-foreground">{error.message}</p>
          {error.digest !== undefined && (
            <p className="font-mono text-xs text-muted-foreground">digest: {error.digest}</p>
          )}
          <Button type="button" variant="outline" onClick={reset}>
            Try again
          </Button>
        </div>
      </body>
    </html>
  );
}
