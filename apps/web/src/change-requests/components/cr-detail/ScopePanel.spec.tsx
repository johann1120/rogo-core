// @vitest-environment jsdom
// The scope verdict on the commit card. It is evidence, not a finding — the
// verdict sentence never words an out-of-area file as a fault; the file
// itself is a real button, and it carries its area in warning tone.

import type { FunctionalArea, RepositoryFunctionalAreas } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearFunctionalAreasCache } from '@/governance/components/functional-areas/useFunctionalAreas';
import { fetchFunctionalAreas } from '@/work-tracking/lib/workItemsClient';

import { record, snapshot } from '../../../shared/lib/__fixtures__/snapshot';

import { ScopePanel } from './ScopePanel';

vi.mock('@/work-tracking/lib/workItemsClient', () => ({ fetchFunctionalAreas: vi.fn() }));
const fetchMock = vi.mocked(fetchFunctionalAreas);

function checked(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'checked',
    expectedAreas: ['request-intake'],
    inScope: 2,
    outOfScope: 1,
    unexpectedAreas: ['api-schemas'],
    files: [
      {
        path: 'apps/api/src/change-requests/core/intake/a.ts',
        status: 'in-scope',
        area: 'request-intake',
      },
      {
        path: 'apps/api/src/change-requests/core/intake/b.ts',
        status: 'in-scope',
        area: 'request-intake',
      },
      { path: 'packages/api-schemas/src/x.ts', status: 'out-of-scope', area: 'api-schemas' },
    ],
    ...over,
  };
}

afterEach(cleanup);
beforeEach(() => {
  clearFunctionalAreasCache();
  fetchMock.mockReset();
});

