// The one excerpt reader (_plans/one-citation-reader-and-shared-helpers.md, 3.4), ported from the
// judge's excerpt spec (`test/unit/change-requests/obligation-judge-excerpt.spec.ts`): a line inside
// a declaration sends that declaration (the innermost), one at top level the lines around it; a
// named declaration is sent from its head; one over the bound is a window under a header; several
// founds are joined under the one bound. New here: the place comes from `lookup` (built by hand in
// these specs), lines are `splitLines`' — a trailing newline adds no line (D4), CRLF reads like LF —
// and a directory's excerpt is its entries.

import { describe, expect, it } from 'vitest';

import { OBLIGATION_EXCERPT_MAX_CHARS } from '../../../../src/governance/core/obligation-ledger/excerpt-bound.js';
import {
  DIRECTORY_ENTRIES_SHOWN,
  EXCERPT_HEAD_LINES,
  EXCERPT_LINE_WINDOW,
  excerptOf,
  joinedExcerptOf,
} from '../../../../src/shared/core/domain/citation/excerpt.js';
import { sectionsOf } from '../../../../src/shared/core/domain/citation/sections.js';
import {
  declarationNameOf,
  namedDeclaration,
  scriptOf,
} from '../../../../src/shared/core/domain/citation/ts-declarations.js';
import type { Found, Place } from '../../../../src/shared/core/domain/citation/types.js';

const MAX = OBLIGATION_EXCERPT_MAX_CHARS;

// ── the fixtures ─────────────────────────────────────────────────────────────

const SEND = [
  "import { getLogger } from './logger.js';", // 1
  "import { retry } from './retry.js';", // 2
  '', // 3
  'export const MAX_RETRIES = 3;', // 4
  '', // 5
  '// Sends one message, retried up to the ceiling.', // 6
  'export async function send(message: string): Promise<void> {', // 7
  '  const log = getLogger();', // 8
  '  await retry(() => post(message), MAX_RETRIES);', // 9
  "  log.info({ message }, 'sent');", // 10
  '}', // 11
  '', // 12
  'export class Outbox {', // 13
  '  private readonly queue: string[] = [];', // 14
  '', // 15
  '  /** Drains the queue, oldest first. */', // 16
  '  async drain(): Promise<number> {', // 17
  '    let sent = 0;', // 18
  '    for (const message of this.queue) {', // 19
  '      await send(message);', // 20
  '      sent += 1;', // 21
  '    }', // 22
  '    return sent;', // 23
  '  }', // 24
  '}', // 25
  '', // 26
  'function post(message: string): Promise<void> {', // 27
  "  return fetch('/send', { method: 'POST', body: message }).then(() => undefined);", // 28
  '}', // 29
];
const SEND_TS = SEND.join('\n');

const SPEC = [
  "import { describe, expect, it } from 'vitest';", // 1
  '', // 2
  "describe('send', () => {", // 3
  "  it('retries up to the ceiling', async () => {", // 4
  "    await send('x');", // 5
  '    expect(calls).toBe(3);', // 6
  '  });', // 7
  '', // 8
  "  it('logs once', () => {", // 9
  '    expect(logged).toHaveLength(1);', // 10
  '  });', // 11
  '});', // 12
];
const SPEC_TS = SPEC.join('\n');

// Lines `from`–`to` (1-based, inclusive) of a file.
function lines(file: readonly string[], from: number, to: number): string {
  return file.slice(from - 1, to).join('\n');
}

// A file found, with its content and the place a lookup resolved.
function file(path: string, content?: string, place?: Place): Found {
  return {
    found: true,
    kind: 'file',
    path,
    via: 'contents',
    ...(content === undefined ? {} : { content }),
    ...(place === undefined ? {} : { place }),
  };
}

function atLine(path: string, content: string, line: number, lineEnd = line): Found {
  return file(path, content, { how: 'line', line, lineEnd });
}

// What a lookup resolves a `path — name` to, in a TypeScript file: the named declaration's place.
function named(path: string, content: string, name: string): Found {
  const wanted = declarationNameOf(name);
  if (wanted === null) throw new Error(`not a declaration name: ${name}`);
  const declaration = namedDeclaration(scriptOf(path, content), wanted.owner, wanted.member);
  if (declaration === null) throw new Error(`no declaration ${name}`);
  return file(path, content, { how: 'name', line: declaration.startLine, declaration });
}

