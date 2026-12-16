// The deterministic claim checks (verified-review-cycle 2.1): per kind, a claim that holds, one that
// is refuted with the evidence a refusal quotes, and one the check cannot settle — on small inline
// fixtures; a failed read passed through as `unreadable`, a malformed claim as `malformed`. Then the
// review bench's labelled claims (`test/fixtures/review-bench/claims/*.json`), each checked against
// its design's base SHA read with `git show`: no claim labelled true is refuted, and the false ones
// are counted, refuted against undeterminable, per kind.

// Its real-process cases are `claim-checks.process.spec.ts`, in the `real` project (_plans/fake-only-build-gate.md).

import { describe, expect, it } from 'vitest';

import {
  type AreaFact,
  type ClaimCheck,
  type ClaimFileRead,
  type ClaimInputs,
  type ClaimToCheck,
  checkArea,
  checkClaim,
  checkCommand,
  checkDocFact,
  checkExists,
  checkFields,
  checkOrder,
  checkSetting,
  checkShellFlag,
  type PackageScriptsFact,
  type SettingFact,
  settingDefaultIn,
} from '../../../../src/shared/core/domain/citation/claim-checks.js';
import { scriptEntryOf } from '../../../../src/shared/core/domain/citation/script-entry.js';

function claim(
  kind: string,
  subject: { path: string; symbol?: string },
  expected: unknown,
  locators: string[] = [],
): ClaimToCheck {
  return { kind, subject, expected, locators };
}

function files(entries: Record<string, string | ClaimFileRead>): ClaimInputs {
  return {
    files: new Map(
      Object.entries(entries).map(([p, v]) => [
        p,
        typeof v === 'string' ? { read: 'ok', content: v } : v,
      ]),
    ),
  };
}

function outcomeOf(check: ClaimCheck): string {
  return check.outcome === 'undeterminable' ? `undeterminable:${check.why}` : check.outcome;
}

// ── exists ───────────────────────────────────────────────────────────────────

const RUNNER = 'src/runner.ts';
const RUNNER_TEXT = [
  "import { stamp } from './stamp.js';", // 1
  '', // 2
  'interface ModelRequest {', // 3
  '  startedAt: string;', // 4
  '}', // 5
  '', // 6
  'export class Runner {', // 7
  '  private finished = false;', // 8
  '  run(): void {', // 9
  '    const conversationId = stamp();', // 10
  "    this.logger.info({ conversationId }, 'harness.run.end');", // 11
  '    void this.entry.recorder?.finish(conversationId);', // 12
  "    // logs 'harness.run.ghost' one day", // 13
  "    const label = 'agent.session.end.failed';", // 14
  '  }', // 15
  '}', // 16
].join('\n');

