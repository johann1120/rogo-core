'use client';

// The offer on a CR that failed or was cancelled (_plans/cr-retro/run-retrospective-service.md,
// 7.4; operator 2026-10-04): only a completed CR looks back by itself; a failed or cancelled one
// does when the person says so. The page shows the offered types it has not run, once, after the
// cancel — a click runs one; not now hides the offer for this CR on this browser.

import type { RunRetrospectivesPageWire } from '@rogo/api-schemas';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  fetchRunRetrospectives,
  runRetrospective,
} from '@/run-insights/lib/runRetrospectivesClient';
import { Banner } from '@/shared/components/ui/banner';
import { Button } from '@/shared/components/ui/button';
import type { BrowserApi } from '@/shared/lib/browserApi';

// The offered types it has not run, with their titles.
function offeredOf(page: RunRetrospectivesPageWire): { id: string; title: string }[] {
  const titles = new Map(page.types.map((t) => [t.id, t.title]));
  return page.offer.map((id) => ({ id, title: titles.get(id) ?? id }));
}

const DISMISSED = (crId: string) => `rogo:retrospectives-offer-dismissed:${crId}`;

function dismissedBefore(crId: string): boolean {
  try {
    return globalThis.localStorage.getItem(DISMISSED(crId)) === '1';
  } catch {
    return false;
  }
}

export function RetrospectiveOffer({
  crId,
  status,
  apiUrl,
  accessToken,
}: {
  readonly crId: string;
  readonly status: string;
  readonly apiUrl: string;
  readonly accessToken: string;
}) {
  const api = useMemo<BrowserApi>(() => ({ apiUrl, accessToken }), [apiUrl, accessToken]);
  const ended = status === 'failed' || status === 'cancelled';
  const [offer, setOffer] = useState<readonly { id: string; title: string }[]>([]);
  const [state, setState] = useState<'idle' | 'sending' | 'asked' | 'error'>('idle');
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!ended || dismissedBefore(crId)) return;
    let live = true;
    fetchRunRetrospectives(api, crId).then(
      (page) => {
        if (!live) return;
        setOffer(offeredOf(page));
      },
      () => {
        // A page that cannot say offers nothing.
      },
    );
    return () => {
      live = false;
    };
  }, [api, crId, ended]);

  const run = useCallback(
    async (typeId: string): Promise<void> => {
      setState('sending');
      try {
        await runRetrospective(api, crId, { typeId, offered: true });
        setState('asked');
      } catch {
        setState('error');
      }
    },
    [api, crId],
  );

  if (!ended || dismissed || (offer.length === 0 && state !== 'asked')) return null;
  return (
    <Banner
      tone="info"
      className="mt-2 flex flex-wrap items-center gap-3"
      data-testid="retro-offer"
    >
      {state === 'asked' ? (
        <span role="status">
          Running. It shows on the{' '}
          <Link href={`/change-requests/${crId}/retrospectives`} className="hover:underline">
            Retrospectives
          </Link>{' '}
          page when it finishes.
        </span>
      ) : (
        <>
          <span>
            This change request {status === 'failed' ? 'failed' : 'was cancelled'}. Look back on it?
          </span>
          {offer.map((type) => (
            <Button
              key={type.id}
              type="button"
              size="sm"
              disabled={state === 'sending'}
              onClick={() => void run(type.id)}
            >
              {type.title}
            </Button>
          ))}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              try {
                globalThis.localStorage.setItem(DISMISSED(crId), '1');
              } catch {
                // Not remembered; it hides for now.
              }
              setDismissed(true);
            }}
          >
            Not now
          </Button>
          {state === 'error' && (
            <span className="text-destructive">
              Could not start it — try the Retrospectives page.
            </span>
          )}
        </>
      )}
    </Banner>
  );
}
