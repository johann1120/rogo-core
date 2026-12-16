/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */
/* eslint-disable security/detect-object-injection -- CLAIM_FACTS_KEY is a module constant */
// The claim rule at the submit gate (verified-review-cycle 2.3): a doer's claims checked at every
// submit through the gate's one path — `judgedGateContext` reads their facts through the submit's
// reader under the claims' own cap, `judgeGate` refuses — on a worktree on disk. A refuted claim
// refuses with the evidence; a claim the check cannot settle as stated asks for a restatement; one
// only reading settles passes (Phase 3's); a failed read refuses with the reader's reason; an
// exhausted claim-read cap refuses identically on every submit, reads nothing past the cap, and
// ends in the refused-submit ceiling's escalation. A contract whose adapter states no claims is
// untouched.

import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Claim } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { classifyFailure } from '../../../src/change-requests/core/domain/failure-class.js';
import { describeSubmits } from '../../../src/change-requests/core/domain/submit-evidence.js';
import type { ReviewProtocolAdapter } from '../../../src/change-requests/core/review-protocol/adapter.js';
import { judgedGateContext } from '../../../src/change-requests/core/structured-contract/build-config.js';
import { CLAIM_FACTS_KEY } from '../../../src/change-requests/core/structured-contract/claim-facts.js';
import {
  CLAIMS_FOR_READING,
  CLAIMS_TO_RESTATE,
  claimDispositionOf,
} from '../../../src/change-requests/core/structured-contract/claim-rule.js';
import { judgeGate } from '../../../src/change-requests/core/structured-contract/obligations.js';
import { MAX_CLAIM_FILES } from '../../../src/change-requests/core/structured-contract/worktree-read.js';
import type { UndeterminableWhy } from '../../../src/shared/core/domain/citation/index.js';

interface Payload {
  claims: Claim[];
}

// A doer contract whose adapter states the payload's claims — the only capability the rule keys on.
function doer(claimsOf?: (payload: Payload) => readonly Claim[]) {
  const reviewProtocol = {
    side: 'doer',
    anchorKinds: [],
    // No protocol context: the protocol rule does not run, the claim rule still does.
    contextOf: () => null,
    decisionsOf: () => [],
    whatChanged: () => [],
    ...(claimsOf !== undefined && { claimsOf }),
  } as unknown as ReviewProtocolAdapter<Payload, Record<string, unknown>>;
  return {
    id: 'claiming_doer@1',
    activityType: 'claiming_doer',
    gate: (): string | null => null,
    reviewProtocol,
  };
}

const claiming = doer((payload) => payload.claims);

const LOGGER = `export function run(logger: { error(o: object, m: string): void }, err: Error) {
  logger.error({ err, harness: 'dsh', model: 'm' }, 'harness.run.error');
}
`;

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'claim-rule-'));
  await mkdir(path.join(root, 'src'), { recursive: true });
  await writeFile(path.join(root, 'src/runner.ts'), LOGGER);
  await writeFile(path.join(root, 'src/uses.ts'), "import { run } from './runner.js';\nrun;\n");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function fieldsClaim(id: string, expected: string[], file = 'src/runner.ts'): Claim {
  return {
    id,
    kind: 'fields',
    statement: `harness.run.error carries ${expected.join(', ')}`,
    subject: { path: file, symbol: 'harness.run.error' },
    locators: [],
    expected,
  };
}

async function judge(
  payload: Payload,
  contract = claiming,
  where: { worktree?: string | undefined } = {},
) {
  const ctx = await judgedGateContext(
    contract,
    payload,
    {},
    'worktree' in where ? where.worktree : root,
  );
  return { ctx, refusal: judgeGate(contract, payload, ctx) };
}