describe('checkExists', () => {
  const inputs = files({ [RUNNER]: RUNNER_TEXT });
  const exists = (symbol?: string, expected: unknown = true): ClaimCheck =>
    checkExists(
      claim('exists', symbol === undefined ? { path: RUNNER } : { path: RUNNER, symbol }, expected),
      inputs,
    );

  it('holds for a declaration — a class, a local const, a class property, an interface member', () => {
    expect(exists('Runner')).toMatchObject({ outcome: 'holds', evidence: { line: 7 } });
    expect(exists('conversationId')).toMatchObject({ outcome: 'holds', evidence: { line: 10 } });
    expect(exists('finished')).toMatchObject({ outcome: 'holds', evidence: { line: 8 } });
    expect(exists('ModelRequest.startedAt')).toMatchObject({
      outcome: 'holds',
      evidence: { line: 4 },
    });
  });

  it('holds for an emission: the event a log call takes as an argument', () => {
    expect(exists('harness.run.end')).toEqual({
      outcome: 'holds',
      evidence: {
        path: RUNNER,
        line: 11,
        read: "this.logger.info({ conversationId }, 'harness.run.end');",
        found: '`harness.run.end` is emitted',
      },
    });
  });

  it('leaves a mere reference or a literal that is no emission undeterminable, never holding', () => {
    expect(outcomeOf(exists('stamp'))).toBe('undeterminable:not_declared_here');
    expect(outcomeOf(exists('recorder?.finish'))).toBe('undeterminable:not_declared_here');
    // In a string, but not one a log call takes.
    expect(outcomeOf(exists('agent.session.end.failed'))).toBe('undeterminable:not_declared_here');
  });

  it('refutes a name found nowhere outside comments, quoting what was looked for', () => {
    expect(exists('harness.run.ghost')).toEqual({
      outcome: 'refuted',
      evidence: { path: RUNNER, found: `no \`harness.run.ghost\` in ${RUNNER} outside comments` },
    });
    // A longer event's name holds it as a word (`findSymbol`): a mention, never a refutation.
    expect(outcomeOf(exists('agent.session.end'))).toBe('undeterminable:not_declared_here');
  });

  it('expected false: holds when nothing declares or emits it, refuted when something does', () => {
    expect(exists('harness.run.ghost', false).outcome).toBe('holds');
    expect(exists('stamp', false).outcome).toBe('holds');
    expect(exists('harness.run.end', false)).toMatchObject({
      outcome: 'refuted',
      evidence: { line: 11, found: '`harness.run.end` is emitted' },
    });
  });

  it('with no symbol, is about the file: there holds, absent refutes', () => {
    expect(exists().outcome).toBe('holds');
    expect(
      checkExists(
        claim('exists', { path: 'src/gone.ts' }, true),
        files({ 'src/gone.ts': { read: 'absent' } }),
      ),
    ).toEqual({
      outcome: 'refuted',
      evidence: { path: 'src/gone.ts', found: 'no file at this path' },
    });
    expect(
      checkExists(
        claim('exists', { path: 'src/gone.ts', symbol: 'x' }, false),
        files({ 'src/gone.ts': { read: 'absent' } }),
      ).outcome,
    ).toBe('holds');
  });

  it('a test title is a declaration in a spec file', () => {
    const spec = "describe('runner', () => {\n  it('stops on the third turn', () => {});\n});\n";
    expect(
      checkExists(
        claim('exists', { path: 'test/runner.spec.ts', symbol: 'stops on the third turn' }, true),
        files({ 'test/runner.spec.ts': spec }),
      ),
    ).toMatchObject({ outcome: 'holds', evidence: { line: 2 } });
  });

  it('a Prisma model, a field, and Model.field are declarations; another model’s field is not', () => {
    const schema = [
      'model ModelRequest {', // 1
      '  id        String   @id', // 2
      '  startedAt DateTime', // 3
      '  @@map("model_requests")', // 4
      '}', // 5
      '// model Ghost {', // 6
      'model ModelUse {', // 7
      '  costUsd Decimal?', // 8
      '}', // 9
    ].join('\n');
    const at = (symbol: string): ClaimCheck =>
      checkExists(
        claim('exists', { path: 'prisma/schema.prisma', symbol }, true),
        files({ 'prisma/schema.prisma': schema }),
      );
    expect(at('ModelUse')).toMatchObject({ outcome: 'holds', evidence: { line: 7 } });
    expect(at('costUsd')).toMatchObject({ outcome: 'holds', evidence: { line: 8 } });
    expect(at('ModelRequest.startedAt')).toMatchObject({ outcome: 'holds', evidence: { line: 3 } });
    expect(at('ModelUse.startedAt').outcome).toBe('refuted');
    expect(at('Ghost').outcome).toBe('refuted');
  });

  it('a failed read is unreadable, a read not passed in or a bad expected is undeterminable', () => {
    expect(
      checkExists(
        claim('exists', { path: 'big.ts', symbol: 'x' }, true),
        files({ 'big.ts': { read: 'oversized' } }),
      ),
    ).toEqual({ outcome: 'unreadable', path: 'big.ts', why: 'oversized' });
    expect(
      outcomeOf(checkExists(claim('exists', { path: 'other.ts', symbol: 'x' }, true), inputs)),
    ).toBe('undeterminable:missing_input');
    expect(outcomeOf(exists('Runner', 'yes'))).toBe('undeterminable:malformed');
    expect(
      outcomeOf(checkExists(claim('exists', { path: '../out.ts', symbol: 'x' }, true), inputs)),
    ).toBe('undeterminable:malformed');
  });
});

// ── fields ───────────────────────────────────────────────────────────────────

