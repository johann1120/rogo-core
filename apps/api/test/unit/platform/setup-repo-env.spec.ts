// biome-ignore-all lint/suspicious/noTemplateCurlyInString: literal shell and npm configuration expansions
/* eslint-disable security/detect-non-literal-fs-filename -- isolated temporary fixture paths */
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const setup = readFileSync(path.join(root, 'scripts/setup-repo/setup-repo'), 'utf8');
// Execute the actual env setup/copy and verification blocks against disposable Git
// repos, without the unrelated remote, Docker, registration or mount operations.
const envSteps = setup.slice(setup.indexOf('# ── 4b.'), setup.indexOf('# From here on a step'));
const verification = setup.slice(
  setup.indexOf('  # Step 4b: every required'),
  setup.indexOf('  for env in "${DEPLOYED[@]}"; do', setup.indexOf('step "verify"')),
);
const helpers = setup.slice(
  setup.indexOf('check() {'),
  setup.indexOf('if [ "$DRY_RUN" -eq 1 ]; then', setup.indexOf('check() {')),
);
if (!envSteps || !verification || !helpers) throw new Error('setup-repo env sections not found');
const fixtures: string[] = [];

function fixture(files: Record<string, string>, ignored = true) {
  const product = mkdtempSync(path.join(tmpdir(), 'rogo-setup-env-'));
  fixtures.push(product);
  const edit = path.join(product, '_repos/sample-repo');
  mkdirSync(edit, { recursive: true });
  execFileSync('git', ['init', '-q', edit]);
  if (ignored) writeFileSync(path.join(edit, '.gitignore'), '.env\nservice/.env\n');
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(edit, name)), { recursive: true });
    writeFileSync(path.join(edit, name), content);
  }
  const canonical = path.join(product, '_local/sample-repo/.env');
  return {
    edit,
    canonical,
    product,
    setCanonical(content: string) {
      mkdirSync(path.dirname(canonical), { recursive: true });
      writeFileSync(canonical, content, { mode: 0o600 });
    },
    run(envPath = '.env', failTool?: 'sed' | 'grep', unprivileged = false) {
      if (unprivileged) chmodSync(product, 0o755);
      const bin = path.join(product, 'bin');
      if (failTool) {
        mkdirSync(bin, { recursive: true });
        writeFileSync(path.join(bin, failTool), '#!/bin/sh\nexit 2\n', { mode: 0o700 });
      }
      const result = execFileSync(
        'bash',
        [
          '-c',
          String.raw`
set -euo pipefail
PRODUCT_DIR="$1"; EDIT_REPO="$2"; LOCAL_ENV="$3"; ENV_PATH="$4"
LOCAL_ENV_DIR="$(dirname "$LOCAL_ENV")"; REPO=sample-repo; DRY_RUN=0; fails=0
say() { printf '%s\n' "$*"; }
step() { :; }
die() { printf '%s\n' "$*" >&2; exit 1; }
run() { "$@"; }
${setup.slice(setup.indexOf('file_mode() {'), setup.indexOf('\ndie()'))}
${envSteps}
${helpers}
${verification}
printf 'verification-failures=%s\n' "$fails"
`,
          'setup-env-fixture',
          product,
          edit,
          canonical,
          envPath,
        ],
        {
          encoding: 'utf8',
          // Permission checks must also use a non-root child on root-run build boxes.
          uid: unprivileged && process.getuid?.() === 0 ? 65_534 : undefined,
          stdio: ['pipe', 'pipe', 'pipe'],
          env: {
            ...process.env,
            PATH: failTool ? `${bin}:${process.env['PATH'] ?? ''}` : process.env['PATH'],
          },
        },
      );
      return result;
    },
  };
}

