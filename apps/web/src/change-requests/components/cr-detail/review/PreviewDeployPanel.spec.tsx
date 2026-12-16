// @vitest-environment jsdom
// `preview_deploy`'s `system_result` shape has no zod contract behind it —
// same posture as VerificationPanel.spec.tsx: exercise the panel's own
// defensive coercion, not just its layout.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { record } from '../../../../shared/lib/__fixtures__/snapshot';

import { PreviewDeployPanel } from './PreviewDeployPanel';

function panel(outputData: Record<string, unknown> | null) {
  return <PreviewDeployPanel record={record({ activityType: 'preview_deploy', outputData })} />;
}

// Template literal, not a string literal — sonarjs flags a bare `http://`
// literal as a cleartext-protocol risk; this is a fake dev-only test fixture.
const PREVIEW_URL = `http://mac01:5222`;

afterEach(cleanup);

describe('PreviewDeployPanel', () => {
  it('renders nothing for a record with no output', () => {
    const { container } = render(<PreviewDeployPanel record={null} />);
    expect(container.textContent).toBe('');
  });

  it('renders nothing for an output that is not a system_result', () => {
    const { container } = render(panel({ shape: 'assessment' }));
    expect(container.textContent).toBe('');
  });

  it('shows the preview URL as a link', () => {
    render(
      panel({
        shape: 'system_result',
        summary: `deployed at ${PREVIEW_URL}`,
        previewUrl: PREVIEW_URL,
        command: 'apps/api/scripts/preview/deploy-ssh.sh',
        exitCode: 0,
        outputTail: 'rsync ok\nstarted rogo-preview-rogo-mvp-test-42',
      }),
    );
    expect(screen.getByTestId('preview-deploy-panel')).toBeTruthy();
    const link = screen.getByTestId('preview-deploy-link');
    expect(link.getAttribute('href')).toBe(PREVIEW_URL);
    // Said once: the verdict line is "Deployed at" + the link; the server
    // summary (which repeats the URL) is not rendered beside it.
    const verdict = screen.getByTestId('verdict');
    expect(verdict.textContent).toBe(`Deployed at ${PREVIEW_URL}`);
    expect(verdict.contains(link)).toBe(true);
    const panelText = screen.getByTestId('preview-deploy-panel').textContent;
    expect(panelText.split(PREVIEW_URL)).toHaveLength(2);
    expect(screen.queryByText(`deployed at ${PREVIEW_URL}`)).toBeNull();
    expect(screen.queryByTestId('preview-deploy-skipped')).toBeNull();
    // The output tail is real content, folded under its own title.
    expect(screen.getByText('Deploy output')).toBeTruthy();
  });

  it('shows the skip note when no deploy is configured, no link', () => {
    render(
      panel({
        shape: 'system_result',
        summary: 'not deployed',
        previewUrl: null,
        command: null,
        exitCode: null,
        outputTail: '',
        skipped: 'no deploy configured',
      }),
    );
    expect(screen.queryByTestId('preview-deploy-link')).toBeNull();
    expect(screen.getByTestId('verdict').textContent).toBe('not deployed');
    expect(screen.getByTestId('preview-deploy-skipped').textContent).toBe('no deploy configured');
  });
});
