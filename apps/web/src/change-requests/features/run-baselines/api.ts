'use client';

// `GET /run-baselines` — what each workflow step usually costs, takes and how many rounds it runs,
// per run that ran it, and the average run, over the last 30 days
// (_plans/activity-view-rework/implementation-plan.md, 5.2). The same for every change request,
// so a page reads it once: `RunBaselinesProvider` fetches it on mount and every card reads that
// one answer through `useRunBaselines`; a reader with no provider above it fetches its own. The
// api keeps each answer 10 minutes, so a page opened again soon costs it nothing.

import {
  type RunBaselineScope,
  type RunBaselinesWire,
  runBaselinesResponseSchema,
  type StepBaselineWire,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import {
  createContext,
  createElement,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from 'react';

import { useCr } from '@/change-requests/components/CrContext';
import { correlatedFetch } from '@/shared/lib/correlation';

export async function fetchRunBaselines(
  apiUrl: string,
  accessToken: string,
  signal?: AbortSignal,
): Promise<RunBaselinesWire> {
  const res = await correlatedFetch(`${apiUrl}/api/run-baselines`, {
    headers: { authorization: `Bearer ${accessToken}` },
    credentials: 'include',
    ...(signal === undefined ? {} : { signal }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`run-baselines failed (${String(res.status)}): ${body}`);
  }
  return runBaselinesResponseSchema.parse(await res.json()).data;
}

export interface RunBaselinesState {
  // Null until read, and when the read failed (`error` says so).
  readonly baselines: RunBaselinesWire | null;
  readonly error: string | null;
}

const NOT_READ: RunBaselinesState = { baselines: null, error: null };

// One read for the component's life. `enabled: false` reads nothing — the reader that finds a
// `RunBaselinesProvider` above it leaves the reading to it.
function useOwnRunBaselines(enabled: boolean): RunBaselinesState {
  const { apiUrl, accessToken } = useCr();
  const [state, setState] = useState<RunBaselinesState>(NOT_READ);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    fetchRunBaselines(apiUrl, accessToken, controller.signal)
      .then((baselines) => {
        if (!controller.signal.aborted) setState({ baselines, error: null });
      })
      .catch((error_: unknown) => {
        if (controller.signal.aborted) return;
        setState({ baselines: null, error: errorMessage(error_, 'could not read the baselines') });
      });
    return () => {
      controller.abort();
    };
  }, [enabled, apiUrl, accessToken]);
  return state;
}

const RunBaselinesContext = createContext<RunBaselinesState | null>(null);

// The page's one read, mounted inside `CrProvider` (it reads `useCr()`) and above every card.
export function RunBaselinesProvider({ children }: { readonly children: ReactNode }) {
  const value = useOwnRunBaselines(true);
  return createElement(RunBaselinesContext.Provider, { value }, children);
}

// The page's baselines; a reader rendered without the provider (a component spec) reads its own.
export function useRunBaselines(): RunBaselinesState {
  const shared = useContext(RunBaselinesContext);
  const own = useOwnRunBaselines(shared === null);
  return shared ?? own;
}

// One step's row: a change-request step by its step id (`scope: 'cr'`), a phase's step by its own
// step id whatever the phase (`scope: 'phase'`). Null when no run in the window ran it.
export function stepBaselineOf(
  baselines: RunBaselinesWire | null,
  scope: RunBaselineScope,
  stepKey: string,
): StepBaselineWire | null {
  return baselines?.steps.find((s) => s.scope === scope && s.stepKey === stepKey) ?? null;
}