afterEach(() => {
  for (const dir of fixtures.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('setup-repo checks env', () => {
  it.each([
    '.env.checks.example',
    '.npmrc',
    '.env',
  ])('refuses an unreadable %s without creating a canonical file', (source) => {
    const f = fixture({ [source]: 'TOKEN=private\n' });
    chmodSync(path.join(f.edit, source), 0);
    try {
      // Real permission denial, even when the test runner itself has root access.
      expect(() => f.run('.env', undefined, true)).toThrow(/cannot read required keys/);
      expect(() => statSync(f.canonical)).toThrow();
    } finally {
      chmodSync(path.join(f.edit, source), 0o600);
    }
  });

  it.each([
    ['.env.checks.example', 'TOKEN=private\n', 'sed'],
    ['.npmrc', 'token=${TOKEN}\n', 'grep'],
  ] as const)('propagates an extractor read failure for %s', (source, content, tool) => {
    const f = fixture({ [source]: content });
    expect(() => f.run('.env', tool)).toThrow(/cannot read required keys/);
    expect(() => statSync(f.canonical)).toThrow();
  });

  it('prefers the dedicated list, unions mandatory npmrc keys once, and copies no source values', () => {
    const f = fixture({
      '.env': 'STACK_SECRET=do-not-copy\n',
      '.env.checks.example':
        'export AUTH0_ISSUER = example-value\nAUTH0_ISSUER=duplicate\nHEALTH_TOKEN=example-secret\n',
      '.npmrc':
        'token=${NPM_TOKEN}\nother=${NPM_TOKEN}\noptional=${OPTIONAL?}\nhealth=${HEALTH_TOKEN}\n',
    });
    expect(f.run()).toContain('verification-failures=3');
    const canonical = readFileSync(f.canonical, 'utf8');
    expect(canonical.match(/^[A-Z_][A-Z0-9_]*=.*$/gm)).toEqual([
      'AUTH0_ISSUER=',
      'HEALTH_TOKEN=',
      'NPM_TOKEN=',
    ]);
    expect(canonical).not.toMatch(/do-not-copy|example-value|example-secret|STACK_SECRET|OPTIONAL/);
    expect(statSync(f.canonical).mode & 0o777).toBe(0o600);
  });

  it('needs no canonical file when neither fallback nor mandatory npmrc keys exist', () => {
    const f = fixture({ '.npmrc': 'optional=${OPTIONAL?}\n' });
    expect(f.run()).toContain('verification-failures=0');
    expect(() => statSync(f.canonical)).toThrow();
  });

  it('treats an empty dedicated file as intentional, without falling back to app keys', () => {
    const f = fixture({ '.env.checks.example': '# no keys\n', '.env': 'STACK_SECRET=keep\n' });
    expect(f.run()).toContain('verification-failures=0');
    expect(() => statSync(f.canonical)).toThrow();
    expect(readFileSync(path.join(f.edit, '.env'), 'utf8')).toBe('STACK_SECRET=keep\n');
  });

  it('still requires mandatory npmrc keys beside an empty dedicated file', () => {
    const f = fixture({ '.env.checks.example': '# none\n', '.npmrc': 'token=${TOKEN}\n' });
    expect(f.run()).toContain('verification-failures=1');
    expect(readFileSync(f.canonical, 'utf8')).toContain('TOKEN=\n');
  });

  it('keeps the legacy envPath fallback, optional npmrc rule and first-run skeleton copy guard', () => {
    const f = fixture({
      'service/.env': 'export API_KEY = private\n',
      '.npmrc': 'optional=${OPTIONAL?}\n',
    });
    expect(f.run('service/.env')).toContain('verification-failures=2');
    expect(readFileSync(f.canonical, 'utf8')).toContain('API_KEY=\n');
    expect(readFileSync(path.join(f.edit, 'service/.env'), 'utf8')).toBe(
      'export API_KEY = private\n',
    );
  });

  it('preserves a separate stack env byte-for-byte on initial setup and filled reruns', () => {
    const stack = 'AUTH0_ISSUER=stack\nROGO_SOURCE_ROOT=/box\nDATABASE_URL=stack-secret\n';
    const f = fixture({ '.env.checks.example': 'AUTH0_ISSUER=\n', '.env': stack });
    expect(f.run()).toContain('separate env file');
    f.setCanonical('AUTH0_ISSUER=https://test.example/\n');
    expect(f.run()).toContain('verification-failures=0');
    expect(f.run()).toContain('separate env file');
    expect(readFileSync(path.join(f.edit, '.env'), 'utf8')).toBe(stack);
  });

  it('leaves the canonical file unchanged and verifies missing, empty and populated required values', () => {
    const f = fixture({ '.env.checks.example': 'A=\nB=\nC=\nD=\nE=\n' });
    const values =
      'export A = "test"\nB="   " # blank\nC=first\nC= # last is empty\nD=\'has#value\'\n';
    f.setCanonical(values);
    expect(f.run()).toContain('verification-failures=3');
    expect(readFileSync(f.canonical, 'utf8')).toBe(values);
  });

  it('copies a dedicated-only env and backs up a differing old copy outside the clone at mode 600', () => {
    const f = fixture({ '.env.checks.example': 'TOKEN=\n', '.env': 'TOKEN=old\n' });
    f.setCanonical('TOKEN=rotated\n');
    expect(f.run()).toContain('verification-failures=0');
    expect(readFileSync(path.join(f.edit, '.env'), 'utf8')).toBe('TOKEN=rotated\n');
    const backups = path.join(f.product, '_local/backups/sample-repo');
    const [name] = readdirSync(backups);
    if (!name) throw new Error('Expected a backup outside the clone');
    const backup = path.join(backups, name);
    expect(readFileSync(backup, 'utf8')).toBe('TOKEN=old\n');
    expect(statSync(backup).mode & 0o777).toBe(0o600);
    expect(statSync(path.join(f.edit, '.env')).mode & 0o777).toBe(0o600);
  });

  it('refuses a nonignored clone target, while preserving its bytes', () => {
    const f = fixture({ '.env.checks.example': 'TOKEN=\n', '.env': 'TOKEN=keep\n' }, false);
    f.setCanonical('TOKEN=canonical\n');
    expect(f.run()).toContain('verification-failures=2');
    expect(readFileSync(path.join(f.edit, '.env'), 'utf8')).toBe('TOKEN=keep\n');
  });
});
