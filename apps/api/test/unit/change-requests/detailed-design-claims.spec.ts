// The detailed design adopts claims (verified-review-cycle 1.2, 1.3): what exists today as typed
// claims, apart from what the detail proposes. A detail with claims round-trips through the
// schema, normalise, the rendered "Current behaviour" section, its parts (`claim <id>`) and the
// revise merge — an envelope adds, replaces and removes a claim by part, and the claims it does
// not name carry from the base. The framework reads a delivery's claims through `claimsOf`: the
// detailed design's, and none for every doer that has not adopted them.

import type { Claim, ReviseEdit, SubmitDetailedDesignInput } from '@rogo/api-schemas';
import { reviseDetailedDesignSchema, submitDetailedDesignSchema } from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';

import { detailedDesignContract } from '../../../src/change-requests/core/activities/detailed-design/contract.js';
import type { DetailedDesignGateContext } from '../../../src/change-requests/core/activities/detailed-design/gate.js';
import { normaliseDetailedDesign } from '../../../src/change-requests/core/activities/detailed-design/normalise.js';
import { nullDetailedDesignPayload } from '../../../src/change-requests/core/activities/detailed-design/null-payload.js';
import {
  applyDetailedDesignEdits,
  detailedDesignPartsOf,
  detailedDesignPartValue,
} from '../../../src/change-requests/core/activities/detailed-design/parts.js';
import { renderDetailedDesignDocs } from '../../../src/change-requests/core/activities/detailed-design/renderers.js';
import { detailedDesignProtocol } from '../../../src/change-requests/core/activities/detailed-design/review-protocol.js';
import { developerProtocol } from '../../../src/change-requests/core/activities/developer/review-protocol.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { releasePlanProtocol } from '../../../src/change-requests/core/activities/release-plan/review-protocol.js';
import { solutionDesignProtocol } from '../../../src/change-requests/core/activities/solution-design/review-protocol.js';
import { claimsOf } from '../../../src/change-requests/core/review-protocol/adapter.js';
import { mergeRevise } from '../../../src/change-requests/core/structured-contract/revise-merge.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';

beforeAll(() => {
  registerActivityContracts();
});

const K1: Claim = {
  id: 'k1',
  kind: 'exists',
  statement: 'The entry point exports `main`.',
  subject: { path: 'src/index.js', symbol: 'main' },
  locators: ['src/index.js:3'],
  expected: true,
};

const K2: Claim = {
  id: 'k2',
  kind: 'setting',
  statement: 'The rounding mode defaults to | half-up.',
  subject: { path: 'src/config.js', symbol: 'rounding' },
  locators: [],
  expected: 'half-up',
};

const CLAIMS: Claim[] = [K1, K2];

const K3: Claim = {
  id: 'k3',
  kind: 'order',
  statement: 'Validation runs before dispatch.',
  subject: { path: 'src/index.js' },
  locators: ['src/index.js:5', 'src/index.js:9'],
  expected: ['validate', 'dispatch'],
};

function gateContext(): DetailedDesignGateContext {
  return {
    triage: { depth: 'minimal', requiredAnalyses: [] },
    highLevel: null,
    requirementIds: [],
  } as unknown as DetailedDesignGateContext;
}

// The canned detail, with the claims.
function withClaims(claims: Claim[] = CLAIMS): SubmitDetailedDesignInput {
  return {
    ...nullDetailedDesignPayload('minimal', { triage: gateContext().triage, highLevel: null }),
    narrative: 'The entry point exists (claim:k1) and rounds half-up (claim:k2).',
    claims,
  };
}

// A record without one of its keys, as a payload stored before that field reads.
function omitting<T extends object>(value: T, key: string): T {
  return Object.fromEntries(Object.entries(value).filter(([k]) => k !== key)) as T;
}

