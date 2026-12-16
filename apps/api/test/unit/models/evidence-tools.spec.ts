import { describe, expect, it, vi } from 'vitest';
import { EVIDENCE_SUPPORT_POLICY } from '../../../src/agent-execution/core/domain/execution-budget.js';
import { sessionToolResultSize } from '../../../src/agent-execution/core/ports/session-tool-response.js';
import {
  headlessOwnerAnswerRejector,
  type SessionToolContext,
} from '../../../src/agent-execution/core/ports/session-tools.js';
import {
  createEvidenceTools,
  EVIDENCE_ARGUMENT_BYTES,
  EVIDENCE_PAGE_CHARS,
  EVIDENCE_RESPONSE_CHARS,
  EvidencePreparationError,
} from '../../../src/models/core/ask/evidence-tools.js';

const context: SessionToolContext = {
  callId: 'test',
  emitEvent: () => {
    // These read-only tools emit no UI events.
  },
  awaitOwnerAnswer: headlessOwnerAnswerRejector(),
};
type Tools = ReturnType<typeof createEvidenceTools>;
interface Page {
  content: string;
  nextOffset: number | null;
  offset: number;
  total: number;
}
interface IndexPage {
  parts: { name: string; characters: number; lines: number; required: boolean }[];
  total: number;
  nextOffset: number | null;
}
interface SearchPage {
  matches: { name: string; offset: number; line: number; excerpt: string }[];
  total: number;
  nextOffset: number | null;
}

async function call<T>(
  tools: Tools,
  name: string,
  input: Record<string, unknown> = {},
): Promise<T> {
  const tool = tools.server.tools.find((candidate) => candidate.name === name);
  if (tool === undefined) throw new Error(`No tool: ${name}`);
  const result = await tool.handler(input, context);
  expect(JSON.stringify(result).length).toBeLessThanOrEqual(EVIDENCE_RESPONSE_CHARS);
  return result as T;
}

async function whole(tools: Tools, name: string, field = 'content'): Promise<string> {
  let offset: number | null = 0;
  let result = '';
  while (offset !== null) {
    const page: Page = await call(tools, 'evidence_read', { name, offset, field });
    expect(page.content.length).toBeLessThanOrEqual(EVIDENCE_PAGE_CHARS);
    expect(page.nextOffset === null || page.nextOffset > offset).toBe(true);
    result += page.content;
    offset = page.nextOffset;
  }
  return result;
}

