// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CrProvider } from '@/change-requests/components/CrContext';
import type { ActivityRecordRow, CrSnapshot, PhaseRow } from '@/change-requests/lib/snapshotTypes';

import { phase, record, snapshot } from '../../../shared/lib/__fixtures__/snapshot';

import {
  fetchChanges,
  fetchFileDiff,
  PhaseChangesProvider,
  type PhaseChangesState,
  type PhaseChangesWire,
  phaseFingerprint,
  useFixChanges,
  usePhaseChanges,
  useSharedPhaseChanges,
} from './api';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('phaseFingerprint', () => {
  it('moves when a record of that phase changes status or completes', () => {
    const before = snapshot({
      phases: [
        {
          phase: phase({ id: 'phase-1', status: 'in_progress' }),
          activityRecords: [record({ id: 'r1', status: 'in_progress', completedAt: null })],
        },
      ],
    });
    const after = snapshot({
      phases: [
        {
          phase: phase({ id: 'phase-1', status: 'in_progress' }),
          activityRecords: [
            record({ id: 'r1', status: 'success', completedAt: '2026-09-07T00:00:00Z' }),
          ],
        },
      ],
    });
    expect(phaseFingerprint(before, 'phase-1')).not.toBe(phaseFingerprint(after, 'phase-1'));
    expect(phaseFingerprint(before, 'phase-1')).toBe(phaseFingerprint(before, 'phase-1'));
    expect(phaseFingerprint(before, 'nope')).toBe('');
  });
});

describe('fetchChanges / fetchFileDiff', () => {
  it('asks for one phase and parses the envelope', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          data: {
            from: 'p',
            to: 's',
            files: [{ path: 'a.ts', op: 'M', additions: 1, deletions: 2, pipeline: false }],
          },
        }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchChanges('https://api.test', 'tok', 'cr-1', 'phase-1');
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://api.test/api/change-requests/cr-1/changes?phaseId=phase-1',
    );
    expect(result.files[0]?.path).toBe('a.ts');
  });

  it('surfaces a failed read as an error, never an empty list', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 500, text: () => Promise.resolve('boom') }),
    );
    await expect(fetchChanges('https://api.test', 'tok', 'cr-1', null)).rejects.toThrow(
      /changes failed/,
    );
  });

  it('reads one file’s diff', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ data: { diff: '+x', truncated: true } }),
      }),
    );
    expect(await fetchFileDiff('https://api.test', 'tok', 'cr-1', 'phase-1', 'a.ts')).toEqual({
      diff: '+x',
      truncated: true,
    });
  });

  it('asks for what one review changed, its files and one file’s diff', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ data: { from: 'a', to: 'b', files: [] } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ data: { diff: '+x', truncated: false } }),
      });
    vi.stubGlobal('fetch', fetchMock);
    await fetchChanges('https://api.test', 'tok', 'cr-1', 'phase-1', undefined, 'review-1');
    await fetchFileDiff('https://api.test', 'tok', 'cr-1', 'phase-1', 'a.ts', 'review-1');
    expect(fetchMock.mock.calls.map((call) => call[0] as string)).toEqual([
      'https://api.test/api/change-requests/cr-1/changes?phaseId=phase-1&reviewRecordId=review-1',
      'https://api.test/api/change-requests/cr-1/changes/file?phaseId=phase-1&path=a.ts&reviewRecordId=review-1',
    ]);
  });
});

// ── The cache: `usePhaseChanges` and its provider ──────────────────────────
//
// `fetch` answers each phase's `/changes` from a table the case can change
// between renders, and counts the reads per phase.

interface Served {
  readonly calls: Map<string, number>;
  readonly rows: Map<string, PhaseChangesWire>;
}

function serve(rows: Record<string, PhaseChangesWire>): Served {
  const served: Served = { calls: new Map(), rows: new Map(Object.entries(rows)) };
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      const phaseId = new URL(url).searchParams.get('phaseId') ?? '';
      served.calls.set(phaseId, (served.calls.get(phaseId) ?? 0) + 1);
      const data = served.rows.get(phaseId) ?? { from: null, to: null, files: [] };
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ data }) });
    }),
  );
  return served;
}

function callsOf(served: Served, phaseId: string): number {
  return served.calls.get(phaseId) ?? 0;
}