function render(payload: SubmitDetailedDesignInput): string {
  const [doc] = renderDetailedDesignDocs({
    crNumber: 9,
    crSlug: 'claims',
    crTitle: 'Claims',
    payload,
    highLevel: null,
  });
  return doc?.content ?? '';
}

function applied(payload: SubmitDetailedDesignInput, edits: ReviseEdit[]): Record<string, unknown> {
  const result = applyDetailedDesignEdits(payload, edits);
  if ('error' in result) throw new Error(result.error);
  return result.payload;
}

function reviseOn(payload: SubmitDetailedDesignInput): DetailedDesignGateContext {
  return {
    ...gateContext(),
    revise: {
      baseRecordId: 'record-base',
      baseDigest: payloadDigest(payload),
      basePayload: payload,
      failedList: [],
    },
  };
}

describe('detailed_design@1 with claims — the schema', () => {
  it('parses a detail with claims, filling a claim’s locators', () => {
    const parsed = submitDetailedDesignSchema.parse({
      ...withClaims(),
      claims: [K1, omitting(K2, 'locators')],
    });
    expect(parsed.claims?.[1]?.locators).toEqual([]);
    expect(parsed.claims?.map((claim) => claim.id)).toEqual(['k1', 'k2']);
  });

  it('parses a detail without claims, as every one stored before them', () => {
    const without = omitting(withClaims(), 'claims');
    const parsed = submitDetailedDesignSchema.parse(without);
    expect('claims' in parsed).toBe(false);
  });

  it('refuses a claim id used twice, a malformed id and an `expected` its kind does not take', () => {
    const twice = submitDetailedDesignSchema.safeParse(withClaims([K1, { ...K2, id: 'k1' }]));
    expect(twice.success).toBe(false);
    expect(twice.error?.issues.map((issue) => issue.message)).toContain(
      'claim id k1 is used twice',
    );
    expect(submitDetailedDesignSchema.safeParse(withClaims([{ ...K1, id: 'K1' }])).success).toBe(
      false,
    );
    expect(
      submitDetailedDesignSchema.safeParse(withClaims([{ ...K3, expected: ['only one'] }])).success,
    ).toBe(false);
  });

  it('keeps claims off the revise envelope: a revise edits them by part', () => {
    expect(Object.keys(reviseDetailedDesignSchema.shape)).not.toContain('claims');
  });
});

describe('normalise', () => {
  it('repairs a claim’s subject path as a file’s, and leaves the rest as sent', () => {
    expect(
      normaliseDetailedDesign({
        claims: [
          { id: 'k1', subject: { path: './src/a.ts/', symbol: 'run' } },
          { id: 'k2', subject: { path: '/etc/passwd ' } },
          { id: 'k3', subject: 'not an object' },
          'not a claim',
        ],
      }),
    ).toEqual({
      claims: [
        { id: 'k1', subject: { path: 'src/a.ts', symbol: 'run' } },
        { id: 'k2', subject: { path: '/etc/passwd' } },
        { id: 'k3', subject: 'not an object' },
        'not a claim',
      ],
    });
  });

  it('adds no claims to a detail that has none', () => {
    expect('claims' in normaliseDetailedDesign({ summary: ['x'] })).toBe(false);
  });

  it('parses a normalised detail with claims to the same claims', () => {
    const raw = withClaims([{ ...K3, subject: { path: './src/index.js' } }]);
    const parsed = submitDetailedDesignSchema.parse(normaliseDetailedDesign(raw));
    expect(parsed.claims).toEqual([K3]);
  });
});

