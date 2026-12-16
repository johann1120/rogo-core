// Next's App Router, as a browser spec needs it: one server page rendered at a URL in the spec's
// own window, read again (awaited, `serverRender`) whenever the router navigates — `push`,
// `replace`, `refresh`, Back and Forward (`popstate`) — while a shallow write
// (`history.pushState` / `replaceState` from the page) moves `useSearchParams` without a server
// read, as the App Router does. Mock `next/navigation` with `navigationMock`:
//
//   vi.mock('next/navigation', async () => (await import('<rel>/test/browser/next-app')).navigationMock);
//
// then `renderApp(page, wrap, '/work-items?proposal=…')`. `closeApp()` puts the window's own URL
// back.

import { type RenderResult, render } from '@testing-library/react';
import {
  createElement,
  type ReactElement,
  type ReactNode,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react';

import { serverRender } from './server';

type Search = Record<string, string | string[]>;
type Page = (search: Search) => Promise<ReactNode> | ReactNode;

const listeners = new Set<() => void>();
const navigations = new Set<() => void>();
let original: {
  href: string;
  push: History['pushState'];
  replace: History['replaceState'];
} | null = null;

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function href(): string {
  return `${globalThis.location.pathname}${globalThis.location.search}`;
}

function navigate(): void {
  notify();
  for (const read of navigations) read();
}

function searchOf(): Search {
  const search = new Map<string, string | string[]>();
  for (const [key, value] of new URLSearchParams(globalThis.location.search)) {
    const had = search.get(key);
    search.set(key, had === undefined ? value : [had, value].flat());
  }
  return Object.fromEntries(search);
}

const router = {
  push: (to: string) => {
    globalThis.history.pushState(null, '', to);
    navigate();
  },
  replace: (to: string) => {
    globalThis.history.replaceState(null, '', to);
    navigate();
  },
  refresh: () => {
    navigate();
  },
  back: () => {
    globalThis.history.back();
  },
  forward: () => {
    globalThis.history.forward();
  },
  prefetch: (_href: string): void => {
    // Nothing to fetch ahead: every read is the spec's.
  },
};

function useHref(): string {
  return useSyncExternalStore(subscribe, href);
}

export const navigationMock = {
  useRouter: () => router,
  usePathname: () => new URL(useHref(), globalThis.location.origin).pathname,
  useSearchParams: () => new URLSearchParams(new URL(useHref(), globalThis.location.origin).search),
  unstable_rethrow: (_error: unknown): void => {
    // Rethrows Next's own control-flow errors; the stubbed reads throw none.
  },
  redirect: (to: string) => {
    throw new Error(`redirect to ${to}`);
  },
  notFound: () => {
    throw new Error('not found');
  },
};

function onPopState(): void {
  navigate();
}

function App({
  page,
  wrap,
}: {
  readonly page: Page;
  readonly wrap: (node: ReactNode) => ReactElement;
}) {
  const [tree, setTree] = useState<ReactNode>(null);
  useEffect(() => {
    let current = 0;
    const read = () => {
      current += 1;
      const mine = current;
      void serverRender(page(searchOf())).then((next) => {
        // A later navigation's read wins.
        if (mine === current) setTree(next);
      });
    };
    navigations.add(read);
    read();
    return () => {
      navigations.delete(read);
    };
  }, [page]);
  return wrap(tree);
}

/** Renders `page` at `url` inside `wrap` (the shell and providers), as Next would serve it. */
export function renderApp(
  page: Page,
  wrap: (node: ReactNode) => ReactElement,
  url: string,
): RenderResult {
  if (original === null) {
    original = {
      href: href(),
      push: globalThis.history.pushState.bind(globalThis.history),
      replace: globalThis.history.replaceState.bind(globalThis.history),
    };
    const { push, replace } = original;
    globalThis.history.pushState = (...args: Parameters<History['pushState']>) => {
      push(...args);
      notify();
    };
    globalThis.history.replaceState = (...args: Parameters<History['replaceState']>) => {
      replace(...args);
      notify();
    };
    globalThis.addEventListener('popstate', onPopState);
  }
  globalThis.history.replaceState(null, '', url);
  return render(createElement(App, { page, wrap }));
}

/** The window's own URL and history back, for the next spec. */
export function closeApp(): void {
  if (original === null) return;
  globalThis.removeEventListener('popstate', onPopState);
  globalThis.history.pushState = original.push;
  globalThis.history.replaceState = original.replace;
  original.replace(null, '', original.href);
  original = null;
  listeners.clear();
  navigations.clear();
}
