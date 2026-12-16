// The high-level design adopts claims (verified-review-cycle 11.1, as the detailed design did in
// 1.2/1.3): what exists today as typed claims, apart from what the design proposes. A design with
// claims round-trips through the schema, the rendered "Current behaviour" section of `design.md`,
// its parts (`claim <id>`, a `claim:<id>` anchor, the section anchor) and the revise merge; a
// design stored before claims renders and reads as it did. The framework then reads them as it
// reads any adopter's: the claim rule, the verifier's completion check, the checkpoint, the panel's
// consolidate mode, and a downstream delivery's `claim:solution_architect/<id>` catalogue.

import type { Claim, SubmitDesignInput } from '@rogo/api-schemas';
import { storedSubmitDesignSchema, submitDesignSchema } from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { solutionDesignConsolidateMode } from '../../../src/change-requests/core/activities/solution-design/consolidate.js';
import { solutionDesignContract } from '../../../src/change-requests/core/activities/solution-design/contract.js';
import { nullDesignPayload } from '../../../src/change-requests/core/activities/solution-design/null-payload.js';
import {
  applyDesignEdits,
  designPartsOf,
  designPartValue,
} from '../../../src/change-requests/core/activities/solution-design/parts.js';
import { renderDesignDocs } from '../../../src/change-requests/core/activities/solution-design/renderers.js';
import { solutionDesignProtocol } from '../../../src/change-requests/core/activities/solution-design/review-protocol.js';
import { claimsOf } from '../../../src/change-requests/core/review-protocol/adapter.js';
import { checkpointOf } from '../../../src/change-requests/core/review-protocol/checkpoint.js';
import { partsNamedBy } from '../../../src/change-requests/core/review-protocol/finding-target.js';
import { upstreamClaimDeliveries } from '../../../src/change-requests/core/structured-contract/claim-catalogue.js';
import { claimsToCheckOf } from '../../../src/change-requests/core/structured-contract/claim-rule.js';
import { statesClaims } from '../../../src/change-requests/core/structured-contract/completion/claim-verifier-check.js';
import { activityIoCompletionChecks } from '../../../src/change-requests/core/structured-contract/index.js';
import { protocolContractLookup } from '../../../src/change-requests/core/structured-contract/protocol-lookup.js';
import { mergeRevise } from '../../../src/change-requests/core/structured-contract/revise-merge.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';

beforeAll(() => {
  registerActivityContracts();
});

const K1: Claim = {
  id: 'k1',
  kind: 'exists',
  statement: 'The request pricer reads the run’s auth mode.',
  subject: { path: 'src/pricing/pricer.ts', symbol: 'authMode' },
  locators: ['src/pricing/pricer.ts:12'],
  expected: true,
};

const K2: Claim = {
  id: 'k2',
  kind: 'area',
  statement: 'The pricer’s folder is mapped to `harnesses`.',
  subject: { path: 'src/pricing/pricer.ts' },
  locators: [],
  expected: 'harnesses',
};

const CLAIMS: Claim[] = [K1, K2];

// The canned high-level design (the Null host's), with the claims.
function withClaims(claims: Claim[] = CLAIMS): SubmitDesignInput {
  return {
    ...nullDesignPayload('minimal', ['R1']),
    claims,
  };
}

function withoutClaims(): SubmitDesignInput {
  return nullDesignPayload('minimal', ['R1']);
}

function designMd(payload: SubmitDesignInput): string {
  const doc = renderDesignDocs({
    crNumber: 14,
    crSlug: 'claims',
    crTitle: 'Claims',
    revision: null,
    payload,
    today: '2026-11-04',
    coChange: { partners: [], commitsScanned: 0 },
    degraded: false,
  }).find((d) => d.relativePath.endsWith('/design/design.md'));
  if (doc === undefined) throw new Error('no design.md rendered');
  return doc.content;
}

describe('solution_design@1 with claims — schema and render', () => {
  it('parses a design with claims; one stored before them parses with none', () => {
    expect(submitDesignSchema.parse(withClaims()).claims).toEqual(CLAIMS);
    expect(storedSubmitDesignSchema.parse(withoutClaims()).claims).toBeUndefined();
  });

  it('refuses a claim id stated twice', () => {
    expect(submitDesignSchema.safeParse(withClaims([K1, { ...K2, id: 'k1' }])).success).toBe(false);
  });

  it('renders "Current behaviour" after the context, one row per claim; none without claims', () => {
    const md = designMd(withClaims());
    const current = md.indexOf('\n## Current behaviour\n');
    expect(current).toBeGreaterThan(md.indexOf('\n## Context\n'));
    expect(current).toBeLessThan(md.indexOf('\n## Goals\n'));
    expect(md).toContain(
      '| k1 | exists | The request pricer reads the run’s auth mode. | `src/pricing/pricer.ts` · `authMode` | present | `src/pricing/pricer.ts:12` |',
    );
    expect(md).toContain(
      '| k2 | area | The pricer’s folder is mapped to `harnesses`. | `src/pricing/pricer.ts` | `harnesses` | — |',
    );
    expect(designMd(withoutClaims())).not.toContain('## Current behaviour');
    expect(designMd(withClaims([]))).toContain('## Current behaviour\n\nNone stated.');
  });
});

