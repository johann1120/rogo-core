'use client';

// An error boundary's report (17.2): the caught render error posted once to `/api/client-events`
// at error level, under the current action's correlation id. The api URL and token come from the
// authed layout's provider when the boundary sits inside it, else from what `ClientHealthReporter`
// last handed over (the root boundary, which replaced the document).

import { useEffect } from 'react';

import { useOptionalBrowserApi } from '../../shared/lib/browserApi';
import { clientTelemetryTarget, reportRenderError } from '../lib/clientTelemetry';

export function useReportRenderError(
  boundary: string,
  error: Error & { readonly digest?: string },
): void {
  const api = useOptionalBrowserApi();
  useEffect(() => {
    reportRenderError(boundary, error, api ?? clientTelemetryTarget());
  }, [boundary, error, api]);
}