const SESSION = 'src/session.ts';
const SESSION_TEXT = [
  'const BASE = { stack: "rogo" };', // 1
  'export class Session {', // 2
  '  boot(error: unknown): void {', // 3
  "    this.logger.error({ err: error, ...this.logFields() }, 'session.boot_failed');", // 4
  '  }', // 5
  '  prompt(fields: object): void {', // 6
  "    this.logger.error({ err: 1, ...fields }, 'session.prompt_failed');", // 7
  "    this.logger.info({ ...BASE, at: 1 }, 'session.base');", // 8
  "    this.logger.info(startFields(), 'session.start');", // 9
  '  }', // 10
  '  private logFields(): Record<string, unknown> {', // 11
  '    return {', // 12
  '      harness: this.id,', // 13
  '      model: this.model,', // 14
  '      ...(this.ticketId !== undefined && { ticketId: this.ticketId }),', // 15
  '    };', // 16
  '  }', // 17
  '}', // 18
].join('\n');

describe('checkFields', () => {
  const inputs = files({ [SESSION]: SESSION_TEXT });
  const fields = (symbol: string, expected: unknown): ClaimCheck =>
    checkFields(claim('fields', { path: SESSION, symbol }, expected), inputs);

  it('holds when the keys, a spread resolved one level, are the stated set — a conditional key may be stated', () => {
    expect(fields('session.boot_failed', ['err', 'harness', 'model', 'ticketId'])).toMatchObject({
      outcome: 'holds',
      evidence: { line: 4 },
    });
    expect(fields('session.boot_failed', ['err', 'harness', 'model']).outcome).toBe('holds');
    expect(fields('session.base', ['stack', 'at']).outcome).toBe('holds');
  });

  it('refutes a stated set that leaves out a key found, or names one that is not there', () => {
    expect(fields('session.boot_failed', ['err'])).toEqual({
      outcome: 'refuted',
      evidence: {
        path: SESSION,
        line: 4,
        read: "this.logger.error({ err: error, ...this.logFields() }, 'session.boot_failed')",
        found: 'keys err, harness, model and ticketId (when set); not stated: harness and model',
      },
    });
    expect(fields('session.boot_failed', ['err', 'harness', 'model', 'reason'])).toMatchObject({
      outcome: 'refuted',
      evidence: { found: expect.stringContaining('stated but not there: reason') },
    });
  });

  it('an unresolved spread: a key found and not stated still refutes; a stated key not found is undeterminable', () => {
    // `...fields` is a parameter: it may add anything.
    expect(fields('session.prompt_failed', ['fields']).outcome).toBe('refuted');
    expect(outcomeOf(fields('session.prompt_failed', ['err', 'model']))).toBe(
      'undeterminable:unresolved_spread',
    );
    expect(outcomeOf(fields('session.prompt_failed', ['err']))).toBe(
      'undeterminable:unresolved_spread',
    );
  });

  it("reads a named object's keys when no log call emits the symbol: a const, or what a function returns", () => {
    // The stated keys are there; a key there and not stated does not refute a named object.
    expect(fields('logFields', ['harness'])).toMatchObject({
      outcome: 'holds',
      evidence: { line: 11, found: '`logFields` has keys harness, model and ticketId (when set)' },
    });
    expect(fields('BASE', ['stack']).outcome).toBe('holds');
    expect(fields('BASE', ['stack', 'at']).outcome).toBe('holds');
    expect(fields('BASE', ['stack', 'host'])).toEqual({
      outcome: 'refuted',
      evidence: {
        path: SESSION,
        line: 1,
        read: 'const BASE = { stack: "rogo" };',
        found: '`BASE` has keys stack; stated but not there: host',
      },
    });
    // A stated key the object lacks, carried beside it wherever it is spread: the claim is about
    // what spreads it.
    expect(fields('logFields', ['err', 'harness', 'model']).outcome).toBe('holds');
    expect(fields('logFields', ['reason']).outcome).toBe('refuted');
  });

  it('is undeterminable when no log call emits the event and nothing names an object, or its fields are no object literal', () => {
    expect(outcomeOf(fields('boot', ['harness']))).toBe('undeterminable:no_log_call');
    expect(outcomeOf(fields('session.start', ['a']))).toBe('undeterminable:not_an_object_literal');
    expect(outcomeOf(fields('session.base', []))).toBe('undeterminable:malformed');
    expect(
      outcomeOf(
        checkFields(
          claim('fields', { path: 'deploy.sh', symbol: 'x' }, ['a']),
          files({ 'deploy.sh': 'echo' }),
        ),
      ),
    ).toBe('undeterminable:no_log_call');
  });

  it('two calls of one event that disagree are undeterminable', () => {
    const text = "log.info({ a: 1 }, 'ev');\nlog.info({ a: 1, b: 2 }, 'ev');\n";
    const check = checkFields(
      claim('fields', { path: 'x.ts', symbol: 'ev' }, ['a']),
      files({ 'x.ts': text }),
    );
    expect(outcomeOf(check)).toBe('undeterminable:sites_disagree');
  });
});

