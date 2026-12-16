// verified-review-cycle 3.1 — when a claim's verdict stands. `needsVerifying` is true only when the
// digest of the verification's inputs changed: the claim, the content of EVERY file it read (not
// only the cited ones) and the counter-evidence. A reply or an argument is no input.

import { describe, expect, it } from 'vitest';

import {
  claimDigest,
  claimInputsDigest,
  counterEvidencePaths,
  type HeldVerdict,
  needsVerifying,
  pathsToVerify,
  readsOf,
} from '../../../../src/shared/core/domain/citation/index.js';

const CLAIM = {
  kind: 'order',
  statement: '`recordRequests` runs before `recordTurns`.',
  subject: { path: 'src/trace/recordAgentTrace.ts', symbol: 'recordAgentTrace' },
  expected: ['recordRequests', 'recordTurns'],
};

// The subject, and a callee the verifier traced into that the claim never cites.
const CONTENTS = new Map<string, string | null>([
  ['src/trace/recordAgentTrace.ts', 'await recordRequests(run);\nawait recordTurns(run);\n'],
  ['src/trace/requests.ts', 'export async function recordRequests() {}\n'],
]);

function verdictOn(
  contents: ReadonlyMap<string, string | null>,
  counterEvidence?: readonly string[],
): HeldVerdict {
  const reads = readsOf([...contents.keys()], contents);
  return {
    claimDigest: claimDigest(CLAIM),
    inputsDigest: claimInputsDigest({ claim: CLAIM, reads, counterEvidence }),
    reads,
    ...(counterEvidence !== undefined && { counterEvidence: [...counterEvidence] }),
  };
}

describe('needsVerifying', () => {
  it('is true for a claim with no verdict yet', () => {
    expect(needsVerifying(undefined, { claim: CLAIM, contents: CONTENTS })).toBe(true);
  });

  it('is false when nothing it read changed: an unchanged digest is not verified again', () => {
    const held = verdictOn(CONTENTS);
    expect(needsVerifying(held, { claim: CLAIM, contents: new Map(CONTENTS) })).toBe(false);
  });

  it('a reply changes nothing: the id, the locators and words beside the claim are no input', () => {
    const held = verdictOn(CONTENTS);
    const replied = {
      ...CLAIM,
      id: 'k7',
      locators: ['src/trace/recordAgentTrace.ts:1'],
      reply: 'I read it twice; it is right.',
    };
    expect(needsVerifying(held, { claim: replied, contents: CONTENTS })).toBe(false);
  });

  it('re-opens on a change to a file the verifier read but the claim did not cite', () => {
    const held = verdictOn(CONTENTS);
    const callee = new Map(CONTENTS);
    callee.set('src/trace/requests.ts', 'export async function recordRequests() { await x(); }\n');
    expect(needsVerifying(held, { claim: CLAIM, contents: callee })).toBe(true);
  });

  it('re-opens when a file it read is gone, or its content is not known now (fail closed)', () => {
    const held = verdictOn(CONTENTS);
    const gone = new Map(CONTENTS);
    gone.set('src/trace/requests.ts', null);
    expect(needsVerifying(held, { claim: CLAIM, contents: gone })).toBe(true);
    const unknown = new Map(CONTENTS);
    unknown.delete('src/trace/requests.ts');
    expect(needsVerifying(held, { claim: CLAIM, contents: unknown })).toBe(true);
  });

  it('re-opens when the claim changes', () => {
    const held = verdictOn(CONTENTS);
    const changed = { ...CLAIM, expected: ['recordTurns', 'recordRequests'] };
    expect(needsVerifying(held, { claim: changed, contents: CONTENTS })).toBe(true);
  });

  it('a challenge is a new input: counter-evidence re-opens it, the same counter-evidence does not', () => {
    const held = verdictOn(CONTENTS);
    const counter = ['src/trace/recordAgentTrace.ts:1'];
    expect(
      needsVerifying(held, { claim: CLAIM, counterEvidence: counter, contents: CONTENTS }),
    ).toBe(true);
    // A locator into a file not read yet is new input too.
    const elsewhere = ['src/trace/turns.ts:4'];
    expect(
      needsVerifying(held, { claim: CLAIM, counterEvidence: elsewhere, contents: CONTENTS }),
    ).toBe(true);
    // Once verified with it, it stands while nothing changes.
    const withCounter = verdictOn(CONTENTS, counter);
    expect(
      needsVerifying(withCounter, { claim: CLAIM, counterEvidence: counter, contents: CONTENTS }),
    ).toBe(false);
    // Withdrawn: re-opened.
    expect(needsVerifying(withCounter, { claim: CLAIM, contents: CONTENTS })).toBe(true);
  });
});

describe('what a verification reads', () => {
  it('the subject, every file the standing verdict read and the counter-evidence’s files', () => {
    const held = verdictOn(CONTENTS);
    expect(pathsToVerify(held, CLAIM, ['src/trace/turns.ts:4', 'src/trace/turns.ts:9'])).toEqual([
      'src/trace/recordAgentTrace.ts',
      'src/trace/requests.ts',
      'src/trace/turns.ts',
    ]);
    expect(counterEvidencePaths([' src/a.ts:3 ', 'src/a.ts:3', 'src/b.ts#Heading'])).toEqual([
      'src/a.ts',
      'src/b.ts',
    ]);
  });

  it('digests each file once, by repo path, whatever order it was read in', () => {
    const a = readsOf(
      ['src/b.ts', 'src/a.ts', './src/a.ts'],
      new Map([
        ['src/a.ts', 'A'],
        ['src/b.ts', 'B'],
      ]),
    );
    const b = readsOf(
      ['src/a.ts', 'src/b.ts'],
      new Map([
        ['src/a.ts', 'A'],
        ['src/b.ts', 'B'],
      ]),
    );
    expect(a).toEqual(b);
    expect(claimInputsDigest({ claim: CLAIM, reads: a })).toBe(
      claimInputsDigest({ claim: CLAIM, reads: b }),
    );
  });
});
