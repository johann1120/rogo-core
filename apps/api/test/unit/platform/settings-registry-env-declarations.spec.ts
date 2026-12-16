// The env variables the settings registry declares (_plans/settings-registry/settings-registry.md,
// 1.6, 6.2; decision 7: the env variable stays a layer under a database override). While a value
// is both a declaration and an `env.ts` row, the two must not drift:
//
//   - every declaration that names an env variable names one `env.ts` declares (the one exception
//     is ROGO_SEED_SUBSCRIPTION_ASSIGNMENTS, which the seed reads from `process.env` itself);
//   - its `default` equals `env.ts`'s value with the variable unset (env.ts re-imported with every
//     declared variable removed). WEBHOOK_RECONCILE_INTERVAL_MS has no env.ts default (the boot
//     refuses without it, env-boot.spec.ts): its declared default is the value every stack sets;
//   - every value a stack configures — any service of any docker-compose*.yml, .env.example,
//     .env.prod.example — is one `parseEnvValue` accepts, so the registry never refuses a stack's
//     configured value and silently falls back to the default.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';

import { SETTINGS } from '../../../src/platform/core/domain/settings/index.js';
import { parseEnvValue } from '../../../src/platform/core/domain/settings/value.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');

// Read by the seed straight from process.env (`core/assignments/subscription-chain-policy.ts`).
const NOT_IN_ENV_TS = new Set(['ROGO_SEED_SUBSCRIPTION_ASSIGNMENTS']);
// No env.ts default: the declared default is what every stack sets.
const REQUIRED = new Map<string, unknown>([['WEBHOOK_RECONCILE_INTERVAL_MS', 300_000]]);

const DECLARED = SETTINGS.filter((setting) => setting.env !== undefined);
const VARIABLES = DECLARED.map((setting) => setting.env ?? '');

function readRepoFile(relative: string): string {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- repo files this spec names or lists.
  return readFileSync(path.join(REPO_ROOT, relative), 'utf8');
}

// ─── What each stack configures ────────────────────────────────────────────

interface Configured {
  readonly where: string;
  readonly variable: string;
  readonly text: string;
}

/** `${VAR:-fallback}` → fallback; a `${VAR}` with no fallback is whatever `.env` says: skipped. */
function composeText(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'boolean') {
    throw new TypeError(`compose environment value is not a scalar: ${JSON.stringify(raw)}`);
  }
  const text = String(raw).replaceAll(/\$\{[A-Z0-9_]+:?-([^}]*)\}/g, '$1');
  return text.includes('${') ? null : text;
}

function composeEnvironment(environment: unknown): [string, unknown][] {
  if (environment === undefined || environment === null) return [];
  if (Array.isArray(environment)) {
    return environment.map((line) => {
      const [name = '', ...rest] = String(line).split('=');
      return [name, rest.length === 0 ? undefined : rest.join('=')];
    });
  }
  return Object.entries(environment as Record<string, unknown>);
}

function composeConfigured(): Configured[] {
  const files = readdirSync(REPO_ROOT).filter((name) => /^docker-compose.*\.ya?ml$/.test(name));
  expect(files).toContain('docker-compose.yml');
  const out: Configured[] = [];
  for (const file of files) {
    // `merge` resolves `<<: *anchor`; compose's own tags (`!override`, `!reset`) are warnings only.
    const doc = parseYaml(readRepoFile(file), { merge: true, logLevel: 'error' }) as {
      services?: Record<string, { environment?: unknown } | null>;
    } | null;
    for (const [service, body] of Object.entries(doc?.services ?? {})) {
      for (const [variable, raw] of composeEnvironment(body?.environment)) {
        const text = composeText(raw);
        if (text !== null) out.push({ where: `${file} ${service}`, variable, text });
      }
    }
  }
  return out;
}

/** Uncommented `KEY=value` lines. */
function envFileConfigured(file: string): Configured[] {
  const out: Configured[] = [];
  for (const line of readRepoFile(file).split('\n')) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (match) out.push({ where: file, variable: match[1] ?? '', text: match[2] ?? '' });
  }
  return out;
}

// ─── env.ts's defaults: re-imported with every declared variable removed ──

async function envWithout(names: readonly string[]): Promise<Map<string, unknown>> {
  for (const name of names) {
    // undefined is vitest's "unset this var" signal — intentional, not useless.
    // eslint-disable-next-line unicorn/no-useless-undefined
    vi.stubEnv(name, undefined);
  }
  vi.resetModules();
  const mod = await import('../../../src/env.js');
  return new Map(Object.entries(mod.env));
}

describe('the env variables the settings registry declares (6.2)', () => {
  it('declares each env variable once', () => {
    expect(new Set(VARIABLES).size).toBe(VARIABLES.length);
  });

  it('names a variable env.ts declares, once (or the seed-only one)', () => {
    const lines = readRepoFile('apps/api/src/env.ts').split('\n');
    for (const variable of VARIABLES) {
      const declared = lines.filter((line) => line.startsWith(`    ${variable}: z`));
      expect(declared, variable).toHaveLength(NOT_IN_ENV_TS.has(variable) ? 0 : 1);
    }
  });

  describe("default equals env.ts's, the variable unset", () => {
    let env: Map<string, unknown>;

    beforeAll(async () => {
      // The required one stays set (vitest.config's sharedEnv), so the boot gets past it.
      env = await envWithout(VARIABLES.filter((variable) => !REQUIRED.has(variable)));
    });

    afterAll(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
    });

    it.each(
      DECLARED.map((setting) => [setting.env, setting] as const),
    )('%s', (variable, setting) => {
      const name = variable ?? '';
      if (REQUIRED.has(name)) {
        expect(setting.default).toEqual(REQUIRED.get(name));
        return;
      }
      if (NOT_IN_ENV_TS.has(name)) {
        // `readSubscriptionAssignments(undefined)` is off.
        expect(setting.default).toBe(false);
        return;
      }
      // An optional string env.ts leaves undefined (zod drops the key) is declared with the
      // default null (unset).
      const codeDefault = env.get(name) ?? null;
      expect(setting.default).toEqual(codeDefault);
    });
  });

  it("refuses no stack's configured value", () => {
    const byVariable = new Map(DECLARED.map((setting) => [setting.env ?? '', setting]));
    const configured = [
      ...composeConfigured(),
      ...envFileConfigured('.env.example'),
      ...envFileConfigured('.env.prod.example'),
    ];
    const refused: string[] = [];
    let checked = 0;
    for (const { where, variable, text } of configured) {
      const setting = byVariable.get(variable);
      // A blank variable is unset: the default stands, as in env.ts.
      if (setting === undefined || text.trim() === '') continue;
      checked += 1;
      const parsed = parseEnvValue(setting, text);
      if (!parsed.ok) refused.push(`${where}: ${variable}=${text} — ${parsed.problem}`);
    }
    expect(refused).toEqual([]);
    // The stacks do configure some: compose's WEBHOOK_RECONCILE_INTERVAL_MS, the e2e sweeps,
    // .env.prod.example's ROGO_DEFAULT_HARNESS=dsh and ROGO_SEED_SUBSCRIPTION_ASSIGNMENTS=true.
    expect(checked).toBeGreaterThan(10);
  });
});
