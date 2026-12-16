// @vitest-environment jsdom

// The pop-out by conversation (02-base-conversation U4): its path is `/conversations/<id>`, its
// window is named by the conversation (a second click focuses it), and the hints travel on the
// conversation's channel — the one target chat's form bridge shares.

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  conversationPopOutPath,
  crWindowName,
  crWindowPath,
  openConversationChannel,
  openWindow,
  usePopOut,
  usePopOutWindow,
} from './popout';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('pop-out by conversation', () => {
  it('the path is the conversation’s', () => {
    expect(conversationPopOutPath('c1')).toBe('/conversations/c1');
    expect(conversationPopOutPath('a b')).toBe('/conversations/a%20b');
  });

  it('opens the conversation’s path in a window named by the conversation', () => {
    const child = { focus: vi.fn(), addEventListener: vi.fn() };
    const open = vi.fn(() => child);
    vi.stubGlobal('open', open);
    const { result } = renderHook(() => usePopOut('c1'));
    act(() => {
      result.current.open();
    });
    expect(open).toHaveBeenCalledWith(
      '/conversations/c1',
      'rogo-conversation-c1',
      expect.stringContaining('popup'),
    );
    expect(result.current.poppedOut).toBe(true);
  });

  it('says so when the browser blocks it', () => {
    vi.stubGlobal(
      'open',
      vi.fn(() => null),
    );
    const { result } = renderHook(() => usePopOut('c1'));
    act(() => {
      result.current.open();
    });
    expect(result.current.blocked).toBe(true);
    expect(result.current.poppedOut).toBe(false);
  });

  it("the pop-out announces itself on the conversation's channel", async () => {
    const heard: unknown[] = [];
    const channel = openConversationChannel('c1');
    if (channel === null) throw new Error('no BroadcastChannel');
    channel.addEventListener('message', (event: MessageEvent<unknown>) => {
      heard.push(event.data);
    });
    const { unmount } = renderHook(() => {
      usePopOutWindow('c1');
    });
    await vi.waitFor(() => {
      expect(heard).toContainEqual({ kind: 'popped-out' });
    });
    unmount();
    await vi.waitFor(() => {
      expect(heard).toContainEqual({ kind: 'docked' });
    });
    channel.close();
  });
});

it('CR windows have a separate encoded route and a stable name, and focus when opened', () => {
  const child = { focus: vi.fn(), addEventListener: vi.fn() };
  const open = vi.fn(() => child);
  vi.stubGlobal('open', open);
  expect(crWindowPath('a b')).toBe('/windows/change-requests/a%20b');
  expect(crWindowName('cr1')).toBe('rogo-cr-cr1');
  openWindow(crWindowPath('cr1'), crWindowName('cr1'));
  openWindow(crWindowPath('cr1'), crWindowName('cr1'));
  expect(open.mock.calls.map((call) => call.slice(0, 2))).toEqual([
    ['/windows/change-requests/cr1', 'rogo-cr-cr1'],
    ['/windows/change-requests/cr1', 'rogo-cr-cr1'],
  ]);
  expect(child.focus).toHaveBeenCalledTimes(2);
});

it('each window kind opens at its own default and remembers its own placement', () => {
  localStorage.clear();
  const listeners: (() => void)[] = [];
  const child = {
    focus: vi.fn(),
    addEventListener: vi.fn((_event: string, fn: () => void) => {
      listeners.push(fn);
    }),
    outerWidth: 1500,
    outerHeight: 900,
    screenX: 40,
    screenY: 30,
  };
  const open = vi.fn((_path: string, _name: string, _features: string) => child);
  vi.stubGlobal('open', open);
  openWindow('/windows/delivery-monitor', 'rogo-monitor', 'monitor');
  expect(open.mock.calls[0]?.[2]).toBe('popup,width=1280,height=760');
  openWindow(crWindowPath('cr1'), crWindowName('cr1'));
  expect(open.mock.calls[1]?.[2]).toBe('popup,width=520,height=760');
  for (const listener of listeners.splice(0, 1)) listener();
  openWindow('/windows/delivery-monitor', 'rogo-monitor', 'monitor');
  expect(open.mock.calls[2]?.[2]).toBe('popup,width=1500,height=900,left=40,top=30');
  openWindow(crWindowPath('cr1'), crWindowName('cr1'));
  expect(open.mock.calls[3]?.[2]).toBe('popup,width=520,height=760');
  localStorage.clear();
});