// ── doc_fact ─────────────────────────────────────────────────────────────────

const DOC = '_docs/deploy.md';
const DOC_TEXT = [
  '# Deploy', // 1
  '', // 2
  '## A failed migration', // 3
  '', // 4
  'A migration that fails is recorded as failed in `_prisma_migrations`, and from then on', // 5
  'every `prisma migrate deploy` refuses with **P3009**.', // 6
  '', // 7
  '## Retention', // 8
  '', // 9
  '| Loki (`LOKI_RETENTION_PERIOD`) | 30 days | 72 h |', // 10
].join('\n');

describe('checkDocFact', () => {
  const inputs = files({ [DOC]: DOC_TEXT });
  const fact = (expected: unknown, symbol?: string, locators: string[] = []): ClaimCheck =>
    checkDocFact(
      claim(
        'doc_fact',
        symbol === undefined ? { path: DOC } : { path: DOC, symbol },
        expected,
        locators,
      ),
      inputs,
    );

  it('holds for the quote in the named section, whitespace collapsed across lines', () => {
    expect(
      fact(
        'recorded as failed in `_prisma_migrations`, and from then on every `prisma migrate deploy` refuses',
        'A failed migration',
      ),
    ).toMatchObject({ outcome: 'holds', evidence: { line: 3 } });
    // Markdown's emphasis and code marks may be left out of the quote.
    expect(fact('refuses with P3009', 'A failed migration').outcome).toBe('holds');
  });

  it('holds at a cited line of the subject, and in the whole file when nothing narrows it', () => {
    expect(
      fact('| Loki (`LOKI_RETENTION_PERIOD`) | 30 days | 72 h |', undefined, [`${DOC}:10`]),
    ).toMatchObject({
      outcome: 'holds',
      evidence: { line: 10 },
    });
    expect(fact('30 days | 72 h', 'LOKI_RETENTION_PERIOD')).toMatchObject({
      outcome: 'holds',
      evidence: { line: 10 },
    });
  });

  it('refutes with the text actually at the place', () => {
    expect(fact('the next container start runs it again', 'A failed migration')).toMatchObject({
      outcome: 'refuted',
      evidence: {
        path: DOC,
        line: 3,
        read: expect.stringContaining('refuses with **P3009**'),
        found: 'the quote is not in "A failed migration"',
      },
    });
    expect(fact('7 days', undefined, [`${DOC}:10`])).toMatchObject({
      outcome: 'refuted',
      evidence: {
        line: 10,
        read: '| Loki (`LOKI_RETENTION_PERIOD`) | 30 days | 72 h |',
        found: 'the quote is not at the cited line',
      },
    });
    expect(fact('90 days', 'LOKI_RETENTION_PERIOD')).toMatchObject({
      outcome: 'refuted',
      evidence: { line: 10 },
    });
    expect(fact('nowhere at all')).toEqual({
      outcome: 'refuted',
      evidence: { path: DOC, found: `the text is nowhere in ${DOC}` },
    });
  });

  it('an ambiguous section or a malformed quote is undeterminable; an absent document refutes', () => {
    const twice = '## Notes\n\none\n\n## Notes\n\ntwo\n';
    expect(
      outcomeOf(
        checkDocFact(
          claim('doc_fact', { path: 'a.md', symbol: 'Notes' }, 'one'),
          files({ 'a.md': twice }),
        ),
      ),
    ).toBe('undeterminable:ambiguous');
    expect(outcomeOf(fact(''))).toBe('undeterminable:malformed');
    expect(
      checkDocFact(
        claim('doc_fact', { path: 'gone.md' }, 'x'),
        files({ 'gone.md': { read: 'absent' } }),
      ).outcome,
    ).toBe('refuted');
  });
});

