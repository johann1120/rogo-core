import type { ReactNode } from 'react';
import { env } from '@/env';
import { pageAccessToken } from '@/organization/lib/pageAccessToken';
import { BrowserApiProvider } from '@/shared/lib/browserApi';
export default async function ChangeRequestWindowLayout({
  children,
}: {
  readonly children: ReactNode;
}) {
  const accessToken = await pageAccessToken();
  return (
    <BrowserApiProvider apiUrl={env.apiUrl} accessToken={accessToken}>
      <main className="h-dvh overflow-auto bg-background p-3">{children}</main>
    </BrowserApiProvider>
  );
}
