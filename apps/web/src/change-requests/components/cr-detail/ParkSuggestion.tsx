'use client';

// The suggestion beside a park (_plans/jev/jev-pilots-implementation.md 4.5): what a decision
// model answers would clear it, as one chip under the park's banner — "Suggested: Redo Design
// review · 0.82" — and never followed: no button, no automatic action. Shown only in the high
// band: nothing in the review band, on `none` (no answer, still being answered, an abstention, an
// older park's) or for `unknown`. The control bar renders it only beside `ProblemBanner`, so
// nothing shows while a merge conflict's panel takes the banner's place (such a park is never
// triaged). Read again whenever the change request moves: the triage bumps it when its row
// completes, so the chip appears without a reload.

import type { ParkSuggestionOption, ParkSuggestion as Suggestion } from '@rogo/api-schemas';
import { useEffect, useState } from 'react';
import { fetchParkSuggestion } from '@/change-requests/lib/crControlClient';
import { Pill } from '@/shared/components/ui/pill';
import type { BrowserApi } from '@/shared/lib/browserApi';
import { PARK_SUGGESTION_CHIP } from '@/shared/lib/status';
import type { CrProblem } from '../../lib/snapshotTypes';

// When the change request's current park began — what a suggestion is read for — or null while
// it is not parked.
export function currentParkAt(status: string, problem: CrProblem | null): string | null {
  return status === 'blocked' && problem?.kind === 'blocked' ? problem.at : null;
}

// The suggestion for the park at `parkAt` (the problem's `at`; null while none), read again on
// every `moved`. An answer read for another park is never returned.
export function useParkSuggestion(
  api: BrowserApi,
  crId: string,
  parkAt: string | null,
  moved: string,
): Suggestion | null {
  const [read, setRead] = useState<{ parkAt: string; suggestion: Suggestion } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `moved` is the trigger — the change request moved, so read again
  useEffect(() => {
    if (parkAt === null) return;
    const gone = new AbortController();
    fetchParkSuggestion(api, crId).then(
      (suggestion) => {
        if (!gone.signal.aborted) setRead({ parkAt, suggestion });
      },
      () => {
        // Best-effort: no suggestion is shown.
      },
    );
    return () => {
      gone.abort();
    };
  }, [api, crId, parkAt, moved]);
  return read !== null && read.parkAt === parkAt ? read.suggestion : null;
}

// What an option says to do, as the page names its steps.
export function suggestionWords(
  option: ParkSuggestionOption,
  activityName: (activityType: string) => string,
): string {
  switch (option.action) {
    case 'resume': {
      return 'Resume';
    }
    case 'override': {
      return 'Override review';
    }
    case 'ask_requester': {
      return 'Ask the requester';
    }
    case 'unknown': {
      return 'Unknown';
    }
    case 'redo': {
      const step = option.step;
      if (step === null) return `Redo step ${String(option.stepIndex ?? '?')}`;
      if (step.kind === 'phases') return 'Redo the implementation';
      if (step.kind === 'gate' && step.label !== null) return `Redo ${step.label}`;
      return `Redo ${step.activityType === null ? 'the step' : activityName(step.activityType)}`;
    }
  }
}

export function ParkSuggestion({
  suggestion,
  activityName,
}: {
  readonly suggestion: Suggestion | null;
  // An activity's name as the rail shows it.
  readonly activityName: (activityType: string) => string;
}) {
  if (suggestion?.status !== 'ready' || suggestion.band !== 'high') return null;
  const top = suggestion.options.at(0);
  if (top === undefined || top.action === 'unknown') return null;
  const version = suggestion.modelVersion === null ? '' : ` (${suggestion.modelVersion})`;
  return (
    <div className="flex shrink-0 items-center gap-2 text-sm" data-testid="park-suggestion">
      <Pill
        className={PARK_SUGGESTION_CHIP}
        title={`Asked of ${suggestion.model}${version}. A suggestion only: nothing runs on its own.`}
      >
        Suggested: {suggestionWords(top, activityName)} · {top.probability.toFixed(2)}
      </Pill>
    </div>
  );
}