// ── setting ──────────────────────────────────────────────────────────────────

const REGISTRY = 'src/settings/workflow.ts';
const REGISTRY_TEXT = [
  'export const ATTEMPTS = defineSetting({', // 1
  "  key: 'workflow.agentStep.maximumAttempts',", // 2
  '  default: 1,', // 3
  '});', // 4
  'export const TIMEOUT = defineSetting({', // 5
  "  key: 'workflow.agentStep.startToCloseTimeoutMs',", // 6
  '  default: 7_200_000,', // 7
  '});', // 8
  'export const DYNAMIC = defineSetting({', // 9
  "  key: 'workflow.dynamic',", // 10
  '  default: computeIt(),', // 11
  '});', // 12
].join('\n');

describe('checkSetting and settingDefaultIn', () => {
  const settings = new Map<string, SettingFact>(
    [
      'workflow.agentStep.maximumAttempts',
      'workflow.agentStep.startToCloseTimeoutMs',
      'workflow.dynamic',
      'workflow.missing',
    ].map((key) => [key, settingDefaultIn(REGISTRY, REGISTRY_TEXT, key)]),
  );
  const setting = (key: string, expected: unknown): ClaimCheck =>
    checkSetting(claim('setting', { path: REGISTRY, symbol: key }, expected), { settings });

  it('reads a literal default from the worktree text, and says when it cannot', () => {
    expect(settings.get('workflow.agentStep.startToCloseTimeoutMs')).toEqual({
      key: 'workflow.agentStep.startToCloseTimeoutMs',
      default: 7_200_000,
      at: { path: REGISTRY, line: 7, text: 'default: 7_200_000,' },
    });
    expect(settings.get('workflow.dynamic')).toBe('unknown');
    expect(settings.get('workflow.missing')).toEqual({
      key: 'workflow.missing',
      declared: false,
      searched: REGISTRY,
    });
  });

  it('holds for the declared default, also written as text', () => {
    expect(setting('workflow.agentStep.maximumAttempts', 1).outcome).toBe('holds');
    expect(setting('workflow.agentStep.startToCloseTimeoutMs', '7_200_000').outcome).toBe('holds');
  });

  it('refutes another value with the declaration read, and a key the registry does not declare', () => {
    expect(setting('workflow.agentStep.maximumAttempts', '>1')).toEqual({
      outcome: 'refuted',
      evidence: { path: REGISTRY, line: 3, read: 'default: 1,', found: 'default 1' },
    });
    expect(setting('workflow.missing', 3)).toEqual({
      outcome: 'refuted',
      evidence: { path: REGISTRY, found: 'no setting `workflow.missing` is declared' },
    });
  });

  it('an unknown fact, a fact not passed, or a claim with no key is undeterminable', () => {
    expect(outcomeOf(setting('workflow.dynamic', 1))).toBe('undeterminable:fact_unknown');
    expect(outcomeOf(setting('workflow.other', 1))).toBe('undeterminable:missing_input');
    expect(outcomeOf(checkSetting(claim('setting', { path: REGISTRY }, 1), { settings }))).toBe(
      'undeterminable:malformed',
    );
    expect(outcomeOf(setting('workflow.agentStep.maximumAttempts', { a: 1 }))).toBe(
      'undeterminable:malformed',
    );
  });
});

// ── command ──────────────────────────────────────────────────────────────────

const SMOKE = 'apps/api/scripts/harness-smoke.ts';
const SMOKE_TEXT = [
  "import { parseArgs } from 'node:util';", // 1
  'const { values } = parseArgs({', // 2
  '  options: {', // 3
  "    harness: { type: 'string', default: 'dsh' },", // 4
  "    model: { type: 'string', short: 'm' },", // 5
  '  },', // 6
  '});', // 7
  "if (process.argv.includes('--dry-run')) process.exit(0);", // 8
  "throw new Error('--model is required');", // 9
].join('\n');