describe('the claim rule: what each outcome does to the submit', () => {
  it('passes a claim that holds', async () => {
    const { refusal } = await judge({ claims: [fieldsClaim('k1', ['err', 'harness', 'model'])] });
    expect(refusal).toBeNull();
  });

  it('refuses a refuted claim with the evidence: the line read and what is there', async () => {
    const { refusal } = await judge({
      claims: [fieldsClaim('k1', ['err', 'harness', 'model', 'reason'])],
    });
    expect(refusal?.codes).toEqual(['claim_refuted']);
    expect(refusal?.reason).toContain('k1 (fields `harness.run.error` in src/runner.ts)');
    expect(refusal?.reason).toContain('you stated ["err","harness","model","reason"]');
    expect(refusal?.reason).toContain(
      "src/runner.ts:2 reads `logger.error({ err, harness: 'dsh', model: 'm' }, 'harness.run.error')` — keys err, harness and model; stated but not there: reason",
    );
    expect(refusal?.reason).toMatch(/Change each claim to what the code says, or drop it/);
  });

  it('asks the doer to restate a claim the check cannot settle as stated', async () => {
    const { refusal } = await judge({
      claims: [
        {
          id: 'k2',
          kind: 'exists',
          statement: 'run is declared in uses.ts',
          subject: { path: 'src/uses.ts', symbol: 'run' },
          locators: [],
          expected: true,
        },
      ],
    });
    expect(refusal?.codes).toEqual(['claim_unsupported']);
    expect(refusal?.reason).toContain('Restate each as below so it can be checked, or drop it');
    expect(refusal?.reason).toContain(
      'Set `subject.path` to the file that declares or emits `run`',
    );
  });

  it('passes a claim only reading settles (needs_reading): Phase 3 verifies it', async () => {
    const { ctx, refusal } = await judge({
      claims: [
        {
          id: 'k3',
          kind: 'order',
          statement: 'the error is logged before the run returns',
          subject: { path: 'src/runner.ts', symbol: 'run' },
          locators: [],
          expected: ['harness.run.error', 'return'],
        },
      ],
    });
    expect(refusal).toBeNull();
    // The facts were read and are on the context, for the verifier to come.
    expect(ctx[CLAIM_FACTS_KEY]).toBeDefined();
  });

  it('leaves a contract whose adapter states no claims, and a payload stating none, as they were', async () => {
    const silent = doer();
    const silentRun = await judge({ claims: [fieldsClaim('k1', ['nope'])] }, silent);
    expect(silentRun.refusal).toBeNull();
    expect(silentRun.ctx).toEqual({});
    const none = await judge({ claims: [] });
    expect(none.refusal).toBeNull();
    expect(none.ctx).toEqual({});
  });

  it('checks nothing where the submit has no worktree to read (not checked, never a denial)', async () => {
    const { ctx, refusal } = await judge({ claims: [fieldsClaim('k1', ['nope'])] }, claiming, {
      worktree: undefined,
    });
    expect(refusal).toBeNull();
    expect(ctx).toEqual({});
  });
});

