'use client';

// `GET /change-requests/:id/changes` — what a phase changed, for the plan
// strip's file rows, the implementation cards (activity-cards-rework Phase 3)
// and the plan panel's Files changed tab. One fetch per phase: a committed
// phase's range is fixed by its commit, so it is fetched again only when the
// phase's `commitSha` moves (a redo re-commits the same phase id, and
// `recordPhaseChanges` upserts its rows); while `to === null` (the running
// phase, read from the worktree) the entry is invalidated on every snapshot
// change to that phase's activity records, so a running developer's numbers
// move. `PhaseChangesProvider` runs it once per page, so every reader shares
// one cache and a tab switch fetches nothing.

import {
  type ChangedFileWire,
  fileDiffResponseSchema,
  phaseChangesResponseSchema,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import {
  createContext,
  createElement,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';

import { useCr } from '@/change-requests/components/CrContext';
import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';
import { correlatedFetch } from '@/shared/lib/correlation';

export interface PhaseChangesWire {
  readonly from: string | null;
  readonly to: string | null;
  readonly files: readonly ChangedFileWire[];
}

function headers(accessToken: string): Record<string, string> {
  return { authorization: `Bearer ${accessToken}` };
}

class ChangesReadError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function failure(res: Response, what: string): Promise<never> {
  const body = await res.text();
  throw new ChangesReadError(`${what} failed (${String(res.status)}): ${body}`, res.status);
}

export async function fetchChanges(
  apiUrl: string,
  accessToken: string,
  crId: string,
  phaseId: string | null,
  signal?: AbortSignal,
  reviewRecordId?: string,
): Promise<PhaseChangesWire> {
  const params = new URLSearchParams({
    ...(phaseId !== null && { phaseId }),
    ...(reviewRecordId !== undefined && { reviewRecordId }),
  });
  const query = params.size === 0 ? '' : `?${params.toString()}`;
  const res = await correlatedFetch(`${apiUrl}/api/change-requests/${crId}/changes${query}`, {
    headers: headers(accessToken),
    credentials: 'include',
    ...(signal === undefined ? {} : { signal }),
  });
  if (!res.ok) return failure(res, 'changes');
  return phaseChangesResponseSchema.parse(await res.json()).data;
}

export async function fetchFileDiff(
  apiUrl: string,
  accessToken: string,
  crId: string,
  phaseId: string,
  path: string,
  reviewRecordId?: string,
): Promise<{ diff: string; truncated: boolean }> {
  const params = new URLSearchParams({
    phaseId,
    path,
    ...(reviewRecordId !== undefined && { reviewRecordId }),
  });
  const res = await correlatedFetch(
    `${apiUrl}/api/change-requests/${crId}/changes/file?${params.toString()}`,
    { headers: headers(accessToken), credentials: 'include' },
  );
  if (!res.ok) return failure(res, 'changes/file');
  return fileDiffResponseSchema.parse(await res.json()).data;
}

// `GET /:id/file?path=…` — a produced document's content: the worktree while
// the phase is running, the `produced_documents` store once it is gone
// (activity-cards-rework Phase 3). Fallback for a card whose in-memory
// `deliverablePreview` did not carry the document (an older record, or a
// contract that never populated it) — same content, one lazy round trip
// instead of none at all.
export async function fetchCrFile(
  apiUrl: string,
  accessToken: string,
  crId: string,
  path: string,
): Promise<string | null> {
  const params = new URLSearchParams({ path });
  const res = await correlatedFetch(
    `${apiUrl}/api/change-requests/${crId}/file?${params.toString()}`,
    {
      headers: headers(accessToken),
      credentials: 'include',
    },
  );
  if (!res.ok) return failure(res, 'file');
  const body = (await res.json()) as { data?: { content?: string | null } };
  return body.data?.content ?? null;
}

// What can move a phase's numbers: its commit (a redo re-commits the same
// phase id), or — while it runs — any of its records changing status or
// completing. Cheap to compare, and exactly the invalidation rule.
export function phaseFingerprint(snapshot: CrSnapshot, phaseId: string): string {
  const phase = snapshot.phases.find((p) => p.phase.id === phaseId);
  if (phase === undefined) return '';
  return [
    phase.phase.commitSha ?? '',
    phase.phase.status,
    ...phase.activityRecords.map((r) => `${r.id}:${r.status}:${r.completedAt ?? ''}`),
  ].join('|');
}

interface CacheEntry {
  readonly fingerprint: string;
  readonly value: PhaseChangesWire;
}

// The commit a fingerprint names — its first field.
function commitOf(fingerprint: string): string {
  return fingerprint.slice(0, fingerprint.indexOf('|'));
}

// Whether a cached phase still holds: a committed one while its commit is the
// one it was read at, a running one while nothing in it moved.
function stillValid(cached: CacheEntry, fingerprint: string): boolean {
  if (cached.value.to !== null) return commitOf(cached.fingerprint) === commitOf(fingerprint);
  return cached.fingerprint === fingerprint;
}

export interface PhaseChangesState {
  // phaseId → what `/changes` returned. A phase absent here has not been
  // fetched yet (or the fetch failed — `errors` says so).
  readonly byPhase: ReadonlyMap<string, PhaseChangesWire>;
  readonly errors: ReadonlyMap<string, string>;
  readonly loadDiff: (
    phaseId: string,
    path: string,
  ) => Promise<{ diff: string; truncated: boolean }>;
}

// Every phase's changes, kept current with the snapshot. The cache lives for
// the component's life; a committed phase (`to !== null`) is refetched only
// when its commit changes. `enabled: false` fetches nothing — the reader
// that finds a `PhaseChangesProvider` above it leaves the fetching to it.
export function usePhaseChanges(snapshot: CrSnapshot, enabled = true): PhaseChangesState {
  const { crId, apiUrl, accessToken } = useCr();
  const cache = useRef(new Map<string, CacheEntry>());
  const [byPhase, setByPhase] = useState<ReadonlyMap<string, PhaseChangesWire>>(new Map());
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(new Map());

  // One string the effect can key on: which phases exist and what could have
  // moved their working-tree numbers.
  const fingerprints = snapshot.phases
    .map((p) => `${p.phase.id}=${phaseFingerprint(snapshot, p.phase.id)}`)
    .join('\n');

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    for (const line of fingerprints.split('\n')) {
      if (line === '') continue;
      const eq = line.indexOf('=');
      const phaseId = line.slice(0, eq);
      const fingerprint = line.slice(eq + 1);
      const cached = cache.current.get(phaseId);
      if (cached !== undefined && stillValid(cached, fingerprint)) continue;
      fetchChanges(apiUrl, accessToken, crId, phaseId, controller.signal)
        .then((value) => {
          if (controller.signal.aborted) return;
          cache.current.set(phaseId, { fingerprint, value });
          setByPhase((prev) => new Map(prev).set(phaseId, value));
          setErrors((prev) => {
            if (!prev.has(phaseId)) return prev;
            const next = new Map(prev);
            next.delete(phaseId);
            return next;
          });
        })
        .catch((error_: unknown) => {
          if (controller.signal.aborted) return;
          setErrors((prev) =>
            new Map(prev).set(phaseId, errorMessage(error_, 'could not read the changes')),
          );
        });
    }
    return () => {
      controller.abort();
    };
  }, [enabled, fingerprints, apiUrl, accessToken, crId]);

  const loadDiff = (phaseId: string, path: string) =>
    fetchFileDiff(apiUrl, accessToken, crId, phaseId, path);

  return { byPhase, errors, loadDiff };
}