describe('checkCommand', () => {
  const packageScripts = new Map<string, PackageScriptsFact>([
    [
      'package.json',
      {
        'harness:smoke': 'pnpm --filter @rogo/api exec tsx scripts/harness-smoke.ts',
        check: 'scripts/check.sh',
      },
    ],
    ['apps/api/package.json', { typecheck: 'tsc --noEmit' }],
  ]);
  const inputs: ClaimInputs = { ...files({ [SMOKE]: SMOKE_TEXT }), packageScripts };
  const command = (expected: unknown, subject = SMOKE): ClaimCheck =>
    checkCommand(claim('command', { path: subject }, expected), inputs);

  it('holds for a script in the subject’s package or the root’s, and a flag its entry parses', () => {
    expect(command({ script: 'typecheck' })).toMatchObject({
      outcome: 'holds',
      evidence: { path: 'apps/api/package.json' },
    });
    expect(command({ script: 'harness:smoke', flag: '--model' })).toMatchObject({
      outcome: 'holds',
      evidence: { path: SMOKE, line: 5 },
    });
    expect(command({ script: 'harness:smoke', flag: '-m' }).outcome).toBe('holds');
    expect(command({ script: 'harness:smoke', flag: '--dry-run' })).toMatchObject({
      outcome: 'holds',
      evidence: { line: 8 },
    });
  });

  it('refutes a script that is not there, and a flag its parsing does not take', () => {
    expect(command({ script: 'harness:smok' })).toMatchObject({
      outcome: 'refuted',
      evidence: {
        path: 'apps/api/package.json',
        found: 'no script "harness:smok"; it has typecheck',
      },
    });
    // Prose in an error message is no flag the script parses.
    expect(command({ script: 'harness:smoke', flag: '--verbose' })).toMatchObject({
      outcome: 'refuted',
      evidence: {
        path: SMOKE,
        found: expect.stringContaining('--harness, --model, -m and --dry-run'),
      },
    });
  });

  it('a flag with a value, a script with no file of its own, an entry not passed: undeterminable', () => {
    expect(outcomeOf(command({ script: 'harness:smoke', flag: '--harness codex' }))).toBe(
      'undeterminable:value_not_checked',
    );
    expect(outcomeOf(command({ script: 'typecheck', flag: '--noEmit' }))).toBe(
      'undeterminable:needs_reading',
    );
    expect(outcomeOf(command({ script: 'check', flag: '--no-skip' }, 'package.json'))).toBe(
      'undeterminable:missing_input',
    );
    expect(outcomeOf(command({ flag: '--x' }))).toBe('undeterminable:malformed');
    expect(outcomeOf(checkCommand(claim('command', { path: SMOKE }, { script: 'x' }), {}))).toBe(
      'undeterminable:missing_input',
    );
  });
});