describe('design/detailed-design.md — Current behaviour', () => {
  it('renders one row per claim, a pipe in a cell escaped', () => {
    const doc = render(withClaims([...CLAIMS, K3]));
    const section = doc.slice(doc.indexOf('## Current behaviour'), doc.indexOf('## Narrative'));
    expect(section).toBe(
      [
        '## Current behaviour',
        '',
        '| Claim | Kind | Statement | Subject | Expected | Locators |',
        '| --- | --- | --- | --- | --- | --- |',
        '| k1 | exists | The entry point exports `main`. | `src/index.js` · `main` | present | `src/index.js:3` |',
        String.raw`| k2 | setting | The rounding mode defaults to \| half-up. | ` +
          '`src/config.js` · `rounding` | `"half-up"` | — |',
        '| k3 | order | Validation runs before dispatch. | `src/index.js` | `validate` before `dispatch` | `src/index.js:5`, `src/index.js:9` |',
        '',
        '',
      ].join('\n'),
    );
    expect(doc.indexOf('## Summary')).toBeLessThan(doc.indexOf('## Current behaviour'));
  });

  it('says none were stated for an empty list, and leaves the section out for a detail without claims', () => {
    expect(render(withClaims([]))).toContain('## Current behaviour\n\nNone stated.');
    const without = omitting(withClaims(), 'claims');
    expect(render(without)).not.toContain('Current behaviour');
  });

  it('maps the section onto the claims', () => {
    expect(
      detailedDesignProtocol.partsAt?.('detailed-design#current-behaviour', withClaims()),
    ).toEqual(['claim *']);
    expect(
      detailedDesignProtocol.partsAt?.('design/detailed-design.md#Current behaviour', withClaims()),
    ).toEqual(['claim *']);
  });

  // verified-review-cycle 1.4: a review anchored at one claim bounds that claim alone.
  it('maps a claim anchor onto its one part; an upstream claim names none', () => {
    expect(detailedDesignProtocol.partsAt?.('claim:k3', withClaims())).toEqual(['claim k3']);
    expect(detailedDesignProtocol.partsAt?.('`claim:K1` — the entry point', withClaims())).toEqual([
      'claim k1',
    ]);
    expect(detailedDesignProtocol.partsAt?.('claim:detailed_design/k2', withClaims())).toEqual([
      'claim k2',
    ]);
    expect(detailedDesignProtocol.partsAt?.('claim:solution_architect/k3', withClaims())).toEqual(
      [],
    );
  });
});

describe('the claim parts', () => {
  it('lists each claim as a part, and reads its value', () => {
    const payload = withClaims();
    const parts = detailedDesignPartsOf(payload);
    expect(parts.filter((part) => part.startsWith('claim'))).toEqual(['claim k1', 'claim k2']);
    expect(parts).not.toContain('claims');
    expect(detailedDesignPartValue(payload, 'claim k2')).toEqual(K2);
    expect(detailedDesignPartValue(payload, 'claims')).toBeUndefined();
  });

  it('names a changed, added and removed claim by part', () => {
    const prev = withClaims();
    const next = withClaims([{ ...K1, expected: false }, K3]);
    expect(detailedDesignProtocol.whatChanged(prev, next)).toEqual([
      'claim k1',
      'claim k3',
      'claim k2',
    ]);
  });

  it('adds, replaces and removes a claim by part, the id filled from the part', () => {
    const k3WithoutId = omitting(K3, 'id');
    const payload = applied(withClaims(), [
      { op: 'insert', part: 'claim k3', value: k3WithoutId, after: 'claim k1' },
      { op: 'replace', part: 'claim k1', value: { ...K1, statement: 'Reworded.' } },
      { op: 'delete', part: 'claim k2' },
    ]);
    expect(payload['claims']).toEqual([{ ...K1, statement: 'Reworded.' }, K3]);
  });

  it('adds the first claim to a detail stored without any', () => {
    const without = omitting(withClaims(), 'claims');
    expect(applied(without, [{ op: 'insert', part: 'claim k1', value: K1 }])['claims']).toEqual([
      K1,
    ]);
  });

  it('reorders the claims, and refuses what a claim part cannot take', () => {
    expect(
      applied(withClaims(), [{ op: 'order', part: 'claims', order: ['claim k2', 'claim k1'] }])[
        'claims'
      ],
    ).toEqual([K2, K1]);
    const refusals = [
      [{ op: 'replace', part: 'claim k9', value: K3 }],
      [{ op: 'insert', part: 'claim k1', value: K1 }],
      [{ op: 'replace', part: 'claim k1', value: { ...K1, id: 'k7' } }],
      [{ op: 'replace', part: 'claims', value: [] }],
      [{ op: 'replace', part: 'claim k1', value: 'not an object' }],
    ] satisfies ReviseEdit[][];
    for (const edits of refusals) {
      expect(applyDetailedDesignEdits(withClaims(), edits)).toHaveProperty('error');
    }
  });
});

