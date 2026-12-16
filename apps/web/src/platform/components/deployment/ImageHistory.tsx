'use client';

// The image-history dialog's content: reads the page and tracks it shows, and re-reads on Retry
// (_plans/deploy-instances.md, 3.3 and 4.2). Mounted only while the dialog is open, so every
// opening starts on the first page of the instance's own release track, read fresh.

import type { DeploymentInfo, DeploymentTracks } from '@rogo/api-schemas';
import { useEffect, useState } from 'react';

import { fetchDeployment } from '@/platform/lib/deploymentClient';
import { useBrowserApi } from '@/shared/lib/browserApi';

import { type HistoryLoad, ImageHistoryView } from './ImageHistoryView';

interface Query {
  readonly page: number;
  readonly tracks: DeploymentTracks;
  // Bumped by Retry: the same page and tracks, read again.
  readonly attempt: number;
}

type Answer =
  | { readonly kind: 'ready'; readonly info: DeploymentInfo }
  | { readonly kind: 'failed'; readonly error: unknown };

function keyOf(query: Query): string {
  return `${String(query.page)}|${query.tracks}|${String(query.attempt)}`;
}

export function ImageHistory({
  webSha,
  onRead,
}: {
  readonly webSha: string | undefined;
  // Each answer, so the badge behind the dialog says what the dialog says.
  readonly onRead?: (info: DeploymentInfo) => void;
}) {
  const api = useBrowserApi();
  const [query, setQuery] = useState<Query>({ page: 1, tracks: 'own', attempt: 0 });
  // The answer and the query it answers: loading is "no answer for this query yet".
  const [answer, setAnswer] = useState<{ key: string; answer: Answer } | null>(null);
  const key = keyOf(query);

  useEffect(() => {
    const controller = new AbortController();
    fetchDeployment(
      api,
      { page: query.page, tracks: query.tracks, webSha },
      { signal: controller.signal },
    ).then(
      (info) => {
        if (controller.signal.aborted) return;
        setAnswer({ key, answer: { kind: 'ready', info } });
        onRead?.(info);
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setAnswer({ key, answer: { kind: 'failed', error } });
      },
    );
    return () => {
      controller.abort();
    };
  }, [api, key, query.page, query.tracks, webSha, onRead]);

  const load: HistoryLoad = answer?.key === key ? answer.answer : { kind: 'loading' };
  return (
    <ImageHistoryView
      load={load}
      tracks={query.tracks}
      onTracks={(tracks) => {
        setQuery((q) => ({ ...q, page: 1, tracks }));
      }}
      onPage={(page) => {
        setQuery((q) => ({ ...q, page }));
      }}
      onRetry={() => {
        setQuery((q) => ({ ...q, attempt: q.attempt + 1 }));
      }}
    />
  );
}
