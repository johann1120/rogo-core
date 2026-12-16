import type { ReactNode } from 'react';
import { PageMenuProvider, PageMenuSlot } from './PageMenu';

/**
 * The authed shell's frame (app/(authed)/layout.tsx): the header's row, the banner under it and
 * `main`, on a grid as tall as the screen. The layout fills the slots with what only the server
 * knows (the person, the tenant, the instance); the frame is here so a browser spec measures the
 * same boxes the app draws (`Shell.browser.spec.tsx`, the page-height specs).
 */
export function Shell({
  beacon,
  start,
  end,
  banner,
  children,
}: Readonly<{
  /** Outside-React beacons, hidden: they take no cell of the grid. */
  beacon?: ReactNode;
  /** The header's left side: the logo, the tenant and the links. */
  start: ReactNode;
  /** The header's right side: Ask, the bell and the account. */
  end: ReactNode;
  /** Under the header, above main: why the app cannot work, or nothing. */
  banner?: ReactNode;
  children: ReactNode;
}>) {
  return (
    <PageMenuProvider>
      <div className="group/shell min-h-screen grid grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_1fr] has-[[data-fullscreen-workspace]]:h-dvh has-[[data-fullscreen-workspace]]:min-h-0">
        {beacon}
        {/* On a phone the row (tenant, links, account) is wider than the screen: it scrolls
      sideways inside the header, so the page itself never does. From a tablet up it is as
      wide as the screen, with no cap: a wide screen gets a wide page. */}
        <header className="border-b overflow-x-auto">
          <nav className="w-max min-w-full flex items-center justify-between gap-6 px-6 py-3">
            <div className="flex items-center gap-6 text-sm">{start}</div>
            <div className="flex items-center gap-3 text-sm">
              <PageMenuSlot />
              {end}
            </div>
          </nav>
        </header>
        {banner}
        <main className="w-full row-start-3 px-6 py-8 has-[>[data-fullscreen-workspace]]:min-h-0 has-[>[data-fullscreen-workspace]]:overflow-hidden has-[>[data-fullscreen-workspace]]:p-0">
          {children}
        </main>
      </div>
    </PageMenuProvider>
  );
}