// verified-review-cycle 11.2: a root script that hands on to another workspace package is followed
// to that package's directory and entry file, so the flag is checked in the file that parses it.
describe('checkCommand — a script pnpm hands on to another workspace package', () => {
  const ROOT_PKG = JSON.stringify({ name: 'rogo', private: true });
  const API_PKG = JSON.stringify({
    name: '@rogo/api',
    scripts: { smoke: 'tsx scripts/harness-smoke.ts' },
  });
  const WORKSPACE = 'packages:\n  - apps/*\n  - packages/*\n';
  const workspaceFiles = {
    'pnpm-workspace.yaml': WORKSPACE,
    'package.json': ROOT_PKG,
    'apps/api/package.json': API_PKG,
    'packages/api/package.json': { read: 'absent' } as ClaimFileRead,
    [SMOKE]: SMOKE_TEXT,
  };
  const inputsFor = (rootScript: string, extra: Record<string, string | ClaimFileRead> = {}) => ({
    ...files({ ...workspaceFiles, ...extra }),
    packageScripts: new Map<string, PackageScriptsFact>([
      ['package.json', { 'harness:smoke': rootScript }],
      ['apps/api/package.json', { smoke: 'tsx scripts/harness-smoke.ts' }],
    ]),
  });
  // The claim names the root package.json, not the entry: the hand-off is what finds the file.
  const onRoot = (
    rootScript: string,
    flag: string,
    extra?: Record<string, string | ClaimFileRead>,
  ) =>
    checkCommand(
      claim('command', { path: 'package.json' }, { script: 'harness:smoke', flag }),
      inputsFor(rootScript, extra),
    );

  it('follows `pnpm --filter <name> exec tsx <file>` to the named package, through the workspace globs', () => {
    const script =
      'docker compose exec -T api pnpm --filter @rogo/api exec tsx scripts/harness-smoke.ts';
    expect(onRoot(script, '--harness')).toMatchObject({
      outcome: 'holds',
      evidence: { path: SMOKE, line: 4 },
    });
    expect(onRoot(script, '--made-up')).toMatchObject({
      outcome: 'refuted',
      evidence: { path: SMOKE, found: expect.stringContaining('--made-up is not among the flags') },
    });
  });

  it('follows `--filter=<name>`, `-F <name> <script>`, `--filter ./<dir> run <script>` and `-C <dir> …`', () => {
    for (const script of [
      'pnpm --filter=@rogo/api exec tsx scripts/harness-smoke.ts',
      'pnpm -F @rogo/api smoke',
      'pnpm --filter ./apps/api run smoke',
      'pnpm --filter {apps/api} smoke',
      'pnpm -C apps/api exec tsx scripts/harness-smoke.ts',
      'pnpm --dir apps/api smoke',
    ]) {
      expect(onRoot(script, '--model'), script).toMatchObject({
        outcome: 'holds',
        evidence: { path: SMOKE, line: 5 },
      });
    }
  });

  it('follows nothing it cannot name exactly: several packages, an unknown name, an unread workspace', () => {
    expect(outcomeOf(onRoot('pnpm --filter "@rogo/*" smoke', '--model'))).toBe(
      'undeterminable:needs_reading',
    );
    expect(outcomeOf(onRoot('pnpm -r smoke', '--model'))).toBe('undeterminable:needs_reading');
    expect(outcomeOf(onRoot('pnpm --filter @rogo/nope exec tsx scripts/x.ts', '--model'))).toBe(
      'undeterminable:missing_input',
    );
    // The workspace file not passed in: what the resolver must read, never a guessed refutation.
    const unread = checkCommand(
      claim('command', { path: 'package.json' }, { script: 'harness:smoke', flag: '--model' }),
      {
        files: new Map(),
        packageScripts: new Map<string, PackageScriptsFact>([
          [
            'package.json',
            { 'harness:smoke': 'pnpm --filter @rogo/api exec tsx scripts/harness-smoke.ts' },
          ],
        ]),
      },
    );
    expect(outcomeOf(unread)).toBe('undeterminable:missing_input');
  });

  it('scriptEntryOf asks for the files it needs, one round at a time', () => {
    const script = 'pnpm --filter @rogo/api exec tsx scripts/harness-smoke.ts';
    const empty = { files: new Map(), packageScripts: new Map() };
    expect(scriptEntryOf('package.json', script, empty)).toEqual({
      kind: 'read',
      paths: ['pnpm-workspace.yaml', 'package.json'],
    });
    const withWorkspace = {
      files:
        files({ 'pnpm-workspace.yaml': WORKSPACE, 'package.json': ROOT_PKG }).files ?? new Map(),
      packageScripts: new Map(),
    };
    expect(scriptEntryOf('package.json', script, withWorkspace)).toEqual({
      kind: 'read',
      paths: ['apps/api/package.json', 'packages/api/package.json'],
    });
    expect(
      scriptEntryOf('package.json', script, {
        files: inputsFor(script).files ?? new Map(),
        packageScripts: new Map(),
      }),
    ).toEqual({ kind: 'entry', path: SMOKE, handedOn: true });
  });
});

// ── shell_flag ───────────────────────────────────────────────────────────────

const DEPLOY = '_rogo/deploy.sh';
const DEPLOY_TEXT = [
  '#!/usr/bin/env bash', // 1
  '# docker compose up --wait-timeout 30', // 2
  'docker compose up -d --wait --wait-timeout 600 --no-build $SERVICES', // 3
  'docker compose run \\', // 4
  '  --timeout=120 \\', // 5
  '  migrate', // 6
  'docker compose up --wait-timeout "$LATER"', // 7
].join('\n');

