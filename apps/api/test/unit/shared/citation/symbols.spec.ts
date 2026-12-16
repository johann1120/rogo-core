// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the fixtures are source text holding `${…}`
// findSymbol (_plans/one-citation-reader-and-shared-helpers.md, 3.5): the one lookup of a cited
// symbol for the design gate and the judge. The design gate's regressions (prepare-gate.spec.ts,
// `symbolOccurs`: the dotted event, the comment-only mention, `Class#method`), D15 — the gate and
// the judge disagreeing on `AcpSession#close` and `harness.run.error` — the comment lines of each
// language, and markdown headings and bullets, which the old comment rule dropped.

import { describe, expect, it } from 'vitest';

import { findSymbol } from '../../../../src/shared/core/domain/citation/symbols.js';

const ACP_SESSION = [
  'import { Base } from "./base.js";', // 1
  '', // 2
  '// One ACP session.', // 3
  'export class AcpSession extends Base {', // 4
  '  // Ends the session.', // 5
  '  close(): void {', // 6
  '    this.ended = true;', // 7
  '  }', // 8
  '}', // 9
].join('\n');

describe('findSymbol — TypeScript and JavaScript, read from the tree', () => {
  it('finds a dotted event in a string literal, a whole word only (prepare-gate.spec.ts:108)', () => {
    expect(
      findSymbol('src/x.ts', "log.error({}, 'harness.run.error');", 'harness.run.error'),
    ).toEqual({ line: 1, match: 'literal' });
    expect(
      findSymbol('src/x.ts', "count('harness.run.errorCount');", 'harness.run.error'),
    ).toBeNull();
  });

  it('finds a reference spelled exactly so, never a longer name', () => {
    expect(findSymbol('src/x.ts', 'runHeadlessly();', 'runHeadless')).toBeNull();
    expect(findSymbol('src/x.ts', '  runHeadless();', 'runHeadless')).toEqual({
      line: 1,
      match: 'reference',
    });
    expect(findSymbol('src/x.ts', 'harness.run.error(1);', 'harness.run.error')).toEqual({
      line: 1,
      match: 'reference',
    });
  });

  it('D15: `AcpSession#close`, `AcpSession.close` and `close()` are the method, from its comment', () => {
    const method = { startLine: 5, endLine: 8, label: 'method close' };
    for (const symbol of ['AcpSession#close', 'AcpSession.close', 'AcpSession.close()', 'close']) {
      expect(findSymbol('src/acp.ts', ACP_SESSION, symbol), symbol).toEqual({
        line: 5,
        declaration: method,
        match: 'declaration',
      });
    }
    expect(findSymbol('src/acp.ts', ACP_SESSION, 'AcpSession')).toEqual({
      line: 3,
      declaration: { startLine: 3, endLine: 9, label: 'class AcpSession' },
      match: 'declaration',
    });
    expect(findSymbol('src/acp.ts', ACP_SESSION, 'AcpSession#open')).toBeNull();
  });

  it('reads a symbol written as a call, arguments and all, as its callee', () => {
    const content = [
      'export async function runHeadless(ctx: Ctx): Promise<void> {}', // 1
      '', // 2
      'export class Foo {', // 3
      '  bar(a: number, b: number): number {', // 4
      '    return a + b;', // 5
      '  }', // 6
      '}', // 7
    ].join('\n');
    expect(findSymbol('src/run.ts', content, 'runHeadless(ctx)')).toEqual({
      line: 1,
      declaration: { startLine: 1, endLine: 1, label: 'function runHeadless' },
      match: 'declaration',
    });
    const bar = {
      line: 4,
      declaration: { startLine: 4, endLine: 6, label: 'method bar' },
      match: 'declaration',
    };
    for (const symbol of ['Foo.bar(a, b)', 'Foo#bar()', 'Foo.bar(f(a), [b])', 'Foo.bar ()']) {
      expect(findSymbol('src/run.ts', content, symbol), symbol).toEqual(bar);
    }
    expect(findSymbol('src/run.ts', content, 'Foo.baz(a, b)')).toBeNull();
    expect(findSymbol('docs/a.md', 'Call `runHeadless` once.\n', 'runHeadless(ctx)')).toEqual({
      line: 1,
      match: 'word',
    });
  });

  it('D15: `Class.member` of another class is not that member', () => {
    const other = 'export class Other {\n  close(): void {}\n}\n';
    expect(findSymbol('src/other.ts', other, 'AcpSession.close')).toBeNull();
  });

  it('D15: `harness.run.error` only in a comment is refused — a line, a block, a doc comment', () => {
    const commented = [
      '// emits harness.run.error on a failed run',
      '/* harness.run.error */',
      '/**',
      ' * Logs `harness.run.error` and AcpSession#close.',
      ' */',
      'export function run(): void {',
      "  log.error({}, 'harness.run.failed'); // not harness.run.error",
      '}',
    ].join('\n');
    expect(findSymbol('src/run.ts', commented, 'harness.run.error')).toBeNull();
    expect(findSymbol('src/run.ts', commented, 'AcpSession#close')).toBeNull();
  });

  it('places a literal or a reference in the declaration around it', () => {
    const content = [
      'export function fail(): void {', // 1
      '  const event = `harness.run.error`;', // 2
      '  log.error({ event }, `${event}: ${String(1)}`);', // 3
      '}', // 4
    ].join('\n');
    expect(findSymbol('src/fail.ts', content, 'harness.run.error')).toEqual({
      line: 2,
      declaration: { startLine: 1, endLine: 4, label: 'function fail' },
      match: 'literal',
    });
    expect(
      findSymbol('src/fail.ts', 'log(`harness.run.error: ${x}`);', 'harness.run.error'),
    ).toEqual({
      line: 1,
      match: 'literal',
    });
  });

  it('takes a literal before a reference, and an import only when nothing else holds the name', () => {
    const content = [
      "import { runHeadless } from './run.js';", // 1
      '', // 2
      'export function go(): unknown {', // 3
      '  return runHeadless();', // 4
      '}', // 5
      "const NAME = 'runHeadless';", // 6
    ].join('\n');
    expect(findSymbol('src/go.ts', content, 'runHeadless')).toEqual({ line: 6, match: 'literal' });
    const onlyUsed = content.split('\n').slice(0, 5).join('\n');
    expect(findSymbol('src/go.ts', onlyUsed, 'runHeadless')).toEqual({
      line: 4,
      declaration: { startLine: 3, endLine: 5, label: 'function go' },
      match: 'reference',
    });
    expect(findSymbol('src/go.ts', content.split('\n')[0] ?? '', 'runHeadless')).toEqual({
      line: 1,
      match: 'reference',
    });
  });

  it('`Class#member` with no declaration: each part on its own, the place the member', () => {
    const content = [
      'export class AcpSession extends Base {}', // 1
      '', // 2
      'export function end(session: AcpSession): void {', // 3
      '  session.close();', // 4
      '}', // 5
    ].join('\n');
    expect(findSymbol('src/end.ts', content, 'AcpSession#close')).toEqual({
      line: 4,
      declaration: { startLine: 3, endLine: 5, label: 'function end' },
      match: 'reference',
    });
    expect(findSymbol('src/end.ts', content, 'AcpSession#open')).toBeNull();
    expect(findSymbol('src/end.ts', content, 'Session#close')).toBeNull();
  });

  it('reads JavaScript and JSX alike', () => {
    expect(
      findSymbol('scripts/a.mjs', "export const run = () => emit('cr.started');", 'run'),
    ).toEqual({
      line: 1,
      declaration: { startLine: 1, endLine: 1, label: 'const run' },
      match: 'declaration',
    });
    expect(findSymbol('web/a.tsx', 'export const A = <p>cr.started</p>;', 'cr.started')).toEqual({
      line: 1,
      match: 'literal',
    });
  });

  it('answers from the content it is given, not a parse kept for the path', () => {
    expect(findSymbol('src/kept.ts', 'export function a(): void {}', 'a')).not.toBeNull();
    for (let index = 0; index < 20; index += 1) findSymbol(`src/f${String(index)}.ts`, 'x;', 'x');
    expect(findSymbol('src/kept.ts', '// a', 'a')).toBeNull();
    expect(findSymbol('src/kept.ts', 'export function a(): void {}', 'a')).not.toBeNull();
  });

  it('a name that is not there, or nothing, is null', () => {
    expect(findSymbol('src/x.ts', 'export const a = 1;', 'b')).toBeNull();
    expect(findSymbol('src/x.ts', 'export const a = 1;', '  ')).toBeNull();
  });
});