describe('Ask evidence tools', () => {
  it('hosts only index, read and literal search, with the named question-local server', () => {
    const tools = createEvidenceTools([]);
    expect(tools.server.serverName).toBe('rogo_ask_evidence');
    expect(tools.server.dataOnly).toBe(true);
    expect(tools.server.tools.map((tool) => tool.name)).toEqual([
      'evidence_index',
      'evidence_read',
      'evidence_search',
    ]);
    expect(tools.unreadRequired()).toEqual([]);
  });

  it('pages a huge line to its final offset without dropping characters', async () => {
    const content = `start ${'x'.repeat(1_100_000)} end`;
    const tools = createEvidenceTools([{ name: 'left.doc:design.md', content }]);
    expect(await whole(tools, 'left.doc:design.md')).toBe(content);
    expect(tools.unreadRequired()).toEqual([]);
    expect(tools.log.partsRead).toEqual(['left.doc:design.md']);
    expect(tools.log.calls).toBeLessThanOrEqual(tools.readTurns);
  });

  it('bounds the serialized page on escape-heavy content and keeps every character reachable', async () => {
    const content = `prefix${'\u0000\n"\\\uD800'.repeat(30_000)}suffix`;
    const tools = createEvidenceTools([{ name: 'escaped', content }]);
    expect(await whole(tools, 'escaped')).toBe(content);
    expect(tools.log.calls).toBeLessThanOrEqual(tools.readTurns);
  });

  it('pages an index of many parts and reports whole character and line counts', async () => {
    const sources = Array.from({ length: 2000 }, (_, index) => ({
      name: `part:${String(index)}:${'"\\'.repeat(120)}`,
      content: 'one\r\ntwo\n',
    }));
    const tools = createEvidenceTools(sources);
    const names: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const page: IndexPage = await call(tools, 'evidence_index', { offset });
      expect(page.total).toBe(sources.length);
      expect(page.parts[0]).toMatchObject({ characters: 9, lines: 2, required: true });
      expect(page.parts.length).toBeGreaterThan(0);
      names.push(...page.parts.map((part) => part.name));
      offset = page.nextOffset;
    }
    expect(names).toEqual(sources.map((source) => source.name));
    expect(tools.log.partsRead).toEqual([]);
  });

  it('uses a stable alias for an enormous name and pages the original name too', async () => {
    const name = `left.doc:${'"\\'.repeat(100_000)}`;
    const tools = createEvidenceTools([{ name, content: 'evidence' }]);
    const page: IndexPage = await call(tools, 'evidence_index');
    const alias = page.parts[0]?.name ?? '';
    expect(alias).toMatch(/^part:[a-f\d]{64}$/);
    expect(await whole(tools, alias, 'name')).toBe(name);
    expect(tools.unreadRequired()).toEqual([name]);
    expect(await whole(tools, alias)).toBe('evidence');
    expect(tools.log.partsRead).toEqual([name]);
  });

  it('searches literally with whole totals, locations and bounded excerpts on a huge line', async () => {
    const tools = createEvidenceTools([
      { name: 'left', content: `zero\r\n${'x'.repeat(100_000)}a.*b\nlast a.*b` },
      { name: 'right', content: 'aZZb a.*b' },
    ]);
    const result: SearchPage = await call(tools, 'evidence_search', { pattern: 'a.*b' });
    expect(result.total).toBe(3);
    expect(result.matches).toEqual([
      expect.objectContaining({ name: 'left', line: 2, offset: 100_006 }),
      expect.objectContaining({ name: 'left', line: 3, offset: 100_016 }),
      expect.objectContaining({ name: 'right', line: 1, offset: 5 }),
    ]);
    for (const match of result.matches) expect(match.excerpt.length).toBeLessThanOrEqual(160);
    expect(tools.unreadRequired()).toEqual(['left', 'right']);
    expect(tools.log.partsRead).toEqual(['left', 'right']);
    const narrow: SearchPage = await call(tools, 'evidence_search', {
      pattern: 'a.*b',
      names: ['right'],
    });
    expect(narrow.total).toBe(1);
  });

  it('returns at most 200 matches per page while all matches stay reachable', async () => {
    const tools = createEvidenceTools([{ name: 'many', content: 'hit\n'.repeat(1000) }]);
    let offset: number | null = 0;
    let count = 0;
    while (offset !== null) {
      const page: SearchPage = await call(tools, 'evidence_search', { pattern: 'hit', offset });
      expect(page.total).toBe(1000);
      expect(page.matches.length).toBeGreaterThan(0);
      expect(page.matches.length).toBeLessThanOrEqual(200);
      count += page.matches.length;
      offset = page.nextOffset;
    }
    expect(count).toBe(1000);
  });

  it('shrinks a search page to the serialized ceiling, preserving total and continuation', async () => {
    const name = '"\\'.repeat(250);
    const tools = createEvidenceTools([
      { name, content: `hit${'\u0000'.repeat(200)}\n`.repeat(400) },
    ]);
    const page: SearchPage = await call(tools, 'evidence_search', { pattern: 'hit' });
    expect(page.total).toBe(400);
    expect(page.matches.length).toBeGreaterThan(0);
    expect(page.matches.length).toBeLessThan(200);
    expect(page.nextOffset).toBe(page.matches.length);
    const next: SearchPage = await call(tools, 'evidence_search', {
      pattern: 'hit',
      offset: page.nextOffset,
    });
    expect(next.matches[0]?.offset).toBeGreaterThan(page.matches.at(-1)?.offset ?? 0);
  });

  it('tracks whole coverage across overlapping and out-of-order reads without storing bodies', async () => {
    const tools = createEvidenceTools([
      { name: 'required', content: '0123456789' },
      { name: 'optional', content: 'untouched', required: false },
      { name: 'empty', content: '' },
    ]);
    await call(tools, 'evidence_read', { name: 'required', offset: 6, limit: 4 });
    await call(tools, 'evidence_read', { name: 'required', offset: 0, limit: 4 });
    expect(tools.unreadRequired()).toEqual(['required']);
    await call(tools, 'evidence_read', { name: 'required', offset: 3, limit: 4 });
    expect(tools.unreadRequired()).toEqual([]);
    expect(tools.log).toEqual({ calls: 3, partsRead: ['required'] });
  });

  it('returns a bounded unknown-name error with suggested names and counts failed calls', async () => {
    const tools = createEvidenceTools([{ name: 'left.doc:design', content: 'text' }]);
    const read = tools.server.tools.find((tool) => tool.name === 'evidence_read');
    if (read === undefined) throw new Error('No reader');
    let failure: unknown;
    try {
      await read.handler({ name: '"\\'.repeat(100_000) }, context);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain('left.doc:design');
    expect(JSON.stringify((failure as Error).message).length).toBeLessThan(EVIDENCE_RESPONSE_CHARS);
    expect(tools.log).toEqual({ calls: 1, partsRead: [] });
  });

  it('refuses invalid input without reflecting the unbounded argument or schema issues', async () => {
    const tools = createEvidenceTools([{ name: 'part', content: 'text' }]);
    for (const [name, input] of [
      ['evidence_index', { offset: -1, extra: 'x'.repeat(100_000) }],
      ['evidence_read', { name: 'part', offset: -1 }],
      ['evidence_read', { name: 'part', limit: 0 }],
      ['evidence_search', { pattern: '' }],
      ['evidence_search', { pattern: 'x', names: ['missing'] }],
    ] as const) {
      await expect(call(tools, name, input)).rejects.toThrow(/Invalid evidence|Unknown evidence/);
    }
    expect(tools.log.calls).toBe(5);
  });

  it('rejects duplicate names and isolates the logs and coverage of separate questions', async () => {
    expect(() =>
      createEvidenceTools([
        { name: 'same', content: 'a' },
        { name: 'same', content: 'b' },
      ]),
    ).toThrow(/Duplicate evidence/);
    const source = [{ name: 'same', content: 'body' }];
    const first = createEvidenceTools(source);
    const second = createEvidenceTools(source);
    await whole(first, 'same');
    expect(second.log).toEqual({ calls: 0, partsRead: [] });
    expect(second.unreadRequired()).toEqual(['same']);
  });
  it('copies selected evidence and immutable provenance before a caller changes its inputs', async () => {
    const snapshotIds = ['manifest-original'];
    const sourceIds = ['source-original'];
    const source = {
      name: 'original',
      content: 'original evidence',
      required: true,
      provenance: { snapshotIds, sourceIds },
    };
    const tools = createEvidenceTools([source]);
    source.name = 'replacement';
    source.content = 'replacement evidence';
    source.required = false;
    snapshotIds[0] = 'manifest-replacement';
    sourceIds[0] = 'source-replacement';
    expect(await whole(tools, 'original')).toBe('original evidence');
    expect(tools.preparation.manifestIds).toEqual(['manifest-original']);
    expect(Object.isFrozen(tools.preparation)).toBe(true);
    expect(Object.isFrozen(tools.preparation.manifestIds)).toBe(true);
    expect(tools.audit()).toMatchObject({
      requiredParts: 1,
      completedParts: 1,
      requiredCharacters: 17,
      completedCharacters: 17,
      manifestIds: ['manifest-original'],
    });
  });

  it('rejects evidence outside the finite raw preparation envelope without truncating it', () => {
    for (const sources of [
      [{ name: 'part', content: 'x'.repeat(EVIDENCE_SUPPORT_POLICY.maxCharacters + 1) }],
      [{ name: 'x'.repeat(EVIDENCE_SUPPORT_POLICY.maxNameCharacters + 1), content: '' }],
      Array.from({ length: EVIDENCE_SUPPORT_POLICY.maxParts + 1 }, (_, i) => ({
        name: String(i),
        content: '',
      })),
    ])
      expect(() => createEvidenceTools(sources)).toThrow(EvidencePreparationError);
  });

  it('reserves a complete index and required reads in exact serialized UTF-8 envelope bytes', async () => {
    const tools = createEvidenceTools([{ name: 'escaped', content: 'é漢字\n"\\'.repeat(10_000) }]);
    const exhausted = vi.fn();
    tools.configureBudget({
      maxCalls: tools.preparation.requiredReadTurns,
      maxResponseBytesTotal: tools.preparation.requiredWireBytes,
      onExhausted: exhausted,
    });
    await call(tools, 'evidence_index');
    expect(await whole(tools, 'escaped')).toBe('é漢字\n"\\'.repeat(10_000));
    expect(tools.audit().responseBytes).toBe(tools.preparation.requiredWireBytes);
    expect(exhausted).not.toHaveBeenCalled();
  });

  it('does not credit an unserved page when aggregate bytes run out', async () => {
    const tools = createEvidenceTools([{ name: 'part', content: '0123456789' }]);
    const exhausted = vi.fn();
    const full = {
      name: 'part',
      field: 'content',
      offset: 0,
      content: '0123456789',
      total: 10,
      nextOffset: null,
    };
    tools.configureBudget({
      maxCalls: 4,
      maxResponseBytesTotal: sessionToolResultSize(full).bytes - 1,
      onExhausted: exhausted,
    });
    const page = await call<Page>(tools, 'evidence_read', { name: 'part' });
    expect(page.content).toBe('012345678');
    await expect(call(tools, 'evidence_read', { name: 'part', offset: 9 })).rejects.toThrow(
      'budget is exhausted',
    );
    expect(tools.unreadRequired()).toEqual(['part']);
    expect(tools.audit().completedCharacters).toBe(9);
    expect(exhausted).toHaveBeenCalledTimes(1);
    await expect(call(tools, 'evidence_read', { name: 'part' })).rejects.toThrow(
      'budget is exhausted',
    );
    expect(exhausted).toHaveBeenCalledTimes(1);
  });

  it('enforces the configured call budget across concurrent reads and cannot raise it later', async () => {
    const tools = createEvidenceTools([{ name: 'part', content: '0123456789' }]);
    const exhausted = vi.fn();
    tools.configureBudget({ maxCalls: 2, maxResponseBytesTotal: 10_000, onExhausted: exhausted });
    const results = await Promise.allSettled(
      [0, 1, 2].map((offset) => call(tools, 'evidence_read', { name: 'part', offset, limit: 1 })),
    );
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled', 'rejected']);
    expect(tools.audit().completedCharacters).toBe(2);
    expect(exhausted).toHaveBeenCalledTimes(1);
    expect(() => {
      tools.configureBudget({
        maxCalls: 50,
        maxResponseBytesTotal: 50_000,
        onExhausted: exhausted,
      });
    }).toThrow('configured once');
  });

  it('charges corrective errors and preserves established coverage during a shape-only repair', async () => {
    const sources = [{ name: 'part', content: 'body' }];
    const tools = createEvidenceTools(sources);
    const exhausted = vi.fn();
    tools.configureBudget({ maxCalls: 8, maxResponseBytesTotal: 10_000, onExhausted: exhausted });
    expect(() => {
      tools.enterShapeRepair();
    }).toThrow('before all required evidence');
    await expect(call(tools, 'evidence_read', { name: 'unknown' })).rejects.toThrow('Unknown');
    expect(tools.audit().responseBytes).toBeGreaterThan(0);
    await whole(tools, 'part');
    tools.enterShapeRepair();
    await expect(call(tools, 'evidence_read', { name: 'part' })).rejects.toThrow(
      'only repair the original answer shape',
    );
    expect(tools.audit()).toMatchObject({
      requiredParts: 1,
      completedParts: 1,
      requiredCharacters: 4,
      completedCharacters: 4,
    });
    expect(tools.unreadRequired()).toEqual([]);
    expect(createEvidenceTools(sources).unreadRequired()).toEqual(['part']);
    expect(exhausted).not.toHaveBeenCalled();
  });

  it('a fresh fallback must establish its own coverage without renewing aggregate budgets', async () => {
    const tools = createEvidenceTools([{ name: 'part', content: 'body' }]);
    const exhausted = vi.fn();
    tools.configureBudget({ maxCalls: 2, maxResponseBytesTotal: 10_000, onExhausted: exhausted });
    await whole(tools, 'part');
    const bytes = tools.audit().responseBytes;
    tools.restartSubstantive();
    expect(tools.unreadRequired()).toEqual(['part']);
    expect(tools.audit().completedCharacters).toBe(0);
    expect(tools.audit().responseBytes).toBe(bytes);
    expect(tools.log.partsRead).toEqual(['part']);
    await whole(tools, 'part');
    tools.restartSubstantive();
    await expect(call(tools, 'evidence_read', { name: 'part' })).rejects.toThrow(
      'budget is exhausted',
    );
    expect(tools.audit().completedCharacters).toBe(0);
    expect(exhausted).toHaveBeenCalledTimes(1);
  });
  it('refuses hostile oversized arguments without reflecting them or crediting coverage', async () => {
    const tools = createEvidenceTools([{ name: 'part', content: 'body' }]);
    const exhausted = vi.fn();
    tools.configureBudget({ maxCalls: 8, maxResponseBytesTotal: 10_000, onExhausted: exhausted });
    const hostile = 'private-hostile-argument'.repeat(EVIDENCE_ARGUMENT_BYTES);
    await expect(call(tools, 'evidence_read', { name: hostile })).rejects.toMatchObject({
      code: 'evidence_argument_limit',
    });
    expect(exhausted).toHaveBeenCalledTimes(1);
    expect(tools.audit().completedCharacters).toBe(0);
    expect(tools.log.partsRead).toEqual([]);
    await expect(call(tools, 'evidence_read', { name: 'part' })).rejects.toThrow(
      'budget is exhausted',
    );
    expect(exhausted).toHaveBeenCalledTimes(1);
  });
});
