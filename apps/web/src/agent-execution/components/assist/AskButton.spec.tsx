// @vitest-environment jsdom

// "Ask about this CR" — the Ask button with the `cr` start (_plans/intake-reruns-and-ask-about-
// intake.md 4.7; 11-rogo-toolsets A4; conversation-windows 4.4): the button opens the assistant's
// window straight from the click — the start's opener route, until a window says which
// conversation it holds on the start's channel, then that conversation's own window name, which
// focuses it. Only a blocked window opens the dialog, with a strip saying so; the dialog asks the
// server for the person's Ask (`POST /api/assist`) and shows its registered view in the `dialog`
// placement, and an open the api refuses says why, with Try again.

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { AskButton, AskPanel } from './AskButton';

// The `assist` purpose's registered view is `AskView.spec`'s; here it is named by its conversation.
vi.mock('./AskView', () => ({
  AskView: (props: { conversationId: string; placement: string }) => (
    <div data-testid="conversation-view" data-placement={props.placement}>
      {`assist:${props.conversationId}`}
    </div>
  ),
}));

const CR = '00000000-0000-4000-8000-0000000000c1';
const CONVERSATION = '00000000-0000-4000-8000-0000000000c9';

const VIEW = {
  id: CONVERSATION,
  purpose: 'assist',
  type: 'change_request',
  ref: { kind: 'cr', subjectId: CR, title: 'Ask about CR-7' },
  customerId: '00000000-0000-4000-8000-000000000002',
  openedBy: 'auth0|ada',
  state: 'open',
  sessionKey: `assist:${CONVERSATION}`,
  live: true,
};

function api(open: () => Response = () => Response.json({ data: VIEW }, { status: 201 })) {
  const fetch = vi.fn((url: string, _init?: RequestInit) => {
    if (url.endsWith('/api/assist')) return Promise.resolve(open());
    return Promise.resolve(Response.json({ data: {} }));
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function windowOpen(child: object | null) {
  const open = vi.fn(() => child);
  vi.stubGlobal('open', open);
  return open;
}

const aWindow = () => ({ focus: vi.fn(), addEventListener: vi.fn() });

function renderButton() {
  render(
    <AskButton
      kind="cr"
      subjectId={CR}
      label="Ask about this CR"
      title="Ask about CR-7"
      apiUrl="http://api.test"
      accessToken="t"
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AskButton (the intake and plain starts, 6.3)', () => {
  it('"Ask about this intake" opens the intake’s opener in its own window', async () => {
    const user = userEvent.setup();
    api();
    const open = windowOpen(aWindow());
    render(
      <AskButton
        kind="intake"
        subjectId="i-1"
        label="Ask about this intake"
        apiUrl="http://api.test"
        accessToken="t"
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Ask about this intake' }));
    expect(open).toHaveBeenCalledWith(
      '/conversations/assist/intake/i-1',
      'rogo-assist-intake-i-1',
      expect.stringContaining('popup'),
    );
  });

  it('plain "Ask" opens under the customer it is given, in that customer’s window', async () => {
    const user = userEvent.setup();
    api();
    const open = windowOpen(aWindow());
    render(
      <AskButton
        kind="ask"
        customerId="c-1"
        label="Ask"
        apiUrl="http://api.test"
        accessToken="t"
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Ask' }));
    expect(open).toHaveBeenCalledWith(
      '/conversations/assist/ask?customerId=c-1',
      'rogo-assist-ask-c-1',
      expect.stringContaining('popup'),
    );
  });
});

describe('AskButton (the cr start)', () => {
  it('opens the opener route in its own window, from the click; no dialog', async () => {
    const user = userEvent.setup();
    const fetch = api();
    const open = windowOpen(aWindow());
    renderButton();
    await user.click(screen.getByTestId('ask-button'));
    expect(open).toHaveBeenCalledWith(
      `/conversations/assist/cr/${CR}`,
      `rogo-assist-cr-${CR}`,
      expect.stringContaining('popup'),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    // The window opens the assistant; the page asks nothing of the api.
    expect(fetch).not.toHaveBeenCalled();
  });

  it('once a window says which conversation it holds, a click focuses that window', async () => {
    const user = userEvent.setup();
    api();
    const open = windowOpen(aWindow());
    renderButton();
    const channel = new BroadcastChannel(`rogo-assist-cr-${CR}`);
    // The page asks on mount; the window answers.
    channel.postMessage({ kind: 'assistant', conversationId: CONVERSATION });
    await vi.waitFor(async () => {
      open.mockClear();
      await user.click(screen.getByTestId('ask-button'));
      expect(open).toHaveBeenCalledWith(
        `/conversations/${CONVERSATION}`,
        `rogo-conversation-${CONVERSATION}`,
        expect.stringContaining('popup'),
      );
    });
    // It went away: the next click opens the opener route again.
    channel.postMessage({ kind: 'gone', conversationId: CONVERSATION });
    await vi.waitFor(async () => {
      open.mockClear();
      await user.click(screen.getByTestId('ask-button'));
      expect(open).toHaveBeenCalledWith(
        `/conversations/assist/cr/${CR}`,
        `rogo-assist-cr-${CR}`,
        expect.any(String),
      );
    });
    channel.close();
  });

  it('a blocked window opens the dialog, says so, and shows the assistant there', async () => {
    const user = userEvent.setup();
    const fetch = api();
    windowOpen(null);
    renderButton();
    await user.click(screen.getByTestId('ask-button'));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByTestId('ask-blocked').textContent).toContain('blocked');
    const view = await screen.findByTestId('conversation-view');
    expect(view.textContent).toBe(`assist:${CONVERSATION}`);
    expect(view.dataset['placement']).toBe('dialog');
    expect(fetch).toHaveBeenCalledWith(
      'http://api.test/api/assist',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ kind: 'cr', subjectId: CR }),
      }),
    );
  });
});

describe('AskPanel', () => {
  it('an open the api refuses says why, and Try again asks again', async () => {
    const user = userEvent.setup();
    let refuse = true;
    const fetch = api(() =>
      refuse
        ? Response.json(
            { error: { code: 'NO_AGENT', message: 'No assistant is assigned to assist.' } },
            { status: 422 },
          )
        : Response.json({ data: VIEW }, { status: 201 }),
    );
    render(
      <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
        <AskPanel start={{ kind: 'cr', subjectId: CR }} />
      </BrowserApiProvider>,
    );
    expect((await screen.findByTestId('ask-error')).textContent).toContain(
      'No assistant is assigned',
    );
    refuse = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect((await screen.findByTestId('conversation-view')).textContent).toBe(
      `assist:${CONVERSATION}`,
    );
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('/api/assist'))).toHaveLength(2);
  });
});
