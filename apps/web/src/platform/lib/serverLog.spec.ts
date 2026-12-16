// run-logging 17.3 — the Next server's console as one JSON line per write, with a pino level
// name, so Alloy lifts `level` and `pnpm logs errors` sees a web server error.

import { describe, expect, it } from 'vitest';

import { jsonLogLine, WEB_SERVICE } from './serverLog';

function parse(line: string): Record<string, unknown> {
  expect(line.endsWith('\n')).toBe(true);
  expect(line.trimEnd().includes('\n')).toBe(false);
  return JSON.parse(line) as Record<string, unknown>;
}

describe('jsonLogLine', () => {
  it('writes level, time, service and the message as console would print it', () => {
    expect(parse(jsonLogLine('warn', ['%s took %dms', 'render', 12], 1700))).toEqual({
      level: 'warn',
      time: 1700,
      service: WEB_SERVICE,
      msg: 'render took 12ms',
    });
  });

  it('an error goes under err with its stack and digest; the message stays the text beside it', () => {
    const error = Object.assign(new Error('boom'), { digest: '123' });
    const line = parse(jsonLogLine('error', ['web.request.failed', error], 1, { path: '/x' }));
    expect(line).toMatchObject({
      level: 'error',
      msg: 'web.request.failed',
      path: '/x',
      err: { type: 'Error', message: 'boom', digest: '123' },
    });
    expect((line['err'] as { stack: string }).stack).toContain('boom');
  });

  it("an error alone is the message's `Name: message` (Next's own ⨯ lines)", () => {
    expect(parse(jsonLogLine('error', [new TypeError('bad')]))['msg']).toBe('TypeError: bad');
  });

  it('a huge message is cut and marked', () => {
    const msg = parse(jsonLogLine('info', ['y'.repeat(9000)]))['msg'] as string;
    expect(msg.length).toBe(8000);
    expect(msg).toMatch(/… \[1013 more\]$/);
  });
});
