// The citation tools (model-step-tools 5.6): `check_citation` resolves a locator as the gate's
// citation reader does and checks a quote at its place; `quote_at` gives a line's exact text and
// locator; `locate_symbol` tells a declaration from a mention, as an `exists` claim is decided.

import { describe, expect, it } from 'vitest';

import { responseLimitOf } from '../../../../src/agent-execution/core/ports/session-tool-pager.js';
import {
  type SessionToolContext,
  ToolCallRefusedError,
} from '../../../../src/agent-execution/core/ports/session-tools.js';
import {
  bindEntry,
  type RunToolEntry,
} from '../../../../src/agent-execution/core/run-tools/RunTools.port.js';
import type { GitRunFacts } from '../../../../src/shared/core/ports/run-git.js';
import {
  checkCitationTool,
  locateSymbolTool,
  quoteAtTool,
} from '../../../../src/shared/features/agent-tools/citation.js';

const CTX = {} as SessionToolContext;

const FILES = new Map<string, string>([
  [
    'src/close.ts',
    'import { x } from "./x";\n\nexport function closeAccount(id: string) {\n  return x(id);\n}\n',
  ],
  ['src/use.ts', 'import { closeAccount } from "./close";\n\ncloseAccount("a");\n'],
  [
    'docs/design.md',
    '# Design\n\n## Storage\n\nRows are kept for thirty days.\n\n## Retry\n\nTwice.\n',
  ],
]);

const facts: GitRunFacts = {
  readWorking: (path) => Promise.resolve(FILES.get(path) ?? null),
  listWorking: () => Promise.resolve([...FILES.keys()]),
  responseLimit: responseLimitOf(20_000),
};

function call(entry: RunToolEntry<GitRunFacts>, input: Record<string, unknown>) {
  return bindEntry(entry, facts).handler(input, CTX) as Promise<Record<string, unknown>>;
}

describe('check_citation', () => {
  it('a section that is there: found, with its excerpt', async () => {
    const answer = await call(checkCitationTool, { locator: 'docs/design.md#Storage' });
    expect(answer).toMatchObject({ found: true, path: 'docs/design.md' });
    expect(String(answer['excerpt'])).toContain('thirty days');
  });

  it("a section, line or file that is not there: the doer's miss", async () => {
    expect(await call(checkCitationTool, { locator: 'docs/design.md#Caching' })).toMatchObject({
      found: false,
    });
    expect(await call(checkCitationTool, { locator: 'docs/design.md:99' })).toMatchObject({
      found: false,
    });
    expect(await call(checkCitationTool, { locator: 'docs/nope.md' })).toMatchObject({
      found: false,
    });
  });

  it('a quote: at the place the locator names, or not', async () => {
    const held = await call(checkCitationTool, {
      locator: 'docs/design.md#Storage',
      quote: 'kept for thirty days',
    });
    expect(held['quoted']).toMatchObject({ outcome: 'holds' });
    const wrong = await call(checkCitationTool, {
      locator: 'docs/design.md#Retry',
      quote: 'kept for thirty days',
    });
    expect(wrong['quoted']).toMatchObject({ outcome: 'refuted' });
    // The locator's own `path:line — text` is its quote.
    const own = await call(checkCitationTool, {
      locator: 'src/close.ts:3 — export function closeAccount',
    });
    expect(own).toMatchObject({ found: true, quoted: { outcome: 'holds' } });
  });

  it('a directory resolves with its entries', async () => {
    expect(await call(checkCitationTool, { locator: 'src' })).toMatchObject({
      found: true,
      path: 'src',
    });
  });
});

describe('quote_at', () => {
  it('the exact lines, numbered, with their locator', async () => {
    expect(await call(quoteAtTool, { path: 'src/close.ts', line: 3, lineEnd: 4 })).toEqual({
      path: 'src/close.ts',
      from: 3,
      to: 4,
      locator: 'src/close.ts:3-4',
      lines: ['3: export function closeAccount(id: string) {', '4:   return x(id);'],
    });
  });

  it('a missing file or a line past the end is refused', async () => {
    await expect(call(quoteAtTool, { path: 'src/none.ts', line: 1 })).rejects.toThrow(
      ToolCallRefusedError,
    );
    await expect(call(quoteAtTool, { path: 'src/close.ts', line: 40 })).rejects.toThrow(
      /past its end/u,
    );
    await expect(call(quoteAtTool, { path: '../etc', line: 1 })).rejects.toThrow(
      /repository-relative/u,
    );
  });
});

describe('locate_symbol', () => {
  it('a declaration apart from its mentions, declarations first', async () => {
    const answer = await call(locateSymbolTool, { name: 'closeAccount' });
    expect(answer['declared']).toEqual([
      {
        path: 'src/close.ts',
        how: 'declared',
        line: 3,
        text: 'export function closeAccount(id: string) {',
      },
    ]);
    expect(answer['mentioned']).toEqual([
      expect.objectContaining({ path: 'src/use.ts', how: 'mentioned' }),
    ]);
    expect(answer['searched']).toBe(3);
  });

  it('narrowed by `under` or `paths`', async () => {
    expect(await call(locateSymbolTool, { name: 'closeAccount', under: 'docs' })).toMatchObject({
      searched: 1,
      declared: [],
      mentioned: [],
    });
    expect(
      await call(locateSymbolTool, { name: 'closeAccount', paths: ['src/use.ts'] }),
    ).toMatchObject({ searched: 1, declared: [] });
  });
});
