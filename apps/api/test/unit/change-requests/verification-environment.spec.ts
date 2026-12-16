// The verification environment's pure rules over a run's checks: which failures park as the
// environment, and what the repository's settings may not supply. The evidence the real runner
// produces on real repositories is verification-environment.process.spec.ts, out of the gate.
import { describe, expect, it } from 'vitest';
import {
  environmentFailure,
  readVerifyOptions,
} from '../../../src/change-requests/infrastructure/agents/system/verify.js';

const failed = (name: string, outputTail: string, environmentFailure?: string) => ({
  name,
  command: name,
  ok: false,
  exitCode: 1,
  outputTail,
  ...(environmentFailure === undefined ? {} : { environmentFailure }),
});

describe('environment evidence retains its own cause beside other failures', () => {
  it('keeps a registry authentication failure environmental', () => {
    expect(environmentFailure([failed('install', 'npm ERR E401 invalid token')])).toContain('E401');
  });
  it('retains an environmental install beside an unproven code failure', () => {
    expect(
      environmentFailure([
        failed('install', 'npm ERR E401 invalid token'),
        failed('lint', 'unused value'),
      ]),
    ).toContain('E401');
  });
  it('keeps lockfile errors ahead of trusted install environment evidence', () => {
    expect(
      environmentFailure([
        failed('install', 'ERR_PNPM_OUTDATED_LOCKFILE E401', 'registry unavailable'),
      ]),
    ).toBeNull();
  });
  it('does not infer executable failures from output text', () => {
    expect(environmentFailure([failed('test', 'ENOENT Missing workspace exports')])).toBeNull();
  });
  it('parks only the failed environmental checks when the other checks pass', () => {
    expect(
      environmentFailure([
        failed('test', 'failed', 'unbuilt base package'),
        { name: 'lint', command: 'lint', ok: true, exitCode: 0, outputTail: '' },
      ]),
    ).toBe('unbuilt base package');
  });
  it('retains the distinct reasons of multiple environmental failures', () => {
    expect(
      environmentFailure([
        failed('test', '', 'missing executable'),
        failed('typecheck', '', 'unbuilt base package'),
      ]),
    ).toBe('missing executable\nunbuilt base package');
  });
});

it('never accepts base provenance from repository verification settings', () => {
  expect(
    readVerifyOptions({ verification: { baseCommit: 'f'.repeat(40), install: false } }),
  ).toEqual({
    install: false,
  });
});
