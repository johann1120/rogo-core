'use client';

// One ask of a change request, as the step's card shows it (_plans/mvp-rework/05-asking-the-person.md):
// found by its ticket. `which` must be stable (memoised) — a new object reads again.

import type { PersonAskAnswerItem, PersonAskView } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { useCallback, useEffect, useState } from 'react';

import type { BrowserApi } from '@/shared/lib/browserApi';
import { listPersonAsks, sendPersonAskAnswers } from './personAskClient';

export interface PersonAskWhich {
  readonly ticketId: string;
}

export interface PersonAskState {
  readonly ask: PersonAskView | null;
  readonly loading: boolean;
  readonly error: string | null;
  // Resolves once the api took the answers; throws with its refusal otherwise.
  readonly send: (answers: readonly PersonAskAnswerItem[]) => Promise<void>;
}

interface Read {
  readonly which: PersonAskWhich;
  readonly ask: PersonAskView | null;
  readonly error: string | null;
}

export function usePersonAsk(api: BrowserApi, crId: string, which: PersonAskWhich): PersonAskState {
  const [read, setRead] = useState<Read | null>(null);
  const [sent, setSent] = useState<PersonAskView | null>(null);

  useEffect(() => {
    let live = true;
    listPersonAsks(api, crId)
      .then((asks) => {
        if (!live) return;
        const ask = asks.findLast((candidate) => candidate.ticketId === which.ticketId) ?? null;
        setRead({ which, ask, error: null });
      })
      .catch((error_: unknown) => {
        if (!live) return;
        const error = errorMessage(error_, 'Could not read the question.');
        setRead({ which, ask: null, error });
      });
    return () => {
      live = false;
    };
  }, [api, crId, which]);

  const current = read !== null && read.which === which;
  const ask = sent ?? (current ? read.ask : null);

  const send = useCallback(
    async (answers: readonly PersonAskAnswerItem[]): Promise<void> => {
      if (ask === null) return;
      await sendPersonAskAnswers(api, crId, ask.id, answers);
      const asks = await listPersonAsks(api, crId);
      setSent(asks.find((candidate) => candidate.id === ask.id) ?? ask);
    },
    [api, ask, crId],
  );

  return { ask, loading: !current, error: current ? read.error : null, send };
}
