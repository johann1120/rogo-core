'use client';

// What the surface shows before the first payload lands, and when it cannot
// land at all. The failure case matters more than the loading one: the route
// 404s with `NO_DESIGN_REVISION` while the design activity is still rendering
// its documents, and a blank page there reads as a broken review rather than
// an early one.

import Link from 'next/link';

import { Button } from '@/shared/components/ui/button';

import type { DesignReviewApi } from './useDesignReview';

export interface DesignReviewEmptyProps {
  readonly crId: string;
  readonly crNumber: number;
  readonly crTitle: string;
  readonly api: DesignReviewApi;
}

export function DesignReviewEmpty({ crId, crNumber, crTitle, api }: DesignReviewEmptyProps) {
  const message = api.state.error;
  return (
    <div className="flex flex-col gap-3" data-testid="design-review-empty">
      <div className="text-xs text-muted-foreground">CR-{crNumber} · design review</div>
      <h1 className="text-2xl font-semibold">{crTitle}</h1>
      {message === null ? (
        <p className="text-sm text-muted-foreground">
          {api.loading ? 'Loading the design…' : 'No design revision is ready to review yet.'}
        </p>
      ) : (
        <p className="rounded-md border border-warning/30 bg-warning/10 p-3 text-sm text-warning">
          {message}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" onClick={api.refresh}>
          Try again
        </Button>
        <Button asChild variant="ghost">
          <Link href={`/change-requests/${crId}?view=pipeline`}>Open the pipeline view</Link>
        </Button>
      </div>
    </div>
  );
}
