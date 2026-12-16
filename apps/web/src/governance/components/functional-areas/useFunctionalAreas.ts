'use client';

// The functional areas of a set of repositories, for a screen that is not
// handed the catalog as props (the intake compose card, a change request's
// area editor): `GET /api/functional-areas` through `workItemsClient`, the one route
// every screen lists functional areas from
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 1).
//
// Answers are kept in a small in-memory cache keyed by the sorted ids, so a
// second picker over the same repositories — or the same one after a remount —
// draws at once. The cache is a store outside React, read through
// `useSyncExternalStore`; the effect's only job is the request itself: it
// starts one when the ids change and there is no fresh answer, and aborts it
// when they change again or the screen goes.
//
// The api is passed in rather than read from `useBrowserApi()`, because the
// surfaces that use this still take `apiUrl` and `accessToken` as props.

import type { RepositoryFunctionalAreas } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useEffect, useSyncExternalStore } from 'react';

import type { BrowserApi } from '@/shared/lib/browserApi';
import { fetchFunctionalAreas } from '@/work-tracking/lib/workItemsClient';

/** How long an answer is served without asking again. The store itself refreshes every few minutes. */
const FRESH_MS = 60_000;
/** Answers kept; the oldest goes first. */
const MAX_ENTRIES = 20;

interface Entry {
  /** `null` until a request has answered for these ids. */
  readonly repositories: readonly RepositoryFunctionalAreas[] | null;
  readonly error: string | null;
  readonly at: number;
}

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();

function write(key: string, entry: Entry): void {
  entries.delete(key);
  entries.set(key, entry);
  for (const stale of [...entries.keys()].slice(0, Math.max(0, entries.size - MAX_ENTRIES))) {
    entries.delete(stale);
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// The server has no cache: it renders every screen as loading.
function noEntry(): null {
  return null;
}

/** Forget every answer. For specs, which share the module between cases. */
export function clearFunctionalAreasCache(): void {
  entries.clear();
  for (const listener of listeners) listener();
}

const NONE: readonly RepositoryFunctionalAreas[] = [];

export interface FunctionalAreasState {
  /** In the order the api returned them; empty while loading, on an error, or for no ids. */
  readonly repositories: readonly RepositoryFunctionalAreas[];
  readonly loading: boolean;
  readonly error: string | null;
}

export function useFunctionalAreas(
  api: BrowserApi,
  repositoryIds: readonly string[],
): FunctionalAreasState {
  const { apiUrl, accessToken } = api;
  // One key per set of ids, whatever their order or repeats: it is both the
  // cache key and what the effect depends on, so a new array with the same ids
  // neither refetches nor misses the cache.
  const key = [...new Set(repositoryIds.filter((id) => id !== ''))]
    .toSorted((a, b) => a.localeCompare(b))
    .join(',');
  const entry = useSyncExternalStore(subscribe, () => entries.get(key) ?? null, noEntry);

  useEffect(() => {
    if (key === '') return;
    const cached = entries.get(key);
    if (cached?.repositories != null && Date.now() - cached.at < FRESH_MS) return;
    const controller = new AbortController();
    fetchFunctionalAreas({ apiUrl, accessToken }, key.split(','), controller.signal)
      .then((response) => {
        write(key, { repositories: response.repositories, error: null, at: Date.now() });
      })
      .catch((error_: unknown) => {
        if (controller.signal.aborted) return;
        // An answer already on screen stays there; the error says it may be old.
        write(key, {
          repositories: cached?.repositories ?? null,
          error: errorMessage(error_, 'could not load the functional areas'),
          at: cached?.at ?? 0,
        });
      });
    return () => {
      controller.abort();
    };
  }, [apiUrl, accessToken, key]);

  if (key === '') return { repositories: NONE, loading: false, error: null };
  return {
    repositories: entry?.repositories ?? NONE,
    loading: entry === null,
    error: entry?.error ?? null,
  };
}