function inSection(path: string, content: string, name: string): Found {
  const section = sectionsOf(path, content).find((candidate) => candidate.name === name);
  if (section === undefined) throw new Error(`no section ${name}`);
  return file(path, content, { how: 'section', section });
}

// ── a cited line ─────────────────────────────────────────────────────────────

describe('a line in TypeScript', () => {
  it('inside a function: the function, its leading comment included', () => {
    expect(excerptOf(atLine('src/send.ts', SEND_TS, 9), MAX)).toBe(lines(SEND, 6, 11));
    expect(excerptOf(atLine('src/send.ts', SEND_TS, 7), MAX)).toBe(lines(SEND, 6, 11));
  });

  it('inside a method: the method — the innermost declaration, not its class', () => {
    expect(excerptOf(atLine('src/send.ts', SEND_TS, 20), MAX)).toBe(lines(SEND, 16, 24));
  });

  it('in a class outside its methods: the class', () => {
    expect(excerptOf(atLine('src/send.ts', SEND_TS, 14), MAX)).toBe(lines(SEND, 13, 25));
  });

  it('at top level — an import, a one-line const: the lines around it', () => {
    expect(excerptOf(atLine('src/send.ts', SEND_TS, 1), MAX)).toBe(
      lines(SEND, 1, 1 + EXCERPT_LINE_WINDOW),
    );
    expect(excerptOf(atLine('src/send.ts', SEND_TS, 4), MAX)).toBe(
      lines(SEND, 1, 4 + EXCERPT_LINE_WINDOW),
    );
  });

  it('in a spec: the `it` that holds the line, inside its `describe`', () => {
    expect(excerptOf(atLine('test/send.spec.ts', SPEC_TS, 5), MAX)).toBe(lines(SPEC, 4, 7));
    expect(excerptOf(atLine('test/send.spec.ts', SPEC_TS, 3), MAX)).toBe(lines(SPEC, 3, 12));
  });

  it('a range a declaration holds: the declaration; one wider than it: the lines around it', () => {
    expect(excerptOf(atLine('src/send.ts', SEND_TS, 18, 21), MAX)).toBe(lines(SEND, 16, 24));
    expect(excerptOf(atLine('src/send.ts', SEND_TS, 9, 14), MAX)).toBe(
      lines(SEND, 1, 14 + EXCERPT_LINE_WINDOW),
    );
  });

  it('not TypeScript or JavaScript: the lines around it; past the end: nothing', () => {
    const doc = SEND.map((line, i) => `${String(i + 1)}. ${line}`);
    expect(excerptOf(atLine('docs/send.md', doc.join('\n'), 9), MAX)).toBe(lines(doc, 1, 9 + 12));
    expect(excerptOf(atLine('src/send.ts', SEND_TS, 30), MAX)).toBeNull();
    expect(excerptOf(atLine('src/send.ts', SEND_TS, 0), MAX)).toBeNull();
  });
});

describe('a name, a symbol or a test', () => {
  it('the declaration of that name, from its head — a function, `Class.member`, a call’s `()` dropped', () => {
    expect(excerptOf(named('src/send.ts', SEND_TS, 'post'), MAX)).toBe(lines(SEND, 27, 29));
    expect(excerptOf(named('src/send.ts', SEND_TS, 'send()'), MAX)).toBe(lines(SEND, 6, 11));
    expect(excerptOf(named('src/send.ts', SEND_TS, 'Outbox.drain'), MAX)).toBe(lines(SEND, 16, 24));
    expect(excerptOf(named('src/send.ts', SEND_TS, 'Outbox'), MAX)).toBe(lines(SEND, 13, 25));
  });

  it('a match no declaration holds reads as a cited line: its enclosing declaration, else the lines around', () => {
    // A test title found on line 9: the `it` that declares it.
    expect(excerptOf(file('test/send.spec.ts', SPEC_TS, { how: 'test', line: 9 }), MAX)).toBe(
      lines(SPEC, 9, 11),
    );
    // A one-line top-level const: the lines around it.
    expect(excerptOf(file('src/send.ts', SEND_TS, { how: 'symbol', line: 4 }), MAX)).toBe(
      lines(SEND, 1, 16),
    );
    // A word in markdown.
    const doc = ['# T', ...Array.from({ length: 40 }, (_, i) => `line ${String(i + 2)}`)];
    expect(excerptOf(file('docs/a.md', doc.join('\n'), { how: 'name', line: 20 }), MAX)).toBe(
      lines(doc, 8, 32),
    );
  });
});

