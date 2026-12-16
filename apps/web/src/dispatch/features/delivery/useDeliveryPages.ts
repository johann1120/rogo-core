'use client';

import type {
  InFlightHistoryItem,
  InFlightHistoryPage,
  ProductWorkSummary,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useEffect, useRef, useState } from 'react';
import { browserFetch, useBrowserApi } from '@/shared/lib/browserApi';

interface Page<T> {
  items: T[];
  nextCursor: string | null;
}
export function useDeliveryPages<T>(
  path: string,
  query: URLSearchParams,
  enabled: boolean,
  read: (value: unknown) => Page<T>,
) {
  const api = useBrowserApi();
  const scope = `${path}?${query.toString()}`;
  const active = useRef(scope);
  const [saved, setSaved] = useState<{ scope: string; page: Page<T> } | null>(null);
  const [failure, setFailure] = useState<{ scope: string; message: string } | null>(null);
  const [pendingScope, setPendingScope] = useState<string | null>(null);
  const sending = pendingScope === scope;
  useEffect(() => {
    active.current = scope;
  }, [scope]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    browserFetch<unknown>(api, scope, { signal: controller.signal })
      .then((value) => {
        if (controller.signal.aborted) return;
        setSaved({ scope, page: read(value) });
        setFailure(null);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setFailure({ scope, message: errorMessage(error) });
      });
    return () => {
      controller.abort();
    };
  }, [api, scope, enabled, read]);
  const current = saved?.scope === scope ? saved.page : null;
  const more = (): void => {
    if (current?.nextCursor === null || current === null || sending) return;
    setPendingScope(scope);
    const next = new URLSearchParams(query);
    next.set('cursor', current.nextCursor);
    browserFetch<unknown>(api, `${path}?${next.toString()}`)
      .then((value) => {
        if (active.current !== scope) return;
        const page = read(value);
        setSaved({
          scope,
          page: { items: [...current.items, ...page.items], nextCursor: page.nextCursor },
        });
        setFailure(null);
        setPendingScope(null);
      })
      .catch((error: unknown) => {
        if (active.current === scope) {
          setFailure({ scope, message: errorMessage(error) });
          setPendingScope(null);
        }
      });
  };
  return {
    items: current?.items ?? [],
    nextCursor: current?.nextCursor ?? null,
    error: failure?.scope === scope ? failure.message : null,
    loading: enabled && current === null,
    sending,
    more,
  };
}
export function readHistory(value: unknown): Page<InFlightHistoryItem> {
  return (value as { data: InFlightHistoryPage }).data;
}
export function readDrafts(value: unknown): Page<ProductWorkSummary> {
  const result = value as { data: ProductWorkSummary[]; nextCursor: string | null };
  return { items: result.data, nextCursor: result.nextCursor };
}
