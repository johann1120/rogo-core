// Governance's `obligations` tool (model-step-tools 5.3): what a run owes, from the ledger contexts
// its gate judges with — a doer's list; a reviewer's rows owed now, with the producer's answer and
// locator, the confirms it carries owed no row, and an `upstreamConformance` skeleton.

import { describe, expect, it } from 'vitest';

import { responseLimitOf } from '../../../../src/agent-execution/core/ports/session-tool-pager.js';
import type { SessionToolContext } from '../../../../src/agent-execution/core/ports/session-tools.js';
import { bindEntry } from '../../../../src/agent-execution/core/run-tools/RunTools.port.js';
import type { DocumentProfileEntry } from '../../../../src/governance/core/document-driven-governance/profile.js';
import type { AttestationGateContext } from '../../../../src/governance/core/obligation-ledger/attestation-rule.js';
import { obligationLedgerFor } from '../../../../src/governance/core/obligation-ledger/ledger.js';
import type { RunObligations } from '../../../../src/governance/core/obligation-ledger/owed-view.js';
import { obligationsTool } from '../../../../src/governance/features/agent-tools/obligations.js';

const CTX = {} as SessionToolContext;

function entry(id: string): DocumentProfileEntry {
  return {
    id,
    title: `Title of ${id}`,
    description: 'A test document.',
    kind: 'rule',
    status: 'active',
    concerns: ['testing'],
    activities: {},
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    modality: 'must',
    evidence: 'cite_file',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: `_rogo/rules/${id}.md`,
    body: '## Statement\n\nThe thing holds.',
    bodySections: [],
    statement: 'The thing holds.',
    digest: 'abcd1234',
    matchedBy: ['solution_architect'],
  };
}

const LEDGER = obligationLedgerFor([entry('rule.one'), entry('rule.two')]);
const [ONE, TWO] = LEDGER.obligations.map((obligation) => obligation.id);

function call(obligations: RunObligations): Promise<Record<string, unknown>> {
  return bindEntry(obligationsTool, {
    obligations,
    responseLimit: responseLimitOf(20_000),
  }).handler({}, CTX) as Promise<Record<string, unknown>>;
}

const ATTESTATION: AttestationGateContext = {
  pathExists: null,
  producers: [
    {
      activityType: 'solution_architect',
      ledger: LEDGER,
      rows: [
        { documentId: 'rule.one', status: 'holds', locator: 'src/a.ts:3' },
        { documentId: 'rule.two', status: 'not_applicable', reason: 'none here' },
      ],
    },
  ],
};

describe('obligations', () => {
  it('a doer: its list as the gate holds it', async () => {
    const answer = await call({
      answers: { profile: null, ledger: LEDGER, pathExists: null, acceptedDecisionIds: [] },
      attestation: null,
    });
    expect(answer['attests']).toBeNull();
    expect(answer['owes']).toMatchObject({
      digest: LEDGER.digest,
      obligations: [
        { id: ONE, documentId: 'rule.one', level: 'must', evidence: 'cite_file' },
        { id: TWO, documentId: 'rule.two', level: 'must' },
      ],
    });
    expect(String(answer['says'])).toMatch(/You answer 2 obligation/u);
  });

  it("a reviewer: the rows owed now, the producer's answer and locator, and a skeleton", async () => {
    const answer = await call({ answers: null, attestation: ATTESTATION });
    expect(answer['owes']).toBeNull();
    expect(answer['attests']).toEqual({
      owed: [
        expect.objectContaining({
          activityType: 'solution_architect',
          id: ONE,
          answer: { status: 'holds', locator: 'src/a.ts:3', evidence: 'cite_file' },
        }),
        expect.objectContaining({
          id: TWO,
          answer: { status: 'not_applicable', locator: null, evidence: 'cite_file' },
        }),
      ],
      carried: [],
      upstreamConformance: [
        {
          activityType: 'solution_architect',
          documentId: 'rule.one',
          obligationId: ONE,
          assessment: 'confirmed | disputed',
          reason: '',
          locator: 'src/a.ts:3',
        },
        {
          activityType: 'solution_architect',
          documentId: 'rule.two',
          obligationId: TWO,
          assessment: 'confirmed | disputed',
          reason: '',
        },
      ],
    });
  });

  it('a confirm carried from an earlier round is owed no row', async () => {
    const carried = [
      { producer: 'solution_architect', obligationId: ONE ?? '', fromRecordId: 'r1', round: 1 },
    ];
    const answer = await call({ answers: null, attestation: { ...ATTESTATION, carried } });
    const attests = answer['attests'] as { owed: { id: string }[]; carried: unknown[] };
    expect(attests.owed.map((row) => row.id)).toEqual([TWO]);
    expect(attests.carried).toEqual(carried);
    expect(String(answer['says'])).toMatch(/1 confirm\(s\) you made earlier are carried/u);
  });

  it('a run with no list says so', async () => {
    expect(await call({ answers: null, attestation: null })).toMatchObject({
      owes: null,
      attests: null,
      says: 'This run owes no obligation list.',
    });
  });
});
