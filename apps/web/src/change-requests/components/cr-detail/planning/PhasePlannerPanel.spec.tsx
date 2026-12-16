// @vitest-environment jsdom
// `phase_planner` — its contract is a document. The verdict line names the
// phase, "Open the plan" shows the whole thing, and the document itself
// renders as one row per `##` section — the "order of work" row open by
// default as a numbered list, a backticked `###` sub-heading as a real file
// button.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CrProvider } from '@/change-requests/components/CrContext';

import { PhasePlannerPanel } from './PhasePlannerPanel';

// `PhasePlannerPanel` reads `crId`/`apiUrl`/`accessToken` via `useCr()` for
// its lazy document fetch — every render needs the provider, same as the
// real tree (`CrLiveView`).
function withCr(children: ReactElement) {
  return (
    <CrProvider crId="cr-1" apiUrl="http://api.test" accessToken="t">
      {children}
    </CrProvider>
  );
}

const DOC_CONTENT = [
  '# Phase 1 Plan',
  '',
  '## Order of work',
  '',
  '1. Edit README.md as described',
  '2. Read the file back and verify',
  '',
  '## Changes',
  '',
  '### `README.md`',
  '',
  'Appends a Status section.',
  '',
  '## Tests',
  '',
  'None needed for a docs-only change.',
].join('\n');

afterEach(cleanup);

function panel(over: Partial<Parameters<typeof PhasePlannerPanel>[0]> = {}) {
  return withCr(
    <PhasePlannerPanel
      phaseNumber={1}
      total={1}
      title="Append Status section to README.md"
      delivers={['Adds a Status section stating when the repo was last verified.']}
      doc={{ path: 'phase-plan.md', content: DOC_CONTENT }}
      documentPath={null}
      {...over}
    />,
  );
}

describe('PhasePlannerPanel', () => {
  it('names the phase in the verdict line', () => {
    render(panel());
    expect(screen.getByTestId('verdict').textContent).toBe(
      'Phase 1 of 1: Append Status section to README.md',
    );
  });

  it('opens the full plan document on click', () => {
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Open the plan' }));
    expect(screen.getByText('phase-plan.md')).toBeTruthy();
    expect(screen.getByText('Appends a Status section.')).toBeTruthy();
  });

  it('splits the document into one row per section, "order of work" open by default', () => {
    render(panel());
    expect(screen.getByText('Order of work')).toBeTruthy();
    expect(screen.getByText('Edit README.md as described')).toBeTruthy();
    // "Changes" and "Tests" are closed by default — their content is not on
    // screen until opened (a native `<details>` still keeps it in the DOM,
    // so this checks the OPEN attribute rather than text absence).
    const changesRow = screen.getByText('Changes').closest('details');
    expect(changesRow?.open).toBe(false);
  });

  it('renders a backticked sub-heading as a real file button', () => {
    render(panel());
    const fileButton = screen.getByRole('button', { name: /README\.md/ });
    fireEvent.click(fileButton);
    expect(screen.getByText('No changes captured for this file.')).toBeTruthy();
  });

  it('shows the release plan’s delivers bullets, labeled', () => {
    render(panel());
    expect(screen.getByText('Delivers')).toBeTruthy();
    expect(
      screen.getByText('Adds a Status section stating when the repo was last verified.'),
    ).toBeTruthy();
  });

  it('shows no "Open the plan" button and no sections without a document', () => {
    render(panel({ doc: null }));
    expect(screen.queryByRole('button', { name: 'Open the plan' })).toBeNull();
    expect(screen.queryByText('Order of work')).toBeNull();
  });

  it('fetches the document by path when deliverablePreview did not carry it', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ data: { content: DOC_CONTENT } }),
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(panel({ doc: null, documentPath: 'phase-plan.md' }));
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Open the plan' })).toBeTruthy();
      });
      expect(screen.getByText('Order of work')).toBeTruthy();
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/change-requests/cr-1/file?path=phase-plan.md'),
        expect.any(Object),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not fetch when a document is already in hand', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(panel({ documentPath: 'phase-plan.md' }));
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