describe('ScopePanel', () => {
  // 15-functional-domain-gates (15.10): the commit's functional area check, phase and before-PR.
  it('shows the functional area findings, what failed the commit and what the completing submit refuses', () => {
    render(
      <ScopePanel
        record={record({
          outputData: {
            committed: true,
            scopeVerdict: checked(),
            functionalAreaCheck: {
              phase: [
                {
                  rule: 'planned_functional_area_missing',
                  message: 'rounding: not defined',
                  items: [],
                },
              ],
              beforePr: [
                { rule: 'functional_area_off_list', message: 'x.ts → api-schemas', items: [] },
              ],
              lintWarnings: [],
            },
          },
        })}
      />,
    );
    const findings = within(screen.getByTestId('functional-area-findings'));
    expect(findings.getByText('planned_functional_area_missing')).toBeTruthy();
    expect(findings.getByText('(failed the commit)')).toBeTruthy();
    expect(findings.getByText('(refused when the change is handed in complete)')).toBeTruthy();
  });

  it('shows no functional area section for a commit that recorded no check', () => {
    render(<ScopePanel record={record({ outputData: { scopeVerdict: checked() } })} />);
    expect(screen.queryByTestId('functional-area-findings')).toBeNull();
  });

  // Pins flipped by functional-area-hierarchy 4.5: "functional areas", never "areas" alone.
  it('names how many code files, and how many left the named functional areas', () => {
    render(<ScopePanel record={record({ outputData: { scopeVerdict: checked() } })} />);
    const verdict = screen.getByTestId('verdict');
    expect(verdict.textContent).toContain('Committed 3 code files');
    expect(verdict.textContent).toContain('1 outside the named functional areas');
  });

  it('says all in the named functional areas when nothing left them', () => {
    render(
      <ScopePanel
        record={record({
          outputData: {
            scopeVerdict: checked({
              outOfScope: 0,
              files: [{ path: 'a.ts', status: 'in-scope', area: 'request-intake' }],
            }),
          },
        })}
      />,
    );
    expect(screen.getByTestId('verdict').textContent).toContain(
      'all in the named functional areas',
    );
  });

  it('lists every code file as a real button, the out-of-area one carrying its area', () => {
    render(<ScopePanel record={record({ outputData: { scopeVerdict: checked() } })} />);
    const files = screen.getByTestId('scope-files');
    expect(screen.getByRole('button', { name: /packages\/api-schemas\/src\/x\.ts/ })).toBeTruthy();
    expect(files.textContent).toContain('api-schemas');
  });

  it('opens the file dialog on click', () => {
    render(<ScopePanel record={record({ outputData: { scopeVerdict: checked() } })} />);
    fireEvent.click(
      screen.getByRole('button', { name: /apps\/api\/src\/change-requests\/core\/intake\/a\.ts/ }),
    );
    expect(screen.getByText('No changes captured for this file.')).toBeTruthy();
  });

  it('says the check could not run, rather than implying it passed', () => {
    render(
      <ScopePanel
        record={record({
          outputData: {
            scopeVerdict: { kind: 'unclassified', reason: 'no assessment', changedFiles: 3 },
          },
        })}
      />,
    );
    expect(screen.getByTestId('scope-not-checked').textContent).toContain('No scope check');
    expect(screen.getByTestId('scope-not-checked').textContent).toContain(
      'no functional area classification',
    );
  });

  it('renders nothing for a verdict whose shape it does not recognise', () => {
    const { container } = render(
      <ScopePanel
        record={record({
          outputData: { scopeVerdict: { kind: 'checked', files: [{ path: 'a.ts' }] } },
        })}
      />,
    );
    expect(container.textContent).toBe('');
  });

  it('renders nothing at all when there is no verdict', () => {
    const { container } = render(<ScopePanel record={record({ outputData: {} })} />);
    expect(container.textContent).toBe('');
  });

  it('renders nothing for a record with no output', () => {
    const { container } = render(<ScopePanel record={null} />);
    expect(container.textContent).toBe('');
  });

  it('never words the out-of-area files as a fault', () => {
    const { container } = render(
      <ScopePanel record={record({ outputData: { scopeVerdict: checked() } })} />,
    );
    const text = container.textContent.toLowerCase();
    for (const word of ['violation', 'breach', 'illegal', 'forbidden', 'blocked']) {
      expect(text).not.toContain(word);
    }
  });

  it('shows the short sha and branch in mono under the verdict', () => {
    render(
      <ScopePanel
        record={record({
          outputData: {
            scopeVerdict: checked(),
            committed: true,
            sha: 'abc1234567890',
            branch: 'feature/cr-1',
          },
        })}
      />,
    );
    const text = screen.getByTestId('scope-panel').textContent;
    expect(text).toContain('abc1234');
    expect(text).not.toContain('abc1234567890');
    expect(text).toContain('feature/cr-1');
  });

  it('folds pipeline records as one count', () => {
    render(
      <ScopePanel
        record={record({
          outputData: {
            scopeVerdict: checked({
              files: [
                { path: 'README.md', status: 'in-scope', area: 'docs' },
                {
                  path: '_rogo/change-requests/CR-1/steps/s/output.md',
                  status: 'out-of-scope',
                  area: 'unclaimed',
                },
              ],
            }),
          },
        })}
      />,
    );
    expect(screen.getByText('1 pipeline records')).toBeTruthy();
    expect(screen.getByTestId('scope-files').textContent).not.toContain('output.md');
  });

  it('says the diff is not captured instead of a fabricated +0 −0', () => {
    render(<ScopePanel record={record({ outputData: { scopeVerdict: checked() } })} />);
    const text = screen.getByTestId('numbers').textContent;
    expect(text).toContain('not captured');
    expect(text).not.toContain('+0');
  });

  it('shows real +N −M once at least one code file has captured facts', () => {
    const changes = new Map([
      ['apps/api/src/change-requests/core/intake/a.ts', { additions: 4, deletions: 2 }],
    ]);
    render(
      <ScopePanel record={record({ outputData: { scopeVerdict: checked() } })} changes={changes} />,
    );
    const text = screen.getByTestId('numbers').textContent;
    expect(text).not.toContain('not captured');
    expect(text).toContain('+4');
    expect(text).toContain('−2');
  });

  it('warns on coherence breaches and lists their detail in a fold', () => {
    render(
      <ScopePanel
        record={record({
          outputData: {
            scopeVerdict: checked(),
            coherenceBreaches: [
              { code: 'planned_file_untouched', detail: 'src/plan/a.ts' },
              { code: 'plan_not_satisfied', detail: 'the diff drops the retry logic' },
            ],
          },
        })}
      />,
    );
    const fold = screen.getByTestId('scope-coherence-breaches');
    expect(fold.textContent).toContain('src/plan/a.ts');
    expect(fold.textContent).toContain('the diff drops the retry logic');
    expect(fold.textContent).toContain('Planned file never touched');
  });
});

