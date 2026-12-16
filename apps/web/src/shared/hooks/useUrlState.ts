'use client';

// State that lives in the URL: the Work Items list's filters, the open work
// item and the folded sections (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 3), so every view has a link and Back undoes it.
//
// The URL is the state, not a copy of it: a reader computes what it needs from
// `get`/`getAll` during render, and a writer calls `set`, which changes the
// URL and nothing else. The server page reads the same search params, so a
// change that the server renders (the filters) round-trips through it.

import type { Route } from 'next';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

// `null` or an empty list removes the key; a list is written comma-joined.
export type UrlUpdate = Record<string, string | readonly string[] | null>;

export interface UrlState {
  get(key: string): string | null;
  // A comma-joined (or repeated) value, as a list; empty when absent.
  getAll(key: string): string[];
  // The URL these updates would make, for a link.
  href(updates: UrlUpdate): string;
  // `push` adds a history entry (opening a work item); `replace`, the
  // default, does not (typing a filter). `shallow` writes the URL without a
  // server render — for state the page works out in the browser (the
  // Dashboard's filters); Next's router follows the native history call, so
  // `useSearchParams` still sees it.
  set(updates: UrlUpdate, options?: UrlSetOptions): void;
}

export interface UrlSetOptions {
  readonly history?: 'push' | 'replace';
  readonly shallow?: boolean;
}

export function applyUrlUpdate(current: URLSearchParams, updates: UrlUpdate): URLSearchParams {
  const next = new URLSearchParams(current);
  for (const [key, value] of Object.entries(updates)) {
    if (value === null || (typeof value !== 'string' && value.length === 0) || value === '') {
      next.delete(key);
    } else {
      next.set(key, typeof value === 'string' ? value : value.join(','));
    }
  }
  return next;
}

export function valuesOf(params: URLSearchParams, key: string): string[] {
  return params
    .getAll(key)
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter((value) => value !== '');
}

export function useUrlState(): UrlState {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const href = (updates: UrlUpdate): string => {
    const query = applyUrlUpdate(params, updates).toString();
    return query === '' ? pathname : `${pathname}?${query}`;
  };

  return {
    get: (key) => params.get(key),
    getAll: (key) => valuesOf(params, key),
    href,
    set: (updates, options) => {
      // Typed routes cannot see through a computed query string; the path is
      // this page's own.
      const target = href(updates) as Route;
      if (options?.shallow === true) {
        if (options.history === 'push') globalThis.history.pushState(null, '', target);
        else globalThis.history.replaceState(null, '', target);
      } else if (options?.history === 'push') router.push(target, { scroll: false });
      else router.replace(target, { scroll: false });
    },
  };
}
