'use client';

// A change request's snapshot, for a conversation view that knows only its conversation — and so
// only the CR's id, from the conversation's ref (_plans/conversation-windows-and-detail-level.md,
// 3.4). On the CR page it is the page's own live snapshot (`LiveCrSnapshotProvider`, given by
// `CrLiveView`), so a docked view adds no read of its own; anywhere else (the conversation's
// window) it is read, and read again every few seconds while mounted, as the run's window always
// did. `refetch` asks for it again now: the page's `refetchNow`, or one more read.

import { errorMessage } from '@rogo/api-schemas/primitives';
import type { ReactNode } from 'react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { fetchCrSnapshot } from '@/change-requests/lib/crClient';
import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';
import { useBrowserApi } from '@/shared/lib/browserApi';

// How often a view away from its CR's page reads the CR again.
export const CR_READ_REFRESH_MS = 3000;

interface LiveCr {
  readonly snapshot: CrSnapshot;
  readonly refetchNow: () => void;
}

const LiveCrContext = createContext<LiveCr | null>(null);

// The CR page's live snapshot, for the views docked on it.
export function LiveCrSnapshotProvider({
  snapshot,
  refetchNow,
  children,
}: LiveCr & { readonly children: ReactNode }) {
  const value = useMemo(() => ({ snapshot, refetchNow }), [snapshot, refetchNow]);
  return <LiveCrContext.Provider value={value}>{children}</LiveCrContext.Provider>;
}

// `refetch` while nothing is read here (on the CR's page, or unmounted).
function notReading(): void {
  // The page's snapshot is the read, or the view is gone: nothing to ask again.
}

export interface CrRead {
  // Null until first read.
  readonly snapshot: CrSnapshot | null;
  // The last read failed: what is shown may be behind (or nothing is, before the first).
  readonly error: string | null;
  readonly refetch: () => void;
}

export function useCrRead(crId: string): CrRead {
  const live = useContext(LiveCrContext);
  const onPage = live !== null && live.snapshot.changeRequest.id === crId;
  const api = useBrowserApi();
  const [snapshot, setSnapshot] = useState<CrSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The mounted read's own loader, for `refetch`.
  const loadNow = useRef<() => void>(notReading);

  useEffect(() => {
    if (onPage) return;
    let mounted = true;
    const load = (): void => {
      fetchCrSnapshot(api.apiUrl, api.accessToken, crId).then(
        (read) => {
          if (!mounted) return;
          setSnapshot(read);
          setError(null);
        },
        (error_: unknown) => {
          if (mounted) setError(errorMessage(error_, 'The change request could not be read'));
        },
      );
    };
    loadNow.current = load;
    load();
    const timer = setInterval(load, CR_READ_REFRESH_MS);
    return () => {
      mounted = false;
      loadNow.current = notReading;
      clearInterval(timer);
    };
  }, [api, crId, onPage]);

  const again = useCallback(() => {
    loadNow.current();
  }, []);
  if (onPage) return { snapshot: live.snapshot, error: null, refetch: live.refetchNow };
  return { snapshot, error, refetch: again };
}