const PhaseChangesContext = createContext<PhaseChangesState | null>(null);

export interface FixRef {
  readonly phaseId: string;
  readonly reviewRecordId: string;
}

interface FixCache {
  readonly files: Map<string, Promise<PhaseChangesWire>>;
  readonly diffs: Map<string, Promise<{ diff: string; truncated: boolean }>>;
}

const newFixCache = (): FixCache => ({ files: new Map(), diffs: new Map() });

const FixCacheContext = createContext<FixCache | null>(null);

function once<T>(cache: Map<string, Promise<T>>, key: string, read: () => Promise<T>): Promise<T> {
  const held = cache.get(key);
  if (held !== undefined) return held;
  const reading = read().catch((error: unknown) => {
    cache.delete(key);
    throw error;
  });
  cache.set(key, reading);
  return reading;
}

export type FixChangesState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'not_stored' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly files: readonly ChangedFileWire[] };

function unreadFix(error: unknown): FixChangesState {
  return error instanceof ChangesReadError && error.status === 404
    ? { kind: 'not_stored' }
    : { kind: 'error', message: errorMessage(error, 'could not read what the fix changed') };
}

export function useFixChanges({ phaseId, reviewRecordId }: FixRef): {
  readonly state: FixChangesState;
  readonly loadDiff: (path: string) => Promise<{ diff: string; truncated: boolean }>;
} {
  const { crId, apiUrl, accessToken } = useCr();
  const shared = useContext(FixCacheContext);
  const [own] = useState(newFixCache);
  const cache = shared ?? own;
  const [read, setRead] = useState<{ readonly of: string; readonly state: FixChangesState } | null>(
    null,
  );
  useEffect(() => {
    let live = true;
    const show = (state: FixChangesState): void => {
      if (live) setRead({ of: reviewRecordId, state });
    };
    once(cache.files, reviewRecordId, () =>
      fetchChanges(apiUrl, accessToken, crId, phaseId, undefined, reviewRecordId),
    )
      .then((value) => {
        show({ kind: 'ready', files: value.files });
      })
      .catch((error: unknown) => {
        show(unreadFix(error));
      });
    return () => {
      live = false;
    };
  }, [cache, apiUrl, accessToken, crId, phaseId, reviewRecordId]);
  return {
    state: read?.of === reviewRecordId ? read.state : { kind: 'loading' },
    loadDiff: (path) =>
      once(cache.diffs, `${reviewRecordId}\n${path}`, () =>
        fetchFileDiff(apiUrl, accessToken, crId, phaseId, path, reviewRecordId),
      ),
  };
}

// The page's one `usePhaseChanges`, mounted inside `CrProvider` (it reads
// `useCr()`) and above everything that shows a phase's files — the step
// card and the plan panel's Files changed tab — so they share one cache and
// switching tabs refetches nothing.
export function PhaseChangesProvider({
  snapshot,
  children,
}: {
  readonly snapshot: CrSnapshot;
  readonly children: ReactNode;
}) {
  const value = usePhaseChanges(snapshot);
  const [fixes] = useState(newFixCache);
  return createElement(
    PhaseChangesContext.Provider,
    { value },
    createElement(FixCacheContext.Provider, { value: fixes }, children),
  );
}

// The page's shared changes; a reader rendered without the provider (a
// component spec) fetches its own, by the same rule.
export function useSharedPhaseChanges(snapshot: CrSnapshot): PhaseChangesState {
  const shared = useContext(PhaseChangesContext);
  const own = usePhaseChanges(snapshot, shared === null);
  return shared ?? own;
}

// One phase's changes — the implementation cards' view of the same cache
// rule. `null` until fetched.
export function useChanges(snapshot: CrSnapshot, phaseId: string | null): PhaseChangesWire | null {
  const all = useSharedPhaseChanges(snapshot);
  return phaseId === null ? null : (all.byPhase.get(phaseId) ?? null);
}
