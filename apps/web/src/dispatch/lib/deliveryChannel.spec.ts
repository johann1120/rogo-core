// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { onSelectHint, openDeliveryChannel, openInDelivery, postSelect } from './deliveryChannel';

// A browser without BroadcastChannel: constructing one throws.
function noBroadcastChannel(): void {
  vi.stubGlobal(
    'BroadcastChannel',
    vi.fn(() => {
      throw new Error('BroadcastChannel is not supported');
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('deliveryChannel', () => {
  it('carries a select from one window to another of the same customer, and ignores the rest', async () => {
    const sender = openDeliveryChannel('c1');
    const receiver = openDeliveryChannel('c1');
    const other = openDeliveryChannel('c2');
    if (sender === null || receiver === null || other === null) throw new Error('no channel');
    const heard: string[] = [];
    const elsewhere: string[] = [];
    const stop = onSelectHint(receiver, (id) => heard.push(id));
    onSelectHint(other, (id) => elsewhere.push(id));
    sender.postMessage({ type: 'focus' });
    sender.postMessage({ type: 'select' });
    postSelect(sender, 'cr-1');
    await vi.waitFor(() => {
      expect(heard).toEqual(['cr-1']);
    });
    stop();
    postSelect(sender, 'cr-2');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(heard).toEqual(['cr-1']);
    expect(elsewhere).toEqual([]);
    for (const channel of [sender, receiver, other]) channel.close();
  });
  it('is null where the browser has no BroadcastChannel, and posting to null does nothing', () => {
    noBroadcastChannel();
    expect(openDeliveryChannel('c1')).toBeNull();
    expect(() => {
      postSelect(null, 'x');
    }).not.toThrow();
  });
});

function windowOn(pathname: string) {
  return { location: { pathname, href: '' }, focus: vi.fn() };
}

describe('openInDelivery', () => {
  it('selects in the Delivery window by name and brings it forward, with no reload', async () => {
    const target = windowOn('/delivery');
    const open = vi.fn(() => target);
    vi.stubGlobal('open', open);
    const receiver = openDeliveryChannel('c1');
    if (receiver === null) throw new Error('no channel');
    const heard: string[] = [];
    onSelectHint(receiver, (id) => heard.push(id));
    openInDelivery('cr-9', 'c1');
    expect(open).toHaveBeenCalledWith('', 'rogo-delivery');
    expect(target.focus).toHaveBeenCalled();
    expect(target.location.href).toBe('');
    await vi.waitFor(() => {
      expect(heard).toEqual(['cr-9']);
    });
    receiver.close();
  });
  it('opens Delivery on the CR in a window that is not on Delivery', () => {
    const target = windowOn('blank');
    vi.stubGlobal(
      'open',
      vi.fn(() => target),
    );
    openInDelivery('cr 9', 'c1');
    expect(target.location.href).toBe('/delivery?cr=cr%209');
    expect(target.focus).toHaveBeenCalled();
  });
  it('opens Delivery on the CR when there is no channel', () => {
    const target = windowOn('/delivery');
    vi.stubGlobal(
      'open',
      vi.fn(() => target),
    );
    noBroadcastChannel();
    openInDelivery('cr-9', 'c1');
    expect(target.location.href).toBe('/delivery?cr=cr-9');
  });
  it('does nothing when the browser blocks the window', () => {
    vi.stubGlobal(
      'open',
      vi.fn(() => null),
    );
    expect(() => {
      openInDelivery('cr-9', 'c1');
    }).not.toThrow();
  });
});
