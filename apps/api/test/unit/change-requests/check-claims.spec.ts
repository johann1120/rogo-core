// `check_claims` (model-step-tools 3.3): a draft's claims checked as the gate checks them, on the
// run's worktree — a shell function declared `name() {` counts as declared, a symbol only named is
// "mentioned, not declared", and a claim off the schema is refused before anything is read.

/* eslint-disable security/detect-non-literal-fs-filename -- a temp worktree this spec creates */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { draftClaimsCheckOf } from '../../../src/change-requests/core/structured-contract/submission-diagnostic.js';

let worktree: string;

beforeEach(() => {
  worktree = mkdtempSync(path.join(tmpdir(), 'rogo-check-claims-'));
  mkdirSync(path.join(worktree, 'scripts'));
  writeFileSync(
    path.join(worktree, 'scripts/deploy.sh'),
    '#!/usr/bin/env bash\n# deploy_all is the entry\nwarm_cache() {\n  echo warm\n}\nfunction deploy_all {\n  warm_cache\n}\n',
  );
});

afterEach(() => {
  rmSync(worktree, { recursive: true, force: true });
});

const exists = (id: string, symbol: string) => ({
  id,
  statement: `${symbol} is declared in the deploy script.`,
  kind: 'exists',
  subject: { path: 'scripts/deploy.sh', symbol },
  expected: true,
});

describe('check_claims', () => {
  it('counts a shell function declared `name() {` or `function name {` as declared', async () => {
    const answer = await draftClaimsCheckOf(
      worktree,
      {},
    )([exists('k1', 'warm_cache'), exists('k2', 'deploy_all')]);
    expect(answer).toMatchObject({
      kind: 'checked',
      claims: [
        { id: 'k1', check: { outcome: 'holds' } },
        { id: 'k2', check: { outcome: 'holds' } },
      ],
    });
  });

  it('a name only mentioned is not declared', async () => {
    writeFileSync(path.join(worktree, 'scripts/deploy.sh'), '#!/bin/sh\necho call_me\n');
    const answer = await draftClaimsCheckOf(worktree, {})([exists('k1', 'call_me')]);
    expect(answer).toMatchObject({
      kind: 'checked',
      claims: [{ id: 'k1', check: { outcome: 'undeterminable', why: 'not_declared_here' } }],
    });
  });

  it('refuses a claim off the schema before reading anything', async () => {
    const answer = await draftClaimsCheckOf(worktree, {})([{ id: 'k1', kind: 'nonsense' }]);
    expect(answer.kind).toBe('schema');
  });
});
