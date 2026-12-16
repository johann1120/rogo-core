// A stub System One server on 127.0.0.1 (`loopback.ts`), shared by the System One adapter's specs
// on a TypeSafe and an OpenRouter route (_plans/jev/jev-openrouter-and-fallback.md 1.7). It
// records every request — path, headers, body — answers 401 to any bearer but the key it is
// given, and hands the rest to `answer`, which a test may swap.

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { WireRequest } from '../../src/change-requests/core/decide/wire.js';
import { onLoopback } from './loopback.js';

export type Answerer = (request: WireRequest, res: ServerResponse) => void;

export interface SystemOneStub {
  readonly base: string;
  readonly received: { url: string; headers: IncomingMessage['headers']; body: WireRequest }[];
  answer: Answerer;
}

export function systemOneStub(key: string, answer: Answerer): SystemOneStub {
  const state: SystemOneStub = { base: '', received: [], answer };
  const server = onLoopback((req, res) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString();
    });
    req.on('end', () => {
      const body = JSON.parse(raw) as WireRequest;
      state.received.push({ url: req.url ?? '', headers: req.headers, body });
      if (req.headers.authorization !== `Bearer ${key}`) {
        res.statusCode = 401;
        res.end('{"error":"Invalid API key"}');
        return;
      }
      state.answer(body, res);
    });
  });
  const { port } = server.address() as AddressInfo;
  return Object.assign(state, { base: `http://127.0.0.1:${String(port)}` });
}
