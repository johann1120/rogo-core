// The handshake must carry the LATEST token, not the one the singleton was
// created with — a reconnect after the first token expired was rejected
// forever (prod-only; AUTH_BYPASS hides it in dev).
//
// And the socket must dial the api URL its caller was handed by the server —
// this module runs in the browser, where `process.env` is empty, so reading
// `env.apiUrl` here dialled the fallback `localhost:4500` from every preview
// (_plans/image-oriented-deploy.md Phase 2).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type AuthCb = (data: Record<string, unknown>) => void;
interface CapturedOpts {
  auth?: ((cb: AuthCb) => void) | Record<string, unknown>;
}

const ioMock = vi.hoisted(() => {
  const captured: { url: string | null; opts: CapturedOpts | null; created: number } = {
    url: null,
    opts: null,
    created: 0,
  };
  const io = vi.fn((url: string, opts: CapturedOpts) => {
    captured.url = url;
    captured.opts = opts;
    captured.created += 1;
    return { disconnect: vi.fn() };
  });
  return { io, captured };
});

vi.mock('socket.io-client', () => ({ io: ioMock.io }));

const API = 'http://preview-a.test:5282';

async function load() {
  return import('./socketClient');
}

function handshakeToken(): unknown {
  const auth = ioMock.captured.opts?.auth;
  if (typeof auth !== 'function') throw new Error('auth must be a callback');
  const got: Record<string, unknown>[] = [];
  auth((data) => {
    got.push(data);
  });
  return got[0]?.['token'];
}

beforeEach(() => {
  vi.resetModules();
  ioMock.captured.url = null;
  ioMock.captured.opts = null;
  ioMock.captured.created = 0;
});

afterEach(async () => {
  const { disposeSocket } = await load();
  disposeSocket();
});

describe('getSocket', () => {
  it('dials the api URL it is handed, not a value of its own', async () => {
    const { getSocket } = await load();
    getSocket(API, 'first');
    expect(ioMock.captured.url).toBe(API);
  });

  it('keeps the URL of the call that created it for the life of the tab', async () => {
    const { getSocket, disposeSocket } = await load();
    getSocket(API, 'first');
    getSocket('http://elsewhere.test', 'second');
    expect(ioMock.captured.created).toBe(1);
    expect(ioMock.captured.url).toBe(API);
    disposeSocket();
    getSocket('http://preview-b.test:5283', 'third');
    expect(ioMock.captured.url).toBe('http://preview-b.test:5283');
  });

  it('hands the handshake the token it was created with', async () => {
    const { getSocket } = await load();
    getSocket(API, 'first');
    expect(ioMock.captured.created).toBe(1);
    expect(handshakeToken()).toBe('first');
  });

  it('is a singleton, and every call refreshes the token the next handshake carries', async () => {
    const { getSocket } = await load();
    const a = getSocket(API, 'first');
    const b = getSocket(API, 'second');
    expect(b).toBe(a);
    expect(ioMock.captured.created).toBe(1);
    expect(handshakeToken()).toBe('second');
  });

  it('carries a token set out of band, without a getSocket call', async () => {
    const { getSocket, setSocketToken } = await load();
    getSocket(API, 'first');
    setSocketToken('minted-later');
    expect(handshakeToken()).toBe('minted-later');
  });

  it('builds a fresh socket after dispose, still on the latest token', async () => {
    const { getSocket, disposeSocket } = await load();
    const a = getSocket(API, 'first');
    disposeSocket();
    const b = getSocket(API, 'second');
    expect(b).not.toBe(a);
    expect(ioMock.captured.created).toBe(2);
    expect(handshakeToken()).toBe('second');
  });
});
