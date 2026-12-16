// Isolation is a browser property: these cases execute the mockup's scripts on its opaque
// origin and observe the only boundary it may cross, postMessage.

import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { MockupFrame } from './MockupFrame';
import { MOCKUP_HEIGHT_MESSAGE, MOCKUP_MAX_HEIGHT } from './mockupDocument';

function frame(): HTMLIFrameElement {
  return screen.getByTitle('Screen');
}

afterEach(() => {
  document.documentElement.classList.remove('dark');
});

describe('mockup sandbox in Chromium', () => {
  it('resizes with content inside its own column without overflowing the page', async () => {
    await page.viewport(1280, 720);
    const html = `<!doctype html><html><body><div id="content" style="height:180px">Before and after</div>
      <script>setTimeout(() => {document.getElementById('content').style.height = '740px';}, 350);</script></body></html>`;
    render(
      <div data-testid="column" style={{ height: 300, overflow: 'auto', width: 700 }}>
        <MockupFrame html={html} title="Screen" />
      </div>,
    );
    await waitFor(() => {
      expect(Number.parseInt(frame().style.height, 10)).toBeGreaterThanOrEqual(740);
    });
    const column = screen.getByTestId('column');
    expect(column.scrollHeight).toBeGreaterThan(column.clientHeight);
    expect(document.documentElement.scrollHeight).toBe(document.documentElement.clientHeight);
    expect(frame().getBoundingClientRect().width).toBeLessThanOrEqual(column.clientWidth);
  });

  it('blocks external loads and parent access while allowing local interactive scripts', async () => {
    const proofs: string[] = [];
    const receive = (event: MessageEvent<unknown>): void => {
      const data = event.data as { proof?: unknown } | null;
      if (event.source === frame().contentWindow && typeof data?.proof === 'string')
        proofs.push(data.proof);
    };
    globalThis.addEventListener('message', receive);
    try {
      const html = `<!doctype html><html><body><script>
        document.addEventListener('securitypolicyviolation', event => parent.postMessage({proof:'csp:' + event.blockedURI}, '*'));
        try { parent.document.body.dataset.escaped = 'yes'; parent.postMessage({proof:'escaped'}, '*'); }
        catch { parent.postMessage({proof:'isolated'}, '*'); }
        document.addEventListener('DOMContentLoaded', () => {document.body.dataset.interactive='works'; parent.postMessage({proof:document.body.dataset.interactive}, '*');});
      </script><img src="https://mockup.invalid/blocked.png"></body></html>`;
      render(<MockupFrame html={html} title="Screen" />);
      await waitFor(() => {
        expect(proofs).toContain('isolated');
        expect(proofs).toContain('works');
        expect(proofs).toContain('csp:https://mockup.invalid/blocked.png');
      });
      expect(proofs).not.toContain('escaped');
      expect(document.body.dataset['escaped']).toBeUndefined();
      expect(frame().contentDocument).toBeNull();
    } finally {
      globalThis.removeEventListener('message', receive);
    }
  });

  it('ignores another frame and malformed messages, accepts and clamps its own height', async () => {
    render(<MockupFrame html="<!doctype html><p>Before and after</p>" title="Screen" />);
    await waitFor(() => {
      expect(frame().style.height).toBe('120px');
    });
    const sibling = document.createElement('iframe');
    sibling.srcdoc = `<script>parent.postMessage({type:'${MOCKUP_HEIGHT_MESSAGE}',height:900}, '*')</script>`;
    document.body.append(sibling);
    try {
      await new Promise<void>((resolve) => {
        sibling.addEventListener(
          'load',
          () => {
            resolve();
          },
          { once: true },
        );
      });
      expect(frame().style.height).toBe('120px');
      const post = (data: unknown): void => {
        globalThis.dispatchEvent(
          new MessageEvent('message', { source: frame().contentWindow, data }),
        );
      };
      post({ type: MOCKUP_HEIGHT_MESSAGE, height: '900' });
      post({ type: MOCKUP_HEIGHT_MESSAGE, height: Number.NaN });
      post({ type: MOCKUP_HEIGHT_MESSAGE, height: 900, extra: true });
      expect(frame().style.height).toBe('120px');
      post({ type: MOCKUP_HEIGHT_MESSAGE, height: 100_000 });
      await waitFor(() => {
        expect(frame().style.height).toBe(`${String(MOCKUP_MAX_HEIGHT)}px`);
      });
    } finally {
      sibling.remove();
    }
  });

  it('re-injects the app tokens after a theme change and opens full size within the viewport', async () => {
    await page.viewport(1280, 720);
    render(<MockupFrame html="<!doctype html><p>Before and after</p>" title="Screen" />);
    const before = frame().srcdoc;
    const light = getComputedStyle(document.documentElement)
      .getPropertyValue('--background')
      .trim();
    expect(before).toContain(`--background:${light};`);
    document.documentElement.classList.add('dark');
    const dark = getComputedStyle(document.documentElement).getPropertyValue('--background').trim();
    expect(dark).not.toBe(light);
    await waitFor(() => {
      expect(frame().srcdoc).toContain(`--background:${dark};`);
    });
    await userEvent.click(screen.getByRole('button', { name: 'Open full size' }));
    const dialog = screen.getByRole('dialog', { name: 'Screen' });
    const full = screen.getByTitle('Screen — full size');
    expect(full.getAttribute('sandbox')).toBe('allow-scripts');
    expect(full.getBoundingClientRect().height).toBeGreaterThan(500);
    expect(dialog.getBoundingClientRect().height).toBeLessThanOrEqual(globalThis.innerHeight);
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });
});
