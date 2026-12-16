// @vitest-environment jsdom
// The `cr_closer` card. A merge conflict is a `failed` record with no
// output — covered by the generic step-failure notice elsewhere on the
// card — so these specs only exercise the success/completed shape.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { record } from '../../../../shared/lib/__fixtures__/snapshot';

import { CrClosePanel } from './CrClosePanel';

afterEach(cleanup);

describe('CrClosePanel', () => {
  it('says merged, with the short sha, and links the PR', () => {
    render(
      <CrClosePanel
        record={record({
          outputData: {
            shape: 'system_result',
            summary: 'merged (abc1234567890)',
            merged: true,
            prUrl: 'https://github.com/acme/repo/pull/9',
            mergeSha: 'abc1234567890',
          },
        })}
      />,
    );
    expect(screen.getByTestId('cr-close-merged').textContent).toContain('merged abc1234');
    expect(screen.getByTestId('cr-close-merged').textContent).not.toContain('abc1234567890');
    const link = screen.getByTestId('cr-close-pr-link');
    expect(link.getAttribute('href')).toBe('https://github.com/acme/repo/pull/9');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noreferrer');
  });

  it('says not merged, and renders no PR link when there is none', () => {
    render(
      <CrClosePanel
        record={record({
          outputData: {
            shape: 'system_result',
            summary: 'not merged',
            merged: false,
            prUrl: null,
            mergeSha: null,
          },
        })}
      />,
    );
    expect(screen.getByTestId('cr-close-merged').textContent).toContain('not merged');
    expect(screen.queryByTestId('cr-close-pr-link')).toBeNull();
  });

  it('appends the note to the summary when present', () => {
    render(
      <CrClosePanel
        record={record({
          outputData: {
            shape: 'system_result',
            summary: 'not merged',
            merged: false,
            prUrl: null,
            mergeSha: null,
            note: 'target branch has diverged',
          },
        })}
      />,
    );
    expect(screen.getByText(/not merged.*target branch has diverged/)).toBeTruthy();
  });

  // preview-deploy plan, Phase 3 — the decline path.
  it('says declined, distinct from a plain not-merged, and shows the reason', () => {
    render(
      <CrClosePanel
        record={record({
          outputData: {
            shape: 'system_result',
            summary: 'integration declined',
            merged: false,
            integrated: false,
            prUrl: null,
            mergeSha: null,
            note: 'the preview crashes on load',
          },
        })}
      />,
    );
    expect(screen.getByTestId('cr-close-merged').textContent).toBe('declined');
    expect(screen.queryByTestId('cr-close-pr-link')).toBeNull();
    expect(screen.getByText(/integration declined.*the preview crashes on load/)).toBeTruthy();
  });

  it('renders nothing for a record with no output', () => {
    const { container } = render(<CrClosePanel record={null} />);
    expect(container.textContent).toBe('');
  });

  it('renders nothing when the shape does not match', () => {
    const { container } = render(
      <CrClosePanel record={record({ outputData: { summary: 'merged' } })} />,
    );
    expect(container.textContent).toBe('');
  });
});
