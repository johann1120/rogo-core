// @vitest-environment jsdom
// The image history (_plans/deploy-instances.md, 4.2): newest first with descriptions before
// SHAs — the admin's summary first, the full subject beneath when it says more
// (_plans/central-admin/second-prod-instance-and-demo-repo.md, 4.2); the running row says
// **Running here** in words; the latest eligible build and the other
// instances are named; the running row stays visible off the page; a mixed pair highlights no
// row; no snapshot says **Update status unavailable** and retries; a local stack says
// **Working tree**; paging and the tracks toggle ask for what they say.

import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  deploymentInfo,
  noSnapshot,
  row,
  SHA_MID,
  SHA_NEW,
  SHA_OLD,
} from './__fixtures__/deploymentInfo';
import { type HistoryLoad, ImageHistoryView } from './ImageHistoryView';

afterEach(cleanup);

function view(load: HistoryLoad, tracks: 'own' | 'all' = 'own') {
  const handlers = { onTracks: vi.fn(), onPage: vi.fn(), onRetry: vi.fn() };
  render(<ImageHistoryView load={load} tracks={tracks} {...handlers} />);
  return handlers;
}

function rows(): HTMLElement[] {
  return screen.getAllByTestId('image-row');
}

// The summary's "Runs" value.
function runs(): string | null | undefined {
  return screen.getByText('Runs').closest('[data-slot="property-row"]')?.querySelector('dd')
    ?.textContent;
}

