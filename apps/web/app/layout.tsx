import type { ReactNode } from 'react';

import { DevToolsThemeSync } from '@/shared/components/DevToolsThemeSync';

import './globals.css';

export const metadata = {
  title: 'RogoRails',
  description: 'Agent-driven development framework',
};

/**
 * No theme script: OS dark mode is applied by a `prefers-color-scheme` block in
 * globals.css, so there is no flash and no `<script>` in the React tree (React
 * never executes those on the client and warns about them). In development
 * DevToolsThemeSync sets `.dark` / `.light` so the DevTools "N" setting wins.
 */
export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-screen bg-background text-foreground antialiased">
        {process.env.NODE_ENV === 'production' ? null : <DevToolsThemeSync />}
        {children}
      </body>
    </html>
  );
}