// ── sections and the head ────────────────────────────────────────────────────

describe('a section, and a file with no place', () => {
  const DOC = [
    '# Design',
    '',
    '## Approach',
    'a',
    '',
    '### Side effects',
    'b',
    '',
    '## Risks',
    'c',
  ];

  it('a section: its heading through the line before the next heading of its level', () => {
    expect(excerptOf(inSection('docs/d.md', DOC.join('\n'), 'Approach'), MAX)).toBe(
      lines(DOC, 3, 8),
    );
    expect(excerptOf(inSection('docs/d.md', DOC.join('\n'), 'Side effects'), MAX)).toBe(
      lines(DOC, 6, 8),
    );
  });

  it('a YAML id path: the mapping’s lines', () => {
    const plan = [
      'phases:',
      '  - id: P1',
      '    steps:',
      '      - id: S5',
      '        title: x',
      '  - id: P2',
    ];
    expect(excerptOf(inSection('docs/plan.yaml', plan.join('\n'), 'P1.S5'), MAX)).toBe(
      lines(plan, 4, 5),
    );
  });

  it('no place: the file’s head', () => {
    const long = Array.from({ length: 100 }, (_, i) => `line ${String(i + 1)}`);
    expect(excerptOf(file('notes.txt', long.join('\n')), MAX)).toBe(
      lines(long, 1, EXCERPT_HEAD_LINES),
    );
  });

  it('a file found without its content: nothing to cut', () => {
    expect(excerptOf(file('src/change.ts'), MAX)).toBeNull();
    expect(
      excerptOf(file('src/change.ts', undefined, { how: 'line', line: 1, lineEnd: 1 }), MAX),
    ).toBeNull();
  });
});

describe('lines are `splitLines`’', () => {
  it('D4: a trailing newline adds no line — `a\\nb\\n` has two, and no empty third', () => {
    expect(excerptOf(file('notes.txt', 'a\nb\n'), MAX)).toBe('a\nb');
    expect(excerptOf(atLine('notes.txt', 'a\nb\n', 2), MAX)).toBe('a\nb');
    expect(excerptOf(atLine('notes.txt', 'a\nb\n', 3), MAX)).toBeNull();
  });

  it('CRLF reads like LF: no `\\r` in any excerpt', () => {
    const crlf = `${SEND.join('\r\n')}\r\n`;
    expect(excerptOf(atLine('src/send.ts', crlf, 9), MAX)).toBe(lines(SEND, 6, 11));
    const md = '# T\r\n\r\n## Install\r\nnpm i\r\n\r\n## Use\r\nrun\r\n';
    expect(excerptOf(inSection('docs/x.md', md, 'Install'), MAX)).toBe('## Install\nnpm i\n');
    expect(excerptOf(file('docs/x.md', md), MAX)).not.toContain('\r');
  });
});

// ── a directory ──────────────────────────────────────────────────────────────

// A directory found, with its entries when known.
function directory(entries?: readonly string[], total?: number): Found {
  return {
    found: true,
    kind: 'directory',
    path: 'src/feature',
    via: 'contents',
    ...(entries === undefined ? {} : { entries }),
    ...(total === undefined ? {} : { total }),
  };
}

describe('a directory', () => {
  it('its entries, one a line', () => {
    expect(excerptOf(directory(['a.ts', 'b.ts', 'sub/']), MAX)).toBe('a.ts\nb.ts\nsub/');
  });

  it('past the shown count, how many more — of all it has when the entries were capped', () => {
    const many = Array.from({ length: 70 }, (_, i) => `f${String(i)}.ts`);
    const excerpt = excerptOf(directory(many), MAX)?.split('\n') ?? [];
    expect(excerpt).toHaveLength(DIRECTORY_ENTRIES_SHOWN + 1);
    expect(excerpt.at(-1)).toBe('… and 10 more');
    const capped = Array.from({ length: 200 }, (_, i) => `f${String(i)}.ts`);
    expect(excerptOf(directory(capped, 250), MAX)?.split('\n').at(-1)).toBe('… and 190 more');
  });

  it('an empty directory is empty; one whose entries are not known has nothing to cut', () => {
    expect(excerptOf(directory([]), MAX)).toBe('');
    expect(excerptOf(directory(), MAX)).toBeNull();
  });

  it('within the bound', () => {
    const long = Array.from({ length: 60 }, (_, i) => `${'x'.repeat(200)}${String(i)}`);
    const excerpt = excerptOf(directory(long), 1000) ?? '';
    expect(excerpt.length).toBe(1000);
    expect(excerpt.endsWith('…')).toBe(true);
  });
});

