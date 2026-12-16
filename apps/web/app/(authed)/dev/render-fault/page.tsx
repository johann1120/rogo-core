// A dev-only page whose button throws a render error (run-logging 17.2): what
// the web smoke spec clicks to prove the authed error boundary reports to
// `/api/client-events` under the click's correlation id. It exists only where
// AUTH_BYPASS is on, which the authed layout refuses in production.

import { notFound } from 'next/navigation';

import { env } from '@/env';
import { RenderFault } from '@/platform/components/RenderFault';

export default function RenderFaultPage() {
  if (!env.authBypass) notFound();
  return (
    <main className="mx-auto mt-12 flex max-w-lg flex-col items-center gap-3">
      <p className="text-sm text-muted-foreground">
        A dev seam: the button below throws while rendering.
      </p>
      <RenderFault />
    </main>
  );
}