describe('checkShellFlag', () => {
  const inputs = files({ [DEPLOY]: DEPLOY_TEXT });
  const flag = (expected: unknown, locators: string[] = []): ClaimCheck =>
    checkShellFlag(claim('shell_flag', { path: DEPLOY }, expected, locators), inputs);

  it('holds for `--flag value` and `--flag=value`, across a continued line', () => {
    expect(flag({ flag: '--wait-timeout', value: '600' })).toEqual({
      outcome: 'holds',
      evidence: {
        path: DEPLOY,
        line: 3,
        read: 'docker compose up -d --wait --wait-timeout 600 --no-build $SERVICES',
        found: '--wait-timeout 600',
      },
    });
    expect(flag({ flag: '--timeout', value: '120' })).toMatchObject({
      outcome: 'holds',
      evidence: { line: 4 },
    });
    expect(flag({ flag: '--no-build' }).outcome).toBe('holds');
  });

  it('refutes another value at the cited line, and a flag no invocation passes (a comment does not count)', () => {
    expect(flag({ flag: '--timeout', value: '300' })).toMatchObject({
      outcome: 'refuted',
      evidence: { line: 4, found: '--timeout 120' },
    });
    expect(flag({ flag: '--pull', value: 'always' })).toEqual({
      outcome: 'refuted',
      evidence: { path: DEPLOY, found: `no invocation in ${DEPLOY} passes --pull` },
    });
  });

  it('a value behind a variable is undeterminable, at the line the locator cites', () => {
    expect(outcomeOf(flag({ flag: '--wait-timeout', value: '30' }, [`${DEPLOY}:7`]))).toBe(
      'undeterminable:value_not_checked',
    );
    expect(flag({ flag: '--wait-timeout', value: '600' }, [`${DEPLOY}:7`]).outcome).not.toBe(
      'holds',
    );
    expect(outcomeOf(flag({ value: '1' }))).toBe('undeterminable:malformed');
  });
});

// ── area and order ───────────────────────────────────────────────────────────

describe('checkArea and checkOrder', () => {
  const areas = new Map<string, AreaFact>([
    ['test/unit/x/codex.spec.ts', { areas: ['codex'], policy: 'test/unit/x/_rogo/policy.yaml' }],
    ['src/y.ts', 'unknown'],
  ]);
  const area = (p: string, expected: unknown): ClaimCheck =>
    checkArea(claim('area', { path: p }, expected), { areas });

  it('holds for an area the code map gives the path, refutes another with the areas it gives', () => {
    expect(area('test/unit/x/codex.spec.ts', 'codex').outcome).toBe('holds');
    expect(area('test/unit/x/codex.spec.ts', 'acp')).toEqual({
      outcome: 'refuted',
      evidence: {
        path: 'test/unit/x/_rogo/policy.yaml',
        found: 'the code map gives test/unit/x/codex.spec.ts `codex`',
      },
    });
  });

  it('an unknown or missing fact is undeterminable', () => {
    expect(outcomeOf(area('src/y.ts', 'a'))).toBe('undeterminable:fact_unknown');
    expect(outcomeOf(area('src/z.ts', 'a'))).toBe('undeterminable:missing_input');
    expect(outcomeOf(area('src/z.ts', 3))).toBe('undeterminable:malformed');
  });

  it('order is always for a reader to settle', () => {
    expect(checkOrder(claim('order', { path: 'a.ts' }, ['first', 'second']))).toEqual({
      outcome: 'undeterminable',
      why: 'needs_reading',
      reason: 'the order of two steps is settled by reading the code',
    });
  });

  it('checkClaim dispatches on the kind and refuses an unknown one', () => {
    expect(
      checkClaim(claim('area', { path: 'test/unit/x/codex.spec.ts' }, 'codex'), { areas }).outcome,
    ).toBe('holds');
    expect(outcomeOf(checkClaim(claim('vibes', { path: 'a.ts' }, true), {}))).toBe(
      'undeterminable:malformed',
    );
  });
});
