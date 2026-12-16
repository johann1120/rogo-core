// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MockupFrame } from './MockupFrame';
import { MOCKUP_HEIGHT_MESSAGE, MOCKUP_MAX_HEIGHT, MOCKUP_MIN_HEIGHT } from './mockupDocument';

const HTML =
  '<!doctype html><html><head><title>screen</title></head><body><main>Before and after</main></body></html>';

afterEach(() => {
  cleanup();
  document.documentElement.className = '';
  document.documentElement.style.removeProperty('--accent');
});

function frame(): HTMLIFrameElement {
  return screen.getByTitle('Screen');
}

function heightMessage(
  data: unknown,
  source: MessageEventSource | null = frame().contentWindow,
): void {
  act(() => {
    globalThis.dispatchEvent(new MessageEvent('message', { data, source }));
  });
}

describe('MockupFrame', () => {
  it('keeps scripts on an opaque sandbox origin and puts the CSP and tokens first in the head', () => {
    document.documentElement.style.setProperty('--accent', 'orange');
    render(<MockupFrame html={HTML} title="Screen" />);
    expect(frame().getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame().getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(frame().srcdoc.startsWith('<!doctype html>')).toBe(true);
    const parsed = new DOMParser().parseFromString(frame().srcdoc, 'text/html');
    expect(parsed.head.children[0]?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
    expect(parsed.head.children[0]?.getAttribute('content')).toContain("default-src 'none'");
    expect(parsed.head.children[0]?.getAttribute('content')).toContain('img-src data:');
    expect(parsed.head.children[1]?.tagName).toBe('STYLE');
    expect(parsed.head.children[1]?.textContent).toContain('--accent:orange;');
    expect(parsed.body.textContent).toContain('Before and after');
    expect(frame().srcdoc.match(/<!doctype/gi)).toHaveLength(1);
  });

  it('preserves doctype examples inside the mockup scripts and comments', () => {
    const source =
      '<!doctype html><html><head><script>const example = "<!doctype html>";</script></head><body><!-- <!doctype html> --></body></html>';
    render(<MockupFrame html={source} title="Screen" />);
    expect(frame().srcdoc).toContain('<script>const example = "<!doctype html>";</script>');
    expect(frame().srcdoc).toContain('<!-- <!doctype html> -->');
  });

  it('creates a trusted head even when the uploaded HTML has none', () => {
    render(<MockupFrame html="<!doctype html><main>fragment</main>" title="Screen" />);
    const parsed = new DOMParser().parseFromString(frame().srcdoc, 'text/html');
    expect(parsed.head.firstElementChild?.tagName).toBe('META');
    expect(parsed.body.textContent).toContain('fragment');
  });

  it('accepts only its own finite, exact-shaped height message, clamps it, and cleans up', () => {
    const removed = vi.spyOn(globalThis, 'removeEventListener');
    const view = render(<MockupFrame html={HTML} title="Screen" />);
    const initial = frame().style.height;
    heightMessage({ type: MOCKUP_HEIGHT_MESSAGE, height: 800 }, null);
    heightMessage({ type: MOCKUP_HEIGHT_MESSAGE, height: Number.POSITIVE_INFINITY });
    heightMessage({ type: MOCKUP_HEIGHT_MESSAGE, height: '800' });
    heightMessage({ type: MOCKUP_HEIGHT_MESSAGE, height: 800, another: true });
    expect(frame().style.height).toBe(initial);
    heightMessage({ type: MOCKUP_HEIGHT_MESSAGE, height: 801.2 });
    expect(frame().style.height).toBe('802px');
    heightMessage({ type: MOCKUP_HEIGHT_MESSAGE, height: 100_000 });
    expect(frame().style.height).toBe(`${String(MOCKUP_MAX_HEIGHT)}px`);
    heightMessage({ type: MOCKUP_HEIGHT_MESSAGE, height: -1 });
    expect(frame().style.height).toBe(`${String(MOCKUP_MIN_HEIGHT)}px`);
    view.unmount();
    expect(removed.mock.calls.some(([type]) => type === 'message')).toBe(true);
    removed.mockRestore();
  });

  it('re-injects token values when the root theme changes', async () => {
    render(<MockupFrame html={HTML} title="Screen" />);
    document.documentElement.style.setProperty('--accent', 'rebeccapurple');
    document.documentElement.classList.add('dark');
    await waitFor(() => {
      expect(frame().srcdoc).toContain('--accent:rebeccapurple;');
    });
  });

  it('opens a full-size sandboxed frame in the shared dialog', async () => {
    render(<MockupFrame html={HTML} title="Screen" />);
    fireEvent.click(screen.getByRole('button', { name: 'Open full size' }));
    expect(screen.getByRole('dialog', { name: 'Screen' })).toBeTruthy();
    expect(screen.getByTitle('Screen — full size').getAttribute('sandbox')).toBe('allow-scripts');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });
});