function rows(to: string | null, ...paths: string[]): PhaseChangesWire {
  return {
    from: 'base',
    to,
    files: paths.map((path) => ({ path, op: 'M', additions: 1, deletions: 0, pipeline: false })),
  };
}

const NOT_STARTED: PhaseChangesWire = { from: null, to: null, files: [] };

interface PhaseSpec {
  readonly id: string;
  readonly n: number;
  readonly commitSha?: string | null;
  readonly status?: PhaseRow['status'];
  readonly records?: ActivityRecordRow[];
}

function crWith(...specs: PhaseSpec[]): CrSnapshot {
  return snapshot({
    phases: specs.map((s) => ({
      phase: phase({
        id: s.id,
        phaseNumber: s.n,
        commitSha: s.commitSha ?? null,
        status: s.status ?? 'completed',
      }),
      activityRecords: s.records ?? [],
    })),
  });
}

function developer(phaseId: string, over?: Partial<ActivityRecordRow>): ActivityRecordRow {
  return record({ id: `dev-${phaseId}`, activityType: 'developer', phaseId, ...over });
}

function Cr({ children }: { readonly children: ReactNode }) {
  return (
    <CrProvider crId="cr-1" apiUrl="https://api.test" accessToken="tok">
      {children}
    </CrProvider>
  );
}

function renderChanges(initial: CrSnapshot) {
  return renderHook(({ snap }: { snap: CrSnapshot }) => usePhaseChanges(snap), {
    initialProps: { snap: initial },
    wrapper: Cr,
  });
}

function pathsOf(state: PhaseChangesState, phaseId: string): string[] | undefined {
  return state.byPhase.get(phaseId)?.files.map((f) => f.path);
}

