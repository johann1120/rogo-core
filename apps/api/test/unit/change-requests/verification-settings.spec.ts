import { describe, expect, it } from 'vitest';
import {
  patchVerificationSettings,
  readRequiredVerificationScripts,
  readVerificationScripts,
} from '../../../src/change-requests/core/domain/verification-settings.js';

describe('registrar verification settings patches', () => {
  const before = {
    other: { retained: true },
    verification: {
      envPath: 'service/.env',
      maskKeys: ['TOKEN'],
      commands: ['npm test'],
      scripts: { existing: { command: 'npm run lint' } },
      requiredScripts: ['existing'],
    },
  };

  it('adds a command and activates it while preserving unrelated settings', () => {
    expect(
      patchVerificationSettings(before, {
        scripts: { smoke: { command: 'pnpm e2e:smoke' } },
        requiredScripts: ['smoke'],
      }),
    ).toEqual({
      ...before,
      verification: {
        ...before.verification,
        scripts: { ...before.verification.scripts, smoke: { command: 'pnpm e2e:smoke' } },
        requiredScripts: ['smoke'],
      },
    });
    expect(before.verification.requiredScripts).toEqual(['existing']);
  });

  it('keeps activation when only envPath is changed, and supports explicit deactivation', () => {
    expect(patchVerificationSettings(before, { envPath: '.env' })).toMatchObject({
      verification: { envPath: '.env', requiredScripts: ['existing'] },
    });
    expect(patchVerificationSettings(before, { requiredScripts: [] })).toMatchObject({
      verification: { requiredScripts: [], scripts: before.verification.scripts },
    });
  });

  it.each([
    null,
    [],
    'npm test',
    { smoke: {} },
    { smoke: { command: 'npm test', timeoutMs: 'wrong' } },
  ])('rejects malformed CLI definitions %j', (scripts) => {
    expect(() => patchVerificationSettings(before, { scripts })).toThrow();
  });

  it('rejects an activated name with no allowlisted command', () => {
    expect(() => patchVerificationSettings(before, { requiredScripts: ['missing'] })).toThrow(
      'missing',
    );
  });
});

describe('required repository verification scripts', () => {
  it('leaves ordinary repository detection unchanged until required names are configured', () => {
    expect(readRequiredVerificationScripts({})).toEqual({ scripts: [] });
    expect(
      readRequiredVerificationScripts({
        verification: { scripts: { optional: { command: 'npm test' } } },
      }),
    ).toEqual({ scripts: [] });
  });

  it('resolves unique names from the operator allowlist with the browser time budget', () => {
    expect(
      readRequiredVerificationScripts({
        verification: {
          requiredScripts: ['browser-smoke', 'browser-smoke'],
          scripts: { 'browser-smoke': { command: ' pnpm e2e:smoke ', install: false } },
        },
      }),
    ).toEqual({
      scripts: [
        { name: 'browser-smoke', command: 'pnpm e2e:smoke', install: false, timeoutMs: 1_200_000 },
      ],
    });
  });

  it.each([
    null,
    'browser-smoke',
    [''],
    [7],
  ])('refuses malformed required names: %j', (requiredScripts) => {
    expect(
      readRequiredVerificationScripts({ verification: { requiredScripts } }).error,
    ).toBeDefined();
  });

  it.each([
    undefined,
    {},
    { command: '' },
    { command: 'npm test', timeoutMs: 0 },
    { command: 'npm test', timeoutMs: 2_147_483_648 },
    { command: 'npm test', timeoutMs: '1200' },
    { command: 'npm test', install: 'yes' },
  ])('refuses a missing or malformed required definition: %j', (script) => {
    expect(
      readRequiredVerificationScripts({
        verification: { requiredScripts: ['smoke'], scripts: { smoke: script } },
      }).error,
    ).toContain('smoke');
  });

  it('preserves the optional document-check reader and configured timeout', () => {
    const settings = {
      verification: {
        requiredScripts: ['smoke'],
        scripts: {
          smoke: { command: 'npm test', timeoutMs: 9000, install: true },
          invalid: { command: '' },
        },
      },
    };
    expect(readVerificationScripts(settings).size).toBe(1);
    expect(readRequiredVerificationScripts(settings).scripts[0]?.timeoutMs).toBe(9000);
  });
});