// functional-area-hierarchy 4.5: a file outside the named functional areas carries every one it
// belongs to (a folder may carry several), each by name from the repository's code map with its
// path on hover; the ids while the map is not there; "no functional area" for an unclaimed one.
const REPO = 'repo-1';

function fa(id: string, name: string, parent: string | null, depth: number): FunctionalArea {
  return {
    id,
    name,
    purpose: '',
    features: [],
    dirs: [],
    parent,
    depth,
    crossCutting: false,
    formerly: [],
  };
}

const MAP: RepositoryFunctionalAreas = {
  repositoryId: REPO,
  repositoryName: 'rogo-mvp',
  hasCodeMap: true,
  areas: [
    fa('platform', 'Platform', null, 0),
    fa('contracts', 'Contracts', 'platform', 1),
    fa('schemas', 'Wire schemas', 'contracts', 2),
  ],
  warnings: [],
  refreshedAt: '2026-10-10T00:00:00.000Z',
};

// A verdict with one file inside and this one outside.
function outside(file: Record<string, unknown>): Record<string, unknown> {
  return checked({
    files: [
      {
        path: 'apps/api/src/change-requests/core/intake/a.ts',
        status: 'in-scope',
        area: 'request-intake',
      },
      { status: 'out-of-scope', ...file },
    ],
  });
}

function panel(verdict: Record<string, unknown>, withApi = true) {
  const cr = snapshot().changeRequest;
  render(
    <ScopePanel
      record={record({ outputData: { scopeVerdict: verdict } })}
      snapshot={snapshot({ changeRequest: { ...cr, repositoryId: REPO } })}
      {...(withApi && { apiUrl: 'http://api.test', accessToken: 't' })}
    />,
  );
}

function areasLine(): HTMLElement {
  const line = document.querySelector<HTMLElement>('[data-slot="scope-file-areas"]');
  if (line === null) throw new Error('no areas line');
  return line;
}

describe('ScopePanel — the functional areas of a file outside', () => {
  it('names every functional area of the file, its path on hover', async () => {
    fetchMock.mockResolvedValue({ repositories: [MAP], unknownRepositoryIds: [] });
    panel(outside({ path: 'packages/x.ts', area: 'schemas', areas: ['schemas', 'platform'] }));
    await waitFor(() => {
      expect(areasLine().textContent).toBe('Wire schemas, Platform');
    });
    expect(fetchMock).toHaveBeenCalledWith(
      { apiUrl: 'http://api.test', accessToken: 't' },
      [REPO],
      expect.any(AbortSignal),
    );
    expect(within(areasLine()).getByText('Wire schemas').title).toContain(
      'Platform › Contracts › Wire schemas',
    );
  });

  it('reads an older verdict’s one `area`, and shows the ids while the map is not there', () => {
    fetchMock.mockReturnValue(
      new Promise(() => {
        // Never answers: the code map is still being read.
      }),
    );
    panel(outside({ path: 'packages/x.ts', area: 'schemas' }));
    expect(areasLine().textContent).toBe('schemas');
  });

  it('says "no functional area" for a file nothing claims', () => {
    panel(outside({ path: 'scripts/x.sh', area: 'unclaimed', areas: [] }), false);
    expect(areasLine().textContent).toBe('no functional area');
    panel(outside({ path: 'scripts/y.sh', area: 'unclaimed' }), false);
    expect(document.querySelectorAll('[data-slot="scope-file-areas"]')[1]?.textContent).toBe(
      'no functional area',
    );
  });

  it('does not read the code map when every file is inside', () => {
    panel(checked({ files: [{ path: 'a.ts', status: 'in-scope', area: 'request-intake' }] }));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