// Lets any fetch a render started resolve, so "no extra read" is a real claim.
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('usePhaseChanges — the cache rule', () => {
  afterEach(() => {
    cleanup();
  });

  it('the gap between phases: a committed phase is read once, not again when the next one moves', async () => {
    const served = serve({ p1: rows('c1', 'src/a.ts'), p2: NOT_STARTED });
    const committed: PhaseSpec = {
      id: 'p1',
      n: 1,
      commitSha: 'c1',
      records: [developer('p1', { status: 'success' })],
    };
    const { result, rerender } = renderChanges(
      crWith(committed, { id: 'p2', n: 2, status: 'pending' }),
    );
    await waitFor(() => {
      expect(pathsOf(result.current, 'p1')).toEqual(['src/a.ts']);
      expect(result.current.byPhase.get('p2')).toEqual(NOT_STARTED);
    });
    expect(callsOf(served, 'p1')).toBe(1);
    expect(callsOf(served, 'p2')).toBe(1);

    rerender({ snap: crWith(committed, { id: 'p2', n: 2, status: 'in_progress' }) });
    await waitFor(() => {
      expect(callsOf(served, 'p2')).toBe(2);
    });
    await settle();
    expect(callsOf(served, 'p1')).toBe(1);
    expect(pathsOf(result.current, 'p1')).toEqual(['src/a.ts']);
  });

  it('a committed phase whose status or records move without a new commit is not read again', async () => {
    const served = serve({ p1: rows('c1', 'src/a.ts') });
    const { result, rerender } = renderChanges(
      crWith({ id: 'p1', n: 1, commitSha: 'c1', status: 'in_progress' }),
    );
    await waitFor(() => {
      expect(pathsOf(result.current, 'p1')).toEqual(['src/a.ts']);
    });
    rerender({
      snap: crWith({
        id: 'p1',
        n: 1,
        commitSha: 'c1',
        status: 'completed',
        records: [record({ id: 'closer', activityType: 'phase_closer', phaseId: 'p1' })],
      }),
    });
    await settle();
    expect(callsOf(served, 'p1')).toBe(1);
  });

  it('a later phase starting: only that phase is read again, and its new rows show', async () => {
    const served = serve({ p1: rows('c1', 'src/a.ts'), p2: NOT_STARTED });
    const p1: PhaseSpec = { id: 'p1', n: 1, commitSha: 'c1' };
    const { result, rerender } = renderChanges(crWith(p1, { id: 'p2', n: 2, status: 'pending' }));
    await waitFor(() => {
      expect(result.current.byPhase.size).toBe(2);
    });

    served.rows.set('p2', rows(null, 'src/b.ts'));
    rerender({
      snap: crWith(p1, {
        id: 'p2',
        n: 2,
        status: 'in_progress',
        records: [developer('p2', { status: 'in_progress', completedAt: null })],
      }),
    });
    await waitFor(() => {
      expect(pathsOf(result.current, 'p2')).toEqual(['src/b.ts']);
    });
    expect(callsOf(served, 'p2')).toBe(2);

    // Still running (`to: null`): a record completing moves its numbers again.
    served.rows.set('p2', rows(null, 'src/b.ts', 'src/c.ts'));
    rerender({
      snap: crWith(p1, {
        id: 'p2',
        n: 2,
        status: 'in_progress',
        records: [developer('p2', { status: 'success', completedAt: '2026-10-14T10:00:00Z' })],
      }),
    });
    await waitFor(() => {
      expect(pathsOf(result.current, 'p2')).toEqual(['src/b.ts', 'src/c.ts']);
    });
    await settle();
    expect(callsOf(served, 'p2')).toBe(3);
    expect(callsOf(served, 'p1')).toBe(1);
  });

  it('a redo on the same phase id: its new commit reads the phase again, and the new rows show', async () => {
    const served = serve({ p1: rows('c1', 'src/old.ts') });
    const { result, rerender } = renderChanges(crWith({ id: 'p1', n: 1, commitSha: 'c1' }));
    await waitFor(() => {
      expect(pathsOf(result.current, 'p1')).toEqual(['src/old.ts']);
    });

    // The redo is running; the phase still names the old commit — kept.
    rerender({
      snap: crWith({
        id: 'p1',
        n: 1,
        commitSha: 'c1',
        status: 'in_progress',
        records: [developer('p1', { id: 'dev-redo', status: 'in_progress', completedAt: null })],
      }),
    });
    await settle();
    expect(callsOf(served, 'p1')).toBe(1);

    served.rows.set('p1', rows('c2', 'src/new.ts'));
    rerender({
      snap: crWith({
        id: 'p1',
        n: 1,
        commitSha: 'c2',
        records: [developer('p1', { id: 'dev-redo', status: 'success' })],
      }),
    });
    await waitFor(() => {
      expect(pathsOf(result.current, 'p1')).toEqual(['src/new.ts']);
    });
    expect(callsOf(served, 'p1')).toBe(2);
  });

  it('phase supersession: the replacing phase id is read and served', async () => {
    const served = serve({ p1: rows('c1', 'src/a.ts'), p1b: rows('c1b', 'src/a2.ts') });
    const { result, rerender } = renderChanges(crWith({ id: 'p1', n: 1, commitSha: 'c1' }));
    await waitFor(() => {
      expect(pathsOf(result.current, 'p1')).toEqual(['src/a.ts']);
    });

    rerender({ snap: crWith({ id: 'p1b', n: 1, commitSha: 'c1b' }) });
    await waitFor(() => {
      expect(pathsOf(result.current, 'p1b')).toEqual(['src/a2.ts']);
    });
    await settle();
    expect(callsOf(served, 'p1b')).toBe(1);
    expect(callsOf(served, 'p1')).toBe(1);
  });
});

// A reader as the page has them: the step card and the Files changed tab.
function Reader({ name, snap }: { readonly name: string; readonly snap: CrSnapshot }) {
  const state = useSharedPhaseChanges(snap);
  const text = [...state.byPhase.entries()]
    .map(([id, w]) => `${id}:${w.files.map((f) => f.path).join(',')}`)
    .join(';');
  return <output data-testid={name}>{text}</output>;
}

function Page({ snap, tab }: { readonly snap: CrSnapshot; readonly tab: 'files' | 'design' }) {
  return (
    <Cr>
      <PhaseChangesProvider snapshot={snap}>
        <Reader name="card" snap={snap} />
        {tab === 'files' ? <Reader name="files" snap={snap} /> : null}
      </PhaseChangesProvider>
    </Cr>
  );
}

