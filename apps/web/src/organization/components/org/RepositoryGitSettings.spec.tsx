// @vitest-environment jsdom

// A repository's git settings on the Organisation page: read when opened, saved with a PUT, a
// refused field named beside it.
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiProviders, refusal, stubApi } from '../../../../test/test-kit/stub-api';
import { RepositoryGitSettings } from './RepositoryGitSettings';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh }),
}));

const REPO = '11111111-1111-4111-8111-111111111111';
const ROUTE = `/api/repositories/:id/git`;
const DEFAULTS = {
  repositoryId: REPO,
  targetBranch: 'develop',
  authorName: null,
  authorEmail: null,
  crBranchPrefix: 'feature',
  allowDirectMerge: false,
};

function show() {
  render(
    <ApiProviders>
      <RepositoryGitSettings repositoryId={REPO} repositoryName="nexus" />
    </ApiProviders>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  refresh.mockClear();
});

describe('RepositoryGitSettings', () => {
  it('reads the settings when opened and saves what was typed', async () => {
    const api = stubApi()
      .on(`GET ${ROUTE}`, DEFAULTS)
      .on(`PUT ${ROUTE}`, (req) => ({ ...DEFAULTS, ...(req.body as object) }))
      .install();
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Git settings' }));
    const merge = await screen.findByLabelText('Merge into');
    await screen.findByDisplayValue('develop');
    await userEvent.clear(merge);
    await userEvent.type(merge, 'feature/lloyds-develop');
    const folder = screen.getByLabelText('CR branch folder');
    await userEvent.clear(folder);
    await userEvent.type(folder, 'johann');
    expect(
      screen.getByText('Change request branches are named johann/cr-<n>-<slug>.'),
    ).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Commit author name'), 'Johann');
    await userEvent.type(screen.getByLabelText('Commit author email'), 'johann@shyfox.ai');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await vi.waitFor(() => {
      expect(refresh).toHaveBeenCalled();
    });
    expect(api.last(`PUT ${ROUTE}`)?.body).toEqual({
      targetBranch: 'feature/lloyds-develop',
      authorName: 'Johann',
      authorEmail: 'johann@shyfox.ai',
      crBranchPrefix: 'johann',
      allowDirectMerge: false,
    });
  });

  it('turns on merging approved change requests', async () => {
    const api = stubApi()
      .on(`GET ${ROUTE}`, DEFAULTS)
      .on(`PUT ${ROUTE}`, (req) => ({ ...DEFAULTS, ...(req.body as object) }))
      .install();
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Git settings' }));
    await screen.findByDisplayValue('develop');
    const merge = screen.getByLabelText('Merge approved change requests');
    expect((merge as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText(/stops at its pushed branch/)).toBeTruthy();
    await userEvent.click(merge);
    expect(
      screen.getByText(
        'Once a person approves it, a change request lands as one commit on develop.',
      ),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => {
      expect(api.last(`PUT ${ROUTE}`)?.body).toMatchObject({ allowDirectMerge: true });
    });
  });

  it('blank name and email go as null: Rogo Bot', async () => {
    const api = stubApi()
      .on(`GET ${ROUTE}`, { ...DEFAULTS, authorName: 'Johann', authorEmail: 'johann@shyfox.ai' })
      .on(`PUT ${ROUTE}`, DEFAULTS)
      .install();
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Git settings' }));
    await screen.findByDisplayValue('Johann');
    await userEvent.clear(screen.getByLabelText('Commit author name'));
    await userEvent.clear(screen.getByLabelText('Commit author email'));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => {
      expect(api.last(`PUT ${ROUTE}`)?.body).toMatchObject({ authorName: null, authorEmail: null });
    });
  });

  it('names a refused field beside it and stays open', async () => {
    stubApi()
      .on(`GET ${ROUTE}`, DEFAULTS)
      .on(
        `PUT ${ROUTE}`,
        refusal(422, 'VALIDATION_FAILED', 'The git settings were refused.', {
          fields: { crBranchPrefix: 'Not a branch folder git accepts.' },
        }),
      )
      .install();
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Git settings' }));
    await screen.findByDisplayValue('feature');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Not a branch folder git accepts.')).toBeTruthy();
    expect(screen.getByText('The git settings were refused.')).toBeTruthy();
    expect(screen.getByLabelText('CR branch folder').getAttribute('aria-invalid')).toBe('true');
    expect(refresh).not.toHaveBeenCalled();
  });
});