describe('the claim rule: a read that failed', () => {
  it("refuses a claim on an unreadable subject with the reader's reason, beside a malformed claim", async () => {
    await mkdir(path.join(root, 'src/dir'), { recursive: true });
    const outside = await mkdtemp(path.join(os.tmpdir(), 'claim-rule-outside-'));
    try {
      await writeFile(path.join(outside, 'secret.ts'), 'export const x = 1;\n');
      await symlink(path.join(outside, 'secret.ts'), path.join(root, 'src/link.ts'));
      const { refusal } = await judge({
        claims: [
          {
            ...fieldsClaim('k1', ['err']),
            subject: { path: 'src/dir', symbol: 'harness.run.error' },
          },
          { ...fieldsClaim('k2', ['err']), subject: { path: 'src/link.ts', symbol: 'x' } },
          {
            id: 'k3',
            kind: 'setting',
            statement: 'a setting with no key',
            subject: { path: 'src/runner.ts' },
            locators: [],
            expected: 3,
          },
        ],
      });
      expect(refusal?.codes).toEqual(['claim_unsupported', 'claim_unreadable']);
      expect(refusal?.reason).toMatch(/This submission fails 2 checks/);
      expect(refusal?.reason).toContain(
        'k3 (setting in src/runner.ts): a setting claim names its key in subject.symbol',
      );
      expect(refusal?.reason).toContain('src/dir — a directory, not a file');
      expect(refusal?.reason).toContain('src/link.ts — outside the repository');
      expect(refusal?.reason).toContain(
        "This is not the claim's wording — restating it changes nothing",
      );
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('refuses an exhausted claim-read cap identically on every submit, reads nothing past it, and escalates', async () => {
    const count = MAX_CLAIM_FILES + 2;
    const claims: Claim[] = [];
    for (let i = 1; i <= count; i += 1) {
      await writeFile(path.join(root, `src/f${String(i)}.ts`), LOGGER);
      claims.push(
        fieldsClaim(`k${String(i)}`, ['err', 'harness', 'model'], `src/f${String(i)}.ts`),
      );
    }
    const first = await judge({ claims });
    const second = await judge({ claims });
    expect(first.refusal?.codes).toEqual(['claim_read_cap']);
    // The same payload, the same refusal: nothing to restate, so the streak of refusals is what
    // ends the run.
    expect(second.refusal).toEqual(first.refusal);
    const lastTwo = `k${String(count - 1)}, k${String(count)}`;
    expect(first.refusal?.reason).toContain(
      `Rogo checks claims on at most ${String(MAX_CLAIM_FILES)} files per submit`,
    );
    expect(first.refusal?.reason).toContain(`${lastTwo} are not checked`);
    expect(first.refusal?.reason).toContain('stops for a person to decide');

    // Bounded: the claims' reads stop at the cap.
    const facts = first.ctx[CLAIM_FACTS_KEY] as {
      inputs: { files: ReadonlyMap<string, { read: string }> };
    };
    const reads = [...facts.inputs.files.values()];
    expect(reads.filter((read) => read.read === 'ok')).toHaveLength(MAX_CLAIM_FILES);
    expect(reads.filter((read) => read.read === 'over_file_cap')).toHaveLength(2);

    // Escalates: a run stopped on the refused-submit ceiling is a validation failure (a person's,
    // never a retry alone), its message ending on this refusal.
    expect(
      classifyFailure({ at: 'agent_result', status: 'failed', reason: 'rejected_submits' }),
    ).toEqual({ kind: 'validation', source: 'submit_rejected', detail: 'rejected_submits' });
    expect(
      describeSubmits({ attempts: 14, rejected: 14, lastRejection: first.refusal?.reason ?? '' }),
    ).toMatch(/^14 submits, all rejected — last: Rogo checks claims on at most/);
  });
});

describe('claimDispositionOf', () => {
  const ALL: UndeterminableWhy[] = [
    'needs_reading',
    'malformed',
    'missing_input',
    'fact_unknown',
    'not_declared_here',
    'no_log_call',
    'not_an_object_literal',
    'unresolved_spread',
    'sites_disagree',
    'ambiguous',
    'value_not_checked',
    'unparsed',
  ];

  it('gives every undeterminable reason exactly one disposition', () => {
    const table = Object.fromEntries(
      ALL.map((why) => [why, claimDispositionOf({ outcome: 'undeterminable', why, reason: '' })]),
    );
    expect(table).toEqual({
      needs_reading: 'for_reading',
      malformed: 'unsupported',
      missing_input: 'not_checked',
      fact_unknown: 'not_checked',
      not_declared_here: 'unsupported',
      no_log_call: 'unsupported',
      not_an_object_literal: 'unsupported',
      unresolved_spread: 'for_reading',
      sites_disagree: 'for_reading',
      ambiguous: 'unsupported',
      value_not_checked: 'for_reading',
      unparsed: 'unsupported',
    });
    for (const why of CLAIMS_TO_RESTATE) expect(CLAIMS_FOR_READING.has(why)).toBe(false);
  });

  it('tells the cap from every other failed read', () => {
    expect(claimDispositionOf({ outcome: 'unreadable', path: 'a', why: 'over_file_cap' })).toBe(
      'read_cap',
    );
    for (const why of ['outside_worktree', 'unreadable', 'not_a_file', 'oversized'] as const) {
      expect(claimDispositionOf({ outcome: 'unreadable', path: 'a', why })).toBe('unreadable');
    }
  });
});