describe('the claims as parts of the high-level design', () => {
  it('each claim is a part, `claim <id>`, with its value', () => {
    const payload = withClaims();
    expect(designPartsOf(payload)).toEqual(expect.arrayContaining(['claim k1', 'claim k2']));
    expect(designPartsOf(payload)).not.toContain('claims');
    expect(designPartValue(payload, 'claim k2')).toEqual(K2);
    expect(designPartsOf(withoutClaims()).some((part) => part.startsWith('claim '))).toBe(false);
  });

  it('a claim anchor and the section name the claim parts; another producer’s claim names none', () => {
    const reviewed = {
      recordId: 'r1',
      activityType: 'solution_architect',
      payload: withClaims(),
      adapter: solutionDesignProtocol,
    };
    expect(partsNamedBy('claim:k1', reviewed)).toEqual(['claim k1']);
    expect(partsNamedBy('claim:solution_architect/k2', reviewed)).toEqual(['claim k2']);
    expect(partsNamedBy('claim:detailed_design/k1', reviewed)).toEqual([]);
    expect(partsNamedBy('design#current-behaviour', reviewed)).toEqual(['claim k1', 'claim k2']);
    expect(partsNamedBy('k2', reviewed)).toEqual(['claim k2']);
  });

  it('an edit adds, replaces and removes a claim; whatChanged names each', () => {
    const base = submitDesignSchema.parse(withClaims());
    const k3: Claim = { ...K1, id: 'k3', subject: { path: 'src/pricing/rates.ts' } };
    const result = applyDesignEdits(base, [
      { op: 'insert', part: 'claim k3', value: k3 },
      { op: 'replace', part: 'claim k2', value: { ...K2, expected: 'models' } },
      { op: 'delete', part: 'claim k1' },
    ]);
    if ('error' in result) throw new Error(result.error);
    const next = submitDesignSchema.parse(result.payload);
    expect(next.claims).toEqual([{ ...K2, expected: 'models' }, k3]);
    expect(
      solutionDesignProtocol.whatChanged(base, next).toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(['claim k1', 'claim k2', 'claim k3']);
  });

  it('the revise merge carries every claim the envelope does not name', () => {
    const base = withClaims();
    const merge = mergeRevise(
      solutionDesignContract,
      {
        revise: {
          baseRecordId: 'record-base',
          baseDigest: payloadDigest(base),
          basePayload: base,
          failedList: [],
        },
      } as never,
      {
        base: { recordId: 'record-base', digest: payloadDigest(base) },
        edits: [{ op: 'replace', part: 'goals', value: ['Changed.'] }],
      },
    );
    if (merge.kind !== 'merged') throw new Error(JSON.stringify(merge));
    expect(submitDesignSchema.parse(merge.payload).claims).toEqual(CLAIMS);
  });
});

describe('the framework reads them as any adopter’s', () => {
  it('claimsOf, the claim rule and the verifier’s completion check; no judge (11.4)', () => {
    expect(claimsOf(solutionDesignProtocol, withClaims())).toEqual(CLAIMS);
    expect(claimsOf(solutionDesignProtocol, withoutClaims())).toEqual([]);
    expect(claimsToCheckOf(solutionDesignContract, withClaims())).toEqual(CLAIMS);
    expect(statesClaims(solutionDesignContract)).toBe(true);
    const ids = activityIoCompletionChecks(solutionDesignContract).map((check) => check.id);
    expect(ids).toContain('claim-verifier');
    expect(ids).not.toContain('obligation-judge');
  });

  it('a checkpoint holds each claim as a part', () => {
    const checkpoint = checkpointOf(
      {
        record: {
          id: 'r1',
          activityType: 'solution_architect',
          outputData: { contractId: 'solution_design@1' },
        },
        contract: { readPayload: (raw: unknown) => raw, reviewProtocol: solutionDesignProtocol },
        payload: withClaims(),
        entry: { side: 'doer', author: { activityType: 'solution_architect', memberKey: null } },
      } as never,
      { round: 1 },
    );
    expect(checkpoint.parts.map((part) => part.part)).toEqual(
      expect.arrayContaining(['claim k1', 'claim k2']),
    );
  });

  it('the panel’s consolidate mode lists a member’s claims among its items and reads them', () => {
    const items = solutionDesignConsolidateMode.itemsOf(withClaims());
    expect(items.filter((item) => item.id.startsWith('claim:')).map((item) => item.id)).toEqual([
      'claim:exists:src/pricing/pricer.ts#authMode',
      'claim:area:src/pricing/pricer.ts',
    ]);
    expect(solutionDesignConsolidateMode.claimsOf?.(withClaims())).toEqual(CLAIMS);
    expect(
      solutionDesignConsolidateMode
        .itemsOf(withoutClaims())
        .some((item) => item.id.startsWith('claim:')),
    ).toBe(false);
  });

  it('a later delivery’s catalogue holds them as `solution_architect/<id>`', () => {
    const [delivery, ...rest] = upstreamClaimDeliveries(
      {
        solution_architect: {
          contractId: 'solution_design@1',
          payload: withClaims(),
          documents: ['_rogo/change-requests/CR-14-claims/design/design.md'],
        },
        design_triage: { contractId: 'design_triage@1', payload: {} },
      },
      protocolContractLookup,
      'detailed_design',
    );
    expect(rest).toEqual([]);
    expect(delivery?.producer).toBe('solution_architect');
    expect(delivery?.claims.map((claim) => claim.id)).toEqual(['k1', 'k2']);
  });
});