describe('findSymbol — any other file, a word search off its comment lines', () => {
  it('refuses a mention only on a comment line of the language (prepare-gate.spec.ts:100)', () => {
    const cases: readonly (readonly [string, string])[] = [
      ['main.go', '// x'],
      ['site.css', '  /* x'],
      ['Main.java', ' * x'],
      ['tool.py', '# x'],
      ['run.sh', '# x'],
      ['config.yaml', '# x'],
      ['pyproject.toml', '# x'],
      ['Dockerfile', '# x'],
      ['.env.example', '# x'],
      ['schema.sql', '-- x'],
      ['init.lua', '-- x'],
      ['page.html', '<!-- x -->'],
      ['README.md', '<!-- x -->'],
    ];
    for (const [path, line] of cases) {
      expect(findSymbol(path, `${line}\n`, 'x'), path).toBeNull();
    }
  });

  it('counts a code line with a trailing comment, as the code line does', () => {
    expect(findSymbol('tool.py', "log('x')  # x\n", 'x')).toEqual({ line: 1, match: 'word' });
    expect(findSymbol('main.go', 'log("y")\nlog("x") // x\n', 'x')).toEqual({
      line: 2,
      match: 'word',
    });
  });

  it('matches `Foo::bar` literally (prepare-gate.spec.ts:117)', () => {
    expect(findSymbol('src/lib.rs', 'impl Foo { fn bar() {} }\nFoo::bar();', 'Foo::bar')).toEqual({
      line: 2,
      match: 'word',
    });
  });

  it('keeps markdown headings and bullets, which are text, not comments', () => {
    const doc = ['# harness.run.error', '', '* AcpSession', '- `runHeadless`'].join('\n');
    expect(findSymbol('docs/a.md', doc, 'harness.run.error')).toEqual({ line: 1, match: 'word' });
    expect(findSymbol('docs/a.md', doc, 'AcpSession')).toEqual({ line: 3, match: 'word' });
    expect(findSymbol('docs/a.md', doc, 'runHeadless')).toEqual({ line: 4, match: 'word' });
    expect(findSymbol('notes.txt', '# x\n* y\n', 'y')).toEqual({ line: 2, match: 'word' });
    expect(findSymbol('README.md', '--no-check skips the gate\n', '--no-check')).toEqual({
      line: 1,
      match: 'word',
    });
  });

  it('`Class#member` outside a script: each part on its own line, the place the member', () => {
    const doc = '## AcpSession\n\nIts `close` ends it.\n';
    expect(findSymbol('docs/a.md', doc, 'AcpSession#close')).toEqual({ line: 3, match: 'word' });
    expect(findSymbol('docs/a.md', doc, 'AcpSession#open')).toBeNull();
  });

  it('a whole word only', () => {
    expect(findSymbol('docs/a.md', 'harness.run.errorCount\n', 'harness.run.error')).toBeNull();
    expect(findSymbol('docs/a.md', 'runHeadlessly\n', 'runHeadless')).toBeNull();
  });
});