describe('PhaseChangesProvider / useSharedPhaseChanges', () => {
  afterEach(() => {
    cleanup();
  });

  it('one fetch per phase across tab switches: every reader shares the provider’s cache', async () => {
    const served = serve({ p1: rows('c1', 'src/a.ts'), p2: rows(null, 'src/b.ts') });
    const snap = crWith(
      { id: 'p1', n: 1, commitSha: 'c1' },
      { id: 'p2', n: 2, status: 'in_progress' },
    );
    const view = render(<Page snap={snap} tab="files" />);
    const both = 'p1:src/a.ts;p2:src/b.ts';
    await waitFor(() => {
      expect(screen.getByTestId('files').textContent).toBe(both);
    });
    expect(screen.getByTestId('card').textContent).toBe(both);

    view.rerender(<Page snap={snap} tab="design" />);
    expect(screen.queryByTestId('files')).toBeNull();
    view.rerender(<Page snap={snap} tab="files" />);
    expect(screen.getByTestId('files').textContent).toBe(both);
    await settle();
    expect(callsOf(served, 'p1')).toBe(1);
    expect(callsOf(served, 'p2')).toBe(1);
  });

  it('without a provider, the reader fetches its own by the same rule', async () => {
    const served = serve({ p1: rows('c1', 'src/a.ts') });
    const { result } = renderHook(
      () => useSharedPhaseChanges(crWith({ id: 'p1', n: 1, commitSha: 'c1' })),
      { wrapper: Cr },
    );
    await waitFor(() => {
      expect(pathsOf(result.current, 'p1')).toEqual(['src/a.ts']);
    });
    await settle();
    expect(callsOf(served, 'p1')).toBe(1);
  });
});

function serveFix(ok = true) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      const { pathname, searchParams } = new URL(url);
      const review = searchParams.get('reviewRecordId');
      if (review === null) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ data: NOT_STARTED }) });
      }
      const isFile = pathname.endsWith('/file');
      calls.push(isFile ? `${review}:${searchParams.get('path') ?? ''}` : review);
      if (!ok) {
        return Promise.resolve({ ok: false, status: 404, text: () => Promise.resolve('') });
      }
      const data = isFile ? { diff: '+x', truncated: false } : rows('tree-2', `src/${review}.ts`);
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ data }) });
    }),
  );
  return calls;
}

describe('useFixChanges — one read per fix and per file', () => {
  const FIX = { phaseId: 'p1', reviewRecordId: 'review-1' };

  function Shared({ children }: { readonly children: ReactNode }) {
    return (
      <Cr>
        <PhaseChangesProvider snapshot={crWith({ id: 'p1', n: 1 })}>
          {children}
        </PhaseChangesProvider>
      </Cr>
    );
  }

  it('two readers and a remount share one read of a fix; another fix is its own', async () => {
    const calls = serveFix();
    const { result, rerender } = renderHook(
      ({ review }: { review: string }) => [
        useFixChanges({ ...FIX, reviewRecordId: review }),
        useFixChanges(FIX),
      ],
      { initialProps: { review: 'review-1' }, wrapper: Shared },
    );
    await waitFor(() => {
      expect(result.current.map((r) => r.state.kind)).toEqual(['ready', 'ready']);
    });
    expect(calls).toEqual(['review-1']);
    rerender({ review: 'review-2' });
    await waitFor(() => {
      expect(result.current[0]?.state).toMatchObject({
        kind: 'ready',
        files: [{ path: 'src/review-2.ts' }],
      });
    });
    rerender({ review: 'review-1' });
    await settle();
    expect(result.current[0]?.state).toMatchObject({ files: [{ path: 'src/review-1.ts' }] });
    expect(calls).toEqual(['review-1', 'review-2']);
  });

  it('reads one file’s diff once', async () => {
    const calls = serveFix();
    const { result } = renderHook(() => useFixChanges(FIX), { wrapper: Shared });
    await act(async () => {
      await result.current.loadDiff('a.ts');
      await result.current.loadDiff('a.ts');
      await result.current.loadDiff('b.ts');
    });
    expect(calls.filter((c) => c.includes(':'))).toEqual(['review-1:a.ts', 'review-1:b.ts']);
  });

  it('says a fix with nothing stored apart from a read that failed', async () => {
    serveFix(false);
    const { result } = renderHook(() => useFixChanges(FIX), { wrapper: Shared });
    await waitFor(() => {
      expect(result.current.state.kind).toBe('not_stored');
    });
  });
});
