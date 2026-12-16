// What a browser spec (`*.browser.spec.tsx`, the vitest `browser` project) renders a page into and
// measures it with. `TestShell` is the authed shell's real frame (`Shell`, the one
// app/(authed)/layout.tsx draws) with a header of the same height; the readings are the ones the
// Playwright page-height specs took (test/e2e/_helpers/pageHeight.ts), read in the page itself.

import { createElement, Fragment, type ReactElement, type ReactNode } from 'react';
import { Logo } from '@/shared/components/Logo';
import { Shell } from '@/shared/components/layout/Shell';

const LINKS = ['Delivery', 'Admin'];

/** The shell around a page: the header's logo, links and account, then `main`. */
export function TestShell({
  children,
  banner,
}: {
  readonly children: ReactNode;
  readonly banner?: ReactNode;
}): ReactElement {
  return createElement(Shell, {
    start: createElement(
      Fragment,
      null,
      createElement(
        'div',
        { className: 'flex items-center gap-1.5' },
        createElement(
          'a',
          {
            href: '/',
            'aria-label': 'RogoRails home',
            className: 'flex items-center -translate-y-[6px]',
          },
          createElement(Logo, { className: 'text-[1.75rem]' }),
        ),
      ),
      ...LINKS.map((name) =>
        createElement(
          'a',
          { key: name, href: '#', className: 'border-b-2 border-transparent pb-0.5' },
          name,
        ),
      ),
    ),
    end: createElement('span', { className: 'text-muted-foreground' }, 'operator@shyfox.ai'),
    banner,
    children,
  });
}

function one(selector: string, root: ParentNode = document): HTMLElement {
  const found = root.querySelector<HTMLElement>(selector);
  if (found === null) throw new Error(`nothing matches ${selector}`);
  return found;
}

/** The list's entry at `index`, which the spec knows is there. */
export function nth<T>(list: readonly T[], index: number): T {
  const found = list.at(index);
  if (found === undefined) throw new Error(`nothing at ${String(index)}`);
  return found;
}

export function main(): HTMLElement {
  return one('main');
}

export function header(): HTMLElement {
  return one('header');
}

/** Fonts can change wrapping; require 500ms of steady document height after them. */
export async function waitForSteadyHeight(): Promise<void> {
  await document.fonts.ready;
  const root = document.documentElement;
  let height = root.scrollHeight;
  let steadySince = performance.now();
  const started = steadySince;
  while (performance.now() - started < 10_000) {
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    if (root.scrollHeight !== height) {
      height = root.scrollHeight;
      steadySince = performance.now();
    }
    // The e2e helper waited 500ms; a component render has no late fetch or font to wait for.
    if (performance.now() - steadySince >= 200) return;
  }
  throw new Error('Document height did not settle within 10s');
}

export function fittedPage(): HTMLElement {
  return one('main > [data-slot="fitted-page"]');
}

export function fittedRegions(): HTMLElement[] {
  return [...fittedPage().querySelectorAll<HTMLElement>('[data-fitted-region]')];
}

export function fittedRegion(): HTMLElement {
  const regions = fittedRegions();
  if (regions.length !== 1) throw new Error(`${String(regions.length)} fitted regions, not one`);
  return nth(regions, 0);
}

export async function documentOverflow(): Promise<number> {
  await waitForSteadyHeight();
  return document.documentElement.scrollHeight - document.documentElement.clientHeight;
}

/** Document coordinates, so the reading is also useful after scrolling. */
export async function bottomEdge(element: Element): Promise<number> {
  await waitForSteadyHeight();
  return element.getBoundingClientRect().bottom + window.scrollY;
}

/** Positive space below flow content is unexplained layout overflow. */
export async function flowPageGap(): Promise<number> {
  await waitForSteadyHeight();
  const last = main().lastElementChild;
  if (last === null) throw new Error('Main has no content');
  const contentBottom = last.getBoundingClientRect().bottom + window.scrollY;
  return (
    document.documentElement.scrollHeight -
    (contentBottom + Number.parseFloat(getComputedStyle(main()).paddingBottom))
  );
}

export async function elementHeight(element: Element): Promise<number> {
  await waitForSteadyHeight();
  return element.getBoundingClientRect().height;
}

export async function elementOverflow(element: Element): Promise<number> {
  await waitForSteadyHeight();
  return element.scrollHeight - element.clientHeight;
}

export function mainPaddingBottom(): number {
  return Number.parseFloat(getComputedStyle(main()).paddingBottom);
}

/** `n` rem in pixels, at the document's font size. */
export function rem(n: number): number {
  return n * Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
}

/** Whether any of the element is inside the window (Playwright's `toBeInViewport`). */
export function inViewport(element: Element): boolean {
  const box = element.getBoundingClientRect();
  return (
    box.width > 0 &&
    box.height > 0 &&
    box.bottom > 0 &&
    box.right > 0 &&
    box.top < window.innerHeight &&
    box.left < window.innerWidth
  );
}