describe('ImageHistoryView', () => {
  it('lists the builds newest first, each description before its short SHA', () => {
    view({ kind: 'ready', info: deploymentInfo() });
    const listed = rows();
    expect(listed.map((li) => li.querySelector('p')?.textContent)).toEqual([
      'Newest change',
      'Middle change',
      'Oldest change',
    ]);
    const first = listed[0];
    if (first === undefined) throw new Error('no row');
    const text = first.textContent;
    expect(text.indexOf('Newest change')).toBeLessThan(text.indexOf(SHA_NEW.slice(0, 7)));
  });

  it('heads a row with its summary, the full subject beneath only when it differs', () => {
    view({ kind: 'ready', info: deploymentInfo() });
    const [newest, middle, oldest] = rows();
    if (newest === undefined || middle === undefined || oldest === undefined) {
      throw new Error('rows missing');
    }
    expect(within(newest).getByTestId('image-subject').textContent).toBe(
      'feat: newest change — the detail its subject goes on with',
    );
    const text = newest.textContent;
    expect(text.indexOf('feat: newest change')).toBeLessThan(text.indexOf(SHA_NEW.slice(0, 7)));
    // The summary is the subject: said once.
    expect(within(middle).queryByTestId('image-subject')).toBeNull();
    // No summary (an older snapshot): the subject heads it, nothing beneath.
    expect(oldest.querySelector('p')?.textContent).toBe('Oldest change');
    expect(within(oldest).queryByTestId('image-subject')).toBeNull();
  });

  it('heads a build with no description by its short SHA', () => {
    view({
      kind: 'ready',
      info: deploymentInfo({ images: [row(SHA_NEW, { subject: null, summary: null })] }),
    });
    expect(rows()[0]?.querySelector('p')?.textContent).toBe(`Build ${SHA_NEW.slice(0, 7)}`);
  });

  it('labels what runs by its summary, and the update target too', () => {
    const info = deploymentInfo({
      running: { apiSha: SHA_MID, webSha: SHA_MID, webReported: true, mixed: false, known: true },
    });
    view({ kind: 'ready', info });
    expect(runs()).toBe(`${SHA_MID.slice(0, 7)} · Middle change`);
    // The target is named by its summary, not its full subject.
    expect(screen.getByText('“Newest change” is the newest build on main.')).toBeTruthy();
    cleanup();
    // A running build without a summary: its short SHA, as before.
    view({ kind: 'ready', info: deploymentInfo() });
    expect(runs()).toBe(SHA_OLD.slice(0, 7));
    cleanup();
    // A mixed pair: each side by its label.
    view({
      kind: 'ready',
      info: deploymentInfo({
        status: 'unknown',
        running: { apiSha: SHA_OLD, webSha: SHA_NEW, webReported: true, mixed: true, known: true },
      }),
    });
    expect(runs()).toBe(
      `API ${SHA_OLD.slice(0, 7)}, web ${SHA_NEW.slice(0, 7)} · Newest change (different builds)`,
    );
  });

  it('highlights the running row with words, and marks the latest build and other instances', () => {
    view({ kind: 'ready', info: deploymentInfo() });
    const [newest, middle, oldest] = rows();
    if (newest === undefined || middle === undefined || oldest === undefined) {
      throw new Error('rows missing');
    }
    expect(oldest.getAttribute('aria-current')).toBe('true');
    expect(within(oldest).getByText('Running here')).toBeTruthy();
    expect(newest.getAttribute('aria-current')).toBeNull();
    expect(within(newest).getByText('Latest on main')).toBeTruthy();
    expect(within(middle).getByText('Also running on prod-2')).toBeTruthy();
    // This instance is "Running here", not named among the others.
    expect(within(oldest).queryByText(/Also running on/)).toBeNull();
    expect(screen.getByText('Update available')).toBeTruthy();
    expect(screen.getByText('“Newest change” is the newest build on main.')).toBeTruthy();
  });

  it('keeps the running row visible when it is not on the page', () => {
    const info = deploymentInfo({
      images: [row(SHA_NEW, { subject: 'Newest change', latestEligible: true })],
      runningOffPage: [
        row(SHA_OLD, { subject: 'Oldest change', runningHere: true, runningAs: ['api', 'web'] }),
      ],
      page: { number: 1, size: 1, total: 3, hasMore: true },
    });
    view({ kind: 'ready', info });
    const offPage = screen.getByRole('region', { name: 'Running here, not on this page' });
    expect(within(offPage).getByText('Oldest change')).toBeTruthy();
    expect(within(offPage).getByText('Running here')).toBeTruthy();
  });

  it('shows a mixed api and web pair as two builds, highlighting neither', () => {
    const info = deploymentInfo({
      status: 'unknown',
      running: { apiSha: SHA_OLD, webSha: SHA_MID, webReported: true, mixed: true, known: true },
      images: [
        row(SHA_NEW, { subject: 'Newest change', latestEligible: true }),
        row(SHA_MID, { subject: 'Middle change', runningAs: ['web'] }),
        row(SHA_OLD, { subject: 'Oldest change', runningAs: ['api'] }),
      ],
    });
    view({ kind: 'ready', info });
    expect(screen.queryByText('Running here')).toBeNull();
    expect(rows().filter((li) => li.getAttribute('aria-current') === 'true')).toHaveLength(0);
    expect(screen.getByText('Web runs this')).toBeTruthy();
    expect(screen.getByText('API runs this')).toBeTruthy();
    expect(screen.getAllByText('API and web run different builds').length).toBeGreaterThan(0);
  });

  it('says update status unavailable without a snapshot, keeps the running build, and retries', async () => {
    const { onRetry } = view({ kind: 'ready', info: noSnapshot() });
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText('Update status unavailable')).toBeTruthy();
    expect(
      within(alert).getByText(
        'Rogo-admin has not written a deployment snapshot for this instance.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Unknown image')).toBeTruthy();
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('says a stale snapshot is out of date, and lists its rows without a comparison', () => {
    view({
      kind: 'ready',
      info: deploymentInfo({
        status: 'unavailable',
        unavailableReason: 'stale_snapshot',
        stale: true,
        target: null,
      }),
    });
    expect(within(screen.getByRole('alert')).getByText('Update status unavailable')).toBeTruthy();
    expect(screen.getByText('· out of date', { exact: false })).toBeTruthy();
    expect(rows()).toHaveLength(3);
  });

  it('says working tree for a local stack and claims no image', () => {
    view({
      kind: 'ready',
      info: noSnapshot({
        workingTree: true,
        unavailableReason: 'working_tree',
        running: { apiSha: null, webSha: null, webReported: true, mixed: false, known: false },
        runningOffPage: [],
      }),
    });
    expect(screen.getAllByText('Working tree').length).toBeGreaterThan(0);
    expect(screen.queryByText('Running here')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('No images listed')).toBeTruthy();
  });

  it('shows loading, and a failed read with a retry', async () => {
    view({ kind: 'loading' });
    expect(screen.getByRole('status').textContent).toBe('Loading image history…');
    cleanup();
    const { onRetry } = view({ kind: 'failed', error: new Error('Request failed (502)') });
    expect(screen.getByRole('alert').textContent).toContain(
      'The deployment information could not be read: Request failed (502)',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('pages older and newer, and switches to all tracks', async () => {
    const { onPage, onTracks } = view({
      kind: 'ready',
      info: deploymentInfo({ page: { number: 2, size: 1, total: 3, hasMore: true } }),
    });
    expect(screen.getByText('Page 2 of 3')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Older' }));
    expect(onPage).toHaveBeenLastCalledWith(3);
    await userEvent.click(screen.getByRole('button', { name: 'Newer' }));
    expect(onPage).toHaveBeenLastCalledWith(1);
    await userEvent.click(screen.getByRole('radio', { name: 'All tracks' }));
    expect(onTracks).toHaveBeenCalledWith('all');
  });

  it('marks a build off the release track in the all-tracks view', () => {
    view(
      {
        kind: 'ready',
        info: deploymentInfo({
          tracks: 'all',
          images: [row(SHA_NEW, { subject: 'Develop only', eligible: false })],
        }),
      },
      'all',
    );
    expect(screen.getByText('Not on main')).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'All tracks' }).getAttribute('aria-checked')).toBe(
      'true',
    );
  });
});