// ── over the bound ───────────────────────────────────────────────────────────

describe('over the bound', () => {
  const BIG = [
    'export function big(): number {',
    ...Array.from(
      { length: 400 },
      (_, i) => `  const v${String(i + 2)} = ${String(i)}; // pad pad`,
    ),
    '  return 0;',
    '}',
  ];
  const BIG_TS = BIG.join('\n');

  it('a declaration: a window centred on the cited line, under a header naming it', () => {
    const excerpt = excerptOf(atLine('src/big.ts', BIG_TS, 200), MAX) ?? '';
    expect(excerpt.length).toBeLessThanOrEqual(MAX);
    const [header, ...body] = excerpt.split('\n');
    const shown = /lines (\d+)–(\d+) shown/u.exec(header ?? '');
    expect(header).toMatch(
      /^\/\/ … function big, lines 1–403 of the file: lines \d+–\d+ shown …$/u,
    );
    const from = Number(shown?.[1]);
    const to = Number(shown?.[2]);
    expect(from).toBeLessThan(200);
    expect(to).toBeGreaterThan(200);
    expect(Math.abs(200 - from - (to - 200))).toBeLessThanOrEqual(1);
    expect(body).toStrictEqual(BIG.slice(from - 1, to));
  });

  it('a named declaration: a window from its head', () => {
    const excerpt = excerptOf(named('src/big.ts', BIG_TS, 'big'), MAX) ?? '';
    expect(excerpt.length).toBeLessThanOrEqual(MAX);
    expect(excerpt.split('\n')[1]).toBe(BIG[0]);
  });

  it('a section or a line window: within the bound, the cut marked', () => {
    const section = excerptOf(inSection('a.md', `## S\n${'x'.repeat(20_000)}`, 'S'), MAX) ?? '';
    expect(section.length).toBe(MAX);
    expect(section.endsWith('…')).toBe(true);
    const window = excerptOf(atLine('a.txt', 'y'.repeat(20_000), 1), MAX) ?? '';
    expect(window.length).toBe(MAX);
    expect(window.endsWith('…')).toBe(true);
  });
});

// ── several founds ───────────────────────────────────────────────────────────

describe('joinedExcerptOf', () => {
  it('one found reads exactly as `excerptOf`', () => {
    const one = atLine('src/send.ts', SEND_TS, 9);
    expect(joinedExcerptOf([one], MAX)).toBe(excerptOf(one, MAX));
  });

  it('several: each under a line naming its file, in order', () => {
    expect(
      joinedExcerptOf(
        [atLine('src/send.ts', SEND_TS, 9), atLine('test/send.spec.ts', SPEC_TS, 5)],
        MAX,
      ),
    ).toBe(
      [
        '── src/send.ts (1 of 2) ──',
        lines(SEND, 6, 11),
        '',
        '── test/send.spec.ts (2 of 2) ──',
        lines(SPEC, 4, 7),
      ].join('\n'),
    );
  });

  it('one with nothing to cut, or none at all: nothing — an answer is not judged on part of it', () => {
    expect(
      joinedExcerptOf([atLine('src/send.ts', SEND_TS, 9), file('src/gone.ts')], MAX),
    ).toBeNull();
    expect(
      joinedExcerptOf([atLine('src/send.ts', SEND_TS, 9), atLine('src/send.ts', SEND_TS, 99)], MAX),
    ).toBeNull();
    expect(joinedExcerptOf([], MAX)).toBeNull();
  });

  it('over the bound together: each gets its share, the whole within the bound', () => {
    const founds = ['a', 'b', 'c'].map((letter) =>
      inSection(`${letter}.md`, `## S\n${letter.repeat(9000)}`, 'S'),
    );
    const joined = joinedExcerptOf(founds, MAX);
    expect(joined?.length).toBeLessThanOrEqual(MAX);
    expect(joined).toContain('── c.md (3 of 3) ──\n## S\nccc');
  });
});