describe('the revise merge', () => {
  it('carries every claim the envelope does not name from the base', () => {
    const base = withClaims();
    const merge = mergeRevise(detailedDesignContract, reviseOn(base), {
      base: { recordId: 'record-base', digest: payloadDigest(base) },
      edits: [{ op: 'replace', part: 'summary', value: ['Changed.'] }],
    });
    if (merge.kind !== 'merged') throw new Error(JSON.stringify(merge));
    expect(merge.payload['claims']).toEqual(CLAIMS);
    expect(submitDetailedDesignSchema.parse(merge.payload).claims).toEqual(CLAIMS);
  });

  it('adds, replaces and removes a claim by an envelope edit', () => {
    const base = withClaims();
    const merge = mergeRevise(detailedDesignContract, reviseOn(base), {
      base: { recordId: 'record-base', digest: payloadDigest(base) },
      edits: [
        { op: 'insert', part: 'claim k3', value: K3 },
        { op: 'replace', part: 'claim k2', value: { ...K2, expected: 'half-even' } },
        { op: 'delete', part: 'claim k1' },
      ],
      fixes: [{ part: 'claim k2', entries: ['f1'], reason: 'The default was misread.' }],
    });
    if (merge.kind !== 'merged') throw new Error(JSON.stringify(merge));
    const parsed = submitDetailedDesignSchema.parse(merge.payload);
    expect(parsed.claims).toEqual([{ ...K2, expected: 'half-even' }, K3]);
    expect(detailedDesignProtocol.whatChanged(base, parsed)).toEqual([
      'claim k2',
      'claim k3',
      'claim k1',
    ]);
  });

  it('refuses an edit to a claim the base does not have', () => {
    const base = withClaims();
    const merge = mergeRevise(detailedDesignContract, reviseOn(base), {
      base: { recordId: 'record-base', digest: payloadDigest(base) },
      edits: [{ op: 'delete', part: 'claim k9' }],
    });
    expect(merge).toMatchObject({ kind: 'refused' });
  });
});

describe('claimsOf — the framework’s one read of a delivery’s claims', () => {
  it('reads the detailed design’s claims, and none from one stored without them', () => {
    expect(claimsOf(detailedDesignProtocol, withClaims())).toEqual(CLAIMS);
    const without = omitting(withClaims(), 'claims');
    expect(claimsOf(detailedDesignProtocol, without)).toEqual([]);
  });

  it('reads none from every doer that has not adopted claims, a reviewer or no reader', () => {
    const payload = { claims: CLAIMS };
    // The high-level design adopted claims too (verified-review-cycle 11.1,
    // `solution-design-claims.spec.ts`), and the release plan (11.2, `release-plan-claims.spec.ts`).
    expect(claimsOf(solutionDesignProtocol as never, payload)).toEqual(CLAIMS);
    expect(claimsOf(releasePlanProtocol as never, payload)).toEqual(CLAIMS);
    for (const adapter of [developerProtocol]) {
      expect('claimsOf' in adapter).toBe(false);
      expect(claimsOf(adapter as never, payload)).toEqual([]);
    }
    expect(
      claimsOf({ side: 'reviewer', findingsOf: () => [], attestationsOf: () => [] }, payload),
    ).toEqual([]);
    expect(claimsOf(undefined, payload)).toEqual([]);
  });
});
