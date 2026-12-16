'use client';

// The header's plain "Ask" (intake-reruns-and-ask-about-intake 6.3), under the customer picked
// beside the logo NOW: read from the tenant context at render, so a switch made after the layout
// rendered on the server is the one the Ask opens under. With none picked the opener asks which.

import { AskButton } from '@/agent-execution/components/assist/AskButton';
import { useTenant } from '@/organization/components/tenant/TenantProvider';

export function HeaderAsk({
  apiUrl,
  accessToken,
}: Readonly<{ apiUrl: string; accessToken: string }>) {
  const tenant = useTenant();
  return (
    <AskButton
      kind="ask"
      {...(tenant !== null && { customerId: tenant.customerId })}
      label="Ask"
      apiUrl={apiUrl}
      accessToken={accessToken}
    />
  );
}
