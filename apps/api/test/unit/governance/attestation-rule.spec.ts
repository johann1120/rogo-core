// The attestation gate rule (audit-pipeline Phase 7) — one test per
// rejection reason, the tri-state locator re-check, and the producers read
// off a review's prior outputs. Since in-session-doer-validation 6.1–6.2, an agent's confirm
// carries its own evidence: a reason always, a locator on a producer's `holds`, checked like a
// doer's.

import type { Obligation, ObligationLedger, UpstreamConformance } from '@rogo/api-schemas';
import { upstreamConformanceSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import type {
  DocumentProfile,
  ProducerJudgeCall,
} from '../../../src/governance/core/document-driven-governance/profile.js';
import type {
  AttestationGateContext,
  AttestedProducer,
  ProducerConformanceRow,
} from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import {
  attestationContextFor,
  attestationFindings,
  attestationReason,
  blockingClaimsOf,
  claimsNotOwed,
  judgeCallsOn,
  ledgerDeliveredTo,
  owedAttestations,
  producerLedgersOf,
  producersOf,
  renderAttestationFinding,
  stampAttestationVerification,
} from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import { cannedAttestations } from '../../../src/governance/core/obligation-ledger/canned.js';
import { ledgerDigestOf } from '../../../src/governance/core/obligation-ledger/ledger.js';
import { ledgerContextOf } from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';

function producerRow(over: Partial<ProducerConformanceRow> = {}): ProducerConformanceRow {
  return {
    documentId: 'rule.logger-only',
    status: 'holds',
    locator: 'src/logger.ts',
    severity: 'blocking',
    evidence: 'cite_file',
    verified: 'checked',
    ...over,
  };
}

function ctx(over: Partial<AttestationGateContext> = {}): AttestationGateContext {
  return {
    producers: [{ activityType: 'solution_architect', rows: [producerRow()] }],
    pathExists: (p) => p === 'src/logger.ts',
    ...over,
  };
}

// A confirm as every one was before 6.1: no reason, no locator.
const BARE: UpstreamConformance = {
  documentId: 'rule.logger-only',
  activityType: 'solution_architect',
  assessment: 'confirmed',
};

const CONFIRMED: UpstreamConformance = {
  ...BARE,
  reason: 'src/logger.ts is the only module that writes to stdout',
  locator: 'src/logger.ts',
};

const DISPUTED_BARE: UpstreamConformance = { ...BARE, assessment: 'disputed' };

describe('attestationReason', () => {
  it('passes when no producer filed a row — nothing to attest', () => {
    expect(attestationReason([], ctx({ producers: [] }), true)).toBeNull();
  });

  it('passes when every blocking producer row is confirmed', () => {
    expect(attestationReason([CONFIRMED], ctx(), true)).toBeNull();
  });

  it('rejects a missing attestation for a blocking producer row, naming it', () => {
    const reason = attestationReason([], ctx(), true);
    expect(reason).toContain('solution_architect:rule.logger-only');
    expect(reason).toContain('missing');
    expect(reason).toContain('re-submit');
  });

  it('owes nothing for an advisory row, or a row with no known severity', () => {
    const producers = [
      {
        activityType: 'solution_architect',
        rows: [
          producerRow({ documentId: 'std.naming', severity: 'advisory' }),
          producerRow({ documentId: 'old.row', severity: undefined }),
        ],
      },
    ];
    expect(attestationReason([], ctx({ producers }), true)).toBeNull();
  });

  it('rejects a row naming a claim no producer filed', () => {
    const reason = attestationReason(
      [CONFIRMED, { ...CONFIRMED, documentId: 'rule.ghost' }],
      ctx(),
      true,
    );
    expect(reason).toContain('rule.ghost');
    expect(reason).toContain('no producer filed');
    // model-step-tools 2.6: and names the rows there are to attest.
    expect(reason).toContain('one of `solution_architect:rule.logger-only`');
  });

  it('rejects a row naming the wrong producer for a real document', () => {
    const reason = attestationReason(
      [{ ...CONFIRMED, activityType: 'release_planner' }],
      ctx(),
      true,
    );
    expect(reason).toContain('release_planner:rule.logger-only');
  });

  it('rejects a dispute without a reason', () => {
    const reason = attestationReason([DISPUTED_BARE], ctx(), false);
    expect(reason).toContain('no reason');
  });

  it('rejects a confirmation of a holds whose cited path no longer exists, naming the path', () => {
    const reason = attestationReason([CONFIRMED], ctx({ pathExists: () => false }), true);
    expect(reason).toContain('src/logger.ts');
    expect(reason).toContain('does not exist');
  });

  it('does not re-check the locator when there is no snapshot (tri-state, not checked)', () => {
    expect(attestationReason([CONFIRMED], ctx({ pathExists: null }), true)).toBeNull();
  });

  it('checks only the path half of a path:line locator, and only cite_file holds', () => {
    const producers = [
      {
        activityType: 'solution_architect',
        rows: [
          producerRow({ locator: 'src/logger.ts:42' }),
          producerRow({ documentId: 'rule.tested', evidence: 'name_test', locator: 'logger.spec' }),
          producerRow({ documentId: 'rule.waived', status: 'waived', locator: undefined }),
        ],
      },
    ];
    const rows: UpstreamConformance[] = [
      CONFIRMED,
      { ...CONFIRMED, documentId: 'rule.tested', locator: 'logger.spec' },
      { ...BARE, documentId: 'rule.waived', reason: 'dec-7 waives the logger rule here' },
    ];
    expect(attestationReason(rows, ctx({ producers }), true)).toBeNull();
  });

  it('rejects a dispute on an approving verdict; a revising verdict may dispute', () => {
    const disputed: UpstreamConformance = {
      ...CONFIRMED,
      assessment: 'disputed',
      reason: 'the cited file no longer wraps the logger',
    };
    expect(attestationReason([disputed], ctx(), true)).toContain('approves while disputing');
    expect(attestationReason([disputed], ctx(), false)).toBeNull();
  });

  it('is exhaustive across several producers', () => {
    const producers = [
      { activityType: 'solution_architect', rows: [producerRow()] },
      { activityType: 'release_planner', rows: [producerRow({ documentId: 'rule.plan' })] },
    ];
    const reason = attestationReason([CONFIRMED], ctx({ producers }), true);
    expect(reason).toContain('release_planner:rule.plan');
    expect(reason).not.toContain('solution_architect:rule.logger-only');
  });
});

describe('producersOf', () => {
  it('reads the hoisted, stamped rows of a record written since Phase 2', () => {
    const producers = producersOf({
      solution_architect: {
        payload: { documentConformance: [{ documentId: 'raw', status: 'holds' }] },
        documentConformance: [producerRow()],
      },
      design_triage: { payload: {} },
    });
    expect(producers).toEqual([
      { activityType: 'solution_architect', rows: [producerRow()], ledger: null },
    ]);
  });

  it('falls back to the raw payload rows of an older record, which carry no severity', () => {
    const producers = producersOf({
      release_planner: {
        payload: {
          documentConformance: [{ documentId: 'rule.plan', status: 'holds', locator: 'x' }],
        },
      },
    });
    expect(producers).toEqual([
      {
        activityType: 'release_planner',
        rows: [{ documentId: 'rule.plan', status: 'holds', locator: 'x' }],
        ledger: null,
      },
    ]);
  });

  it('skips outputs with no rows, and rows that are not conformance rows', () => {
    expect(
      producersOf({
        request_intake: { payload: { summary: 'x' } },
        broken: { documentConformance: [{ nope: true }] },
        empty: { documentConformance: [] },
      }),
    ).toEqual([]);
  });
});

// review-gate-robustness 4b — prod CR-1's plan reviewer was given 12 of 20
// blocking documents and refused 2–4 times per review for not attesting the
// planner's claims about the other 8.
describe('attestation is owed only for delivered documents', () => {
  const PLANNER = 'release_planner';
  const producers = [
    {
      activityType: PLANNER,
      rows: [producerRow(), producerRow({ documentId: 'arch.onion-layers', locator: 'src/x.ts' })],
    },
  ];
  const confirmedDelivered: UpstreamConformance = { ...CONFIRMED, activityType: PLANNER };

  it('owes no row for a claim on a document the reviewer was not given', () => {
    const c = ctx({ producers, delivered: new Set(['rule.logger-only']) });
    expect(attestationReason([confirmedDelivered], c, true)).toBeNull();
  });

  it('names that claim as not owed, so it is never silently passed', () => {
    const c = ctx({ producers, delivered: new Set(['rule.logger-only']) });
    expect(claimsNotOwed(c)).toEqual([{ activityType: PLANNER, documentId: 'arch.onion-layers' }]);
  });

  it('still owes every delivered claim', () => {
    const c = ctx({ producers, delivered: new Set(['rule.logger-only', 'arch.onion-layers']) });
    expect(attestationReason([confirmedDelivered], c, true)).toContain(
      'release_planner:arch.onion-layers',
    );
    expect(claimsNotOwed(c)).toEqual([]);
  });

  it('with no profile, every blocking claim is owed as before', () => {
    const c = ctx({ producers, delivered: null });
    expect(attestationReason([confirmedDelivered], c, true)).toContain(
      'release_planner:arch.onion-layers',
    );
    expect(claimsNotOwed(c)).toEqual([]);
  });

  it("reads the delivered ids off the reviewer's profile", () => {
    const priorOutputs = {
      [PLANNER]: { documentConformance: producers[0]?.rows ?? [] },
    };
    const profile = {
      schemaVersion: 1 as const,
      profileDigest: 'abcd',
      warnings: [],
      truncated: [],
      entries: [{ id: 'rule.logger-only' }],
    } as unknown as DocumentProfile;
    const c = attestationContextFor(priorOutputs, profile, null);
    expect([...(c.delivered ?? [])]).toEqual(['rule.logger-only']);
    expect(attestationContextFor(priorOutputs, undefined, null).delivered).toBeNull();
  });

  it('flattens the blocking claims a reviewer ranks first (4a)', () => {
    const priorOutputs = {
      [PLANNER]: {
        documentConformance: [
          producerRow(),
          producerRow({ documentId: 'rule.advisory', severity: 'advisory' }),
        ],
      },
    };
    expect(blockingClaimsOf(priorOutputs)).toEqual([
      { activityType: PLANNER, documentId: 'rule.logger-only' },
    ]);
  });
});

// in-session-doer-validation 6.1–6.2 — a reviewer's `confirmed` carries its own evidence.
describe("an agent's confirm carries its own evidence", () => {
  function obligation(over: Partial<Obligation> & Pick<Obligation, 'id' | 'n'>): Obligation {
    return {
      documentId: 'check.gate',
      text: 'The gate holds.',
      level: 'must',
      evidence: 'cite_file',
      digest: 'abcd1234',
      ...over,
    };
  }
  const OBLIGATIONS: Obligation[] = [
    obligation({ id: 'check.gate#1', n: 1 }),
    obligation({ id: 'check.gate#2', n: 2, evidence: 'quote_line' }),
    obligation({ id: 'check.gate#3', n: 3 }),
    obligation({ id: 'check.gate#4', n: 4, level: 'explain', evidence: 'none' }),
    obligation({ id: 'rule.waived#1', documentId: 'rule.waived', n: 1 }),
  ];
  const LEDGER: ObligationLedger = {
    digest: ledgerDigestOf(OBLIGATIONS),
    obligations: OBLIGATIONS,
  };
  const ANSWERS: ProducerConformanceRow[] = [
    {
      documentId: 'check.gate',
      status: 'holds',
      items: [
        { n: 1, status: 'holds', locator: 'src/gate.ts:2' },
        { n: 2, status: 'holds', locator: 'src/gate.ts:3 — return null;' },
        { n: 3, status: 'not_applicable', reason: 'no id changes' },
        { n: 4, status: 'holds' },
      ],
    },
    { documentId: 'rule.waived', status: 'waived', decisionId: 'dec-7' },
  ];
  const FILE = 'export function gate() {\n  const reason = check();\n  return null;\n}\n';
  const PRODUCER: AttestedProducer = { activityType: 'developer', rows: ANSWERS, ledger: LEDGER };

  function gateCtx(over: Partial<AttestationGateContext> = {}): AttestationGateContext {
    return {
      producers: [PRODUCER],
      pathExists: (relPath) => relPath === 'src/gate.ts',
      contents: new Map([['src/gate.ts', FILE]]),
      ...over,
    };
  }

  function row(id: string, over: Partial<UpstreamConformance> = {}): UpstreamConformance {
    return {
      documentId: id.slice(0, id.indexOf('#')),
      obligationId: id,
      activityType: 'developer',
      assessment: 'confirmed',
      reason: 'checked against the obligation',
      ...over,
    };
  }

  // Every owed obligation confirmed, each as the rule asks.
  const GOOD: UpstreamConformance[] = [
    row('check.gate#1', { locator: 'src/gate.ts:2' }),
    row('check.gate#2', { locator: 'src/gate.ts:3 — return null;' }),
    row('check.gate#3', { reason: 'the diff changes no id, so the id set is untouched' }),
    row('check.gate#4'),
    row('rule.waived#1', { reason: 'dec-7 is accepted and covers this module' }),
  ];

  function replaced(id: string, replacement: UpstreamConformance): UpstreamConformance[] {
    return GOOD.map((entry) => (entry.obligationId === id ? replacement : entry));
  }

  function rules(rows: readonly UpstreamConformance[], c = gateCtx()): string[] {
    return attestationFindings(rows, c, true).map((finding) => finding.rule);
  }

  it('passes every confirm with its reason, and its locator on a holds', () => {
    expect(attestationFindings(GOOD, gateCtx(), true)).toEqual([]);
  });

  it('refuses a confirm without a reason, whatever the producer answered, naming the answer', () => {
    const rows = GOOD.map((entry) =>
      entry.obligationId === 'check.gate#4' ? entry : { ...entry, reason: '  ' },
    );
    const findings = attestationFindings(rows, gateCtx(), true);
    expect(findings).toEqual([
      {
        rule: 'attestation_confirm_reason_missing',
        rows: [
          { ...ref('check.gate#1'), answered: 'holds' },
          { ...ref('check.gate#2'), answered: 'holds' },
          { ...ref('check.gate#3'), answered: 'not_applicable' },
          { ...ref('rule.waived#1'), answered: 'waived' },
        ],
      },
    ]);
    const [only] = findings;
    const text = only === undefined ? '' : renderAttestationFinding(only);
    expect(text).toContain('gives no reason');
    expect(text).toContain('developer:check.gate#3 (the producer answered not_applicable)');
    expect(text).toContain('the accepted decision it rests on');
    expect(text).toContain('re-submit');
  });

  it("refuses a confirmed holds without a locator of the reviewer's own", () => {
    const unlocated: UpstreamConformance = {
      ...ref('check.gate#1'),
      assessment: 'confirmed',
      reason: 'read it',
    };
    const findings = attestationFindings(replaced('check.gate#1', unlocated), gateCtx(), true);
    expect(findings).toEqual([
      {
        rule: 'attestation_confirm_locator_missing',
        rows: [{ ...ref('check.gate#1'), evidence: 'cite_file' }],
      },
    ]);
    const [only] = findings;
    expect(only === undefined ? '' : renderAttestationFinding(only)).toContain('where you looked');
  });

  it('passes a confirmed not_applicable and waived with a reason and no locator; a holds with no evidence kind needs none', () => {
    const rows = [row('check.gate#3'), row('check.gate#4'), row('rule.waived#1')];
    expect(attestationFindings(rows, gateCtx(), true)).toEqual([
      expect.objectContaining({ rule: 'attestation_missing' }),
    ]);
    expect(rules(GOOD)).toEqual([]);
  });

  it('refuses a reviewer locator whose path is not in the worktree', () => {
    const rows = replaced('check.gate#1', row('check.gate#1', { locator: 'src/moved.ts:2' }));
    const findings = attestationFindings(rows, gateCtx(), true);
    expect(findings).toEqual([
      {
        rule: 'attestation_locator_unresolved',
        rows: [{ ...ref('check.gate#1'), locator: 'src/moved.ts:2' }],
      },
    ]);
    const [only] = findings;
    expect(only === undefined ? '' : renderAttestationFinding(only)).toContain(
      'does not exist in the worktree under review',
    );
  });

  it('leaves a locator echoing a stale producer citation to the stale-locator rule', () => {
    const c = gateCtx({ pathExists: () => false, contents: new Map() });
    const findings = attestationFindings(GOOD, c, true);
    // #1 echoes the producer's stale `cite_file` path: one finding, the stale one. #2's producer
    // cites by quote, which the stale rule does not re-check, so the reviewer's own path is.
    expect(findings).toEqual([
      {
        rule: 'attestation_stale_locator',
        rows: [{ ...ref('check.gate#1'), locator: 'src/gate.ts:2' }],
      },
      {
        rule: 'attestation_locator_unresolved',
        rows: [{ ...ref('check.gate#2'), locator: 'src/gate.ts:3 — return null;' }],
      },
    ]);
  });

  it('refuses a reviewer line past the end of the file', () => {
    const rows = replaced('check.gate#1', row('check.gate#1', { locator: 'src/gate.ts:40' }));
    const findings = attestationFindings(rows, gateCtx(), true);
    expect(findings).toEqual([
      {
        rule: 'attestation_locator_line_out_of_range',
        rows: [{ ...ref('check.gate#1'), locator: 'src/gate.ts:40', line: 40, lineCount: 4 }],
      },
    ]);
    const [only] = findings;
    expect(only === undefined ? '' : renderAttestationFinding(only)).toContain('has 4 lines');
  });

  it('refuses a reviewer quote that is not at its line, re-emitting the line, and one not of the form', () => {
    const mismatched = replaced(
      'check.gate#2',
      row('check.gate#2', { locator: 'src/gate.ts:3 — return reason;' }),
    );
    const findings = attestationFindings(mismatched, gateCtx(), true);
    expect(findings).toEqual([
      {
        rule: 'attestation_locator_quote_mismatch',
        rows: [
          {
            ...ref('check.gate#2'),
            locator: 'src/gate.ts:3 — return reason;',
            line: 3,
            actual: 'return null;',
          },
        ],
      },
    ]);
    const [only] = findings;
    expect(only === undefined ? '' : renderAttestationFinding(only)).toContain(
      'which reads: "return null;"',
    );
    const malformed = replaced('check.gate#2', row('check.gate#2', { locator: 'src/gate.ts' }));
    expect(rules(malformed)).toEqual(['attestation_locator_quote_malformed']);
  });

  it("checks an echo of the producer's locator against the file as it is now", () => {
    const moved = 'export function gate() {\n  return check();\n}\n';
    expect(rules(GOOD, gateCtx({ contents: new Map([['src/gate.ts', moved]]) }))).toEqual([
      'attestation_locator_quote_mismatch',
    ]);
  });

  it('a failed read is not checked: no finding, and nothing stamped checked', () => {
    const c = gateCtx({ contents: new Map([['src/gate.ts', null]]) });
    expect(rules(GOOD, c)).toEqual([]);
    const stamped = stampAttestationVerification(GOOD, c);
    expect(stamped.map((entry) => entry.verified)).toEqual([
      'not_checked',
      'not_checked',
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('stamps checked on a reviewer locator that passed; a row citing nothing carries no verified', () => {
    const stamped = stampAttestationVerification(GOOD, gateCtx());
    expect(stamped.map((entry) => entry.verified)).toEqual([
      'checked',
      'checked',
      undefined,
      undefined,
      undefined,
    ]);
    const bare = replaced('check.gate#1', row('check.gate#1', { locator: 'src/gate.ts' }));
    expect(stampAttestationVerification(bare, gateCtx())[0]?.verified).toBe('checked');
    const unread = gateCtx({ pathExists: null, contents: new Map() });
    expect(stampAttestationVerification(bare, unread)[0]?.verified).toBe('not_checked');
    expect(rules(bare, unread)).toEqual([]);
  });

  it("holds a person's attestation to what it was before: no reason, no locator, no locator check", () => {
    const rows = GOOD.map((entry) => ({ ...withoutEvidence(entry), locator: 'src/gone.ts:9' }));
    expect(attestationFindings(rows, gateCtx(), true, false)).toEqual([]);
    const bare = rows.map((entry) => withoutEvidence(entry));
    expect(attestationFindings(bare, gateCtx(), true, false)).toEqual([]);
  });

  it('parses a stored attestation without a reason or locator; the schema bounds the reason', () => {
    expect(upstreamConformanceSchema.safeParse(BARE).success).toBe(true);
    expect(upstreamConformanceSchema.safeParse({ ...BARE, reason: 'x'.repeat(501) }).success).toBe(
      false,
    );
  });

  it("the canned attestation meets the rule: the hermetic reason, the producer's locator on a holds", () => {
    const canned = cannedAttestations(ledgerContextOf({ attestation: gateCtx() }));
    expect(attestationFindings(canned, gateCtx(), true)).toEqual([]);
    expect(canned.map((entry) => entry.locator)).toEqual([
      'src/gate.ts:2',
      'src/gate.ts:3 — return null;',
      undefined,
      undefined,
      undefined,
    ]);
    expect(new Set(canned.map((entry) => entry.reason)).size).toBe(1);
    expect(canned[0]?.reason).toContain('hermetic');
  });

  // The confirm of `id` with its reason left out.
  function unreasoned(id: string): UpstreamConformance[] {
    const entry = GOOD.find((candidate) => candidate.obligationId === id);
    if (entry === undefined) throw new Error(id);
    return replaced(id, { ...entry, reason: '' });
  }

  // The producer's output as the reviewer's prior outputs carry it: its stamped rows and list,
  // and the delivery's `validation` summary (5.6, `deliveredValidation`).
  function priorWith(validation: unknown): Record<string, Record<string, unknown>> {
    return {
      developer: {
        documentConformance: ANSWERS,
        obligationLedger: LEDGER,
        ...(validation !== undefined && { validation }),
      },
    };
  }

  // in-session-doer-validation 6.3 — the independent judge's `contradicts` on a producer's answer
  // reaches the reviewer from the producer's output (`validation`, 5.6), and a `confirmed` over it
  // gives its reason: an agent's and a person's alike. Only `contradicts` is held to it.
  describe("a confirm over the judge's contradicts", () => {
    const SENTENCE = 'Line 2 calls check() and keeps its reason; nothing is gated on it.';
    const QUOTE = 'const reason = check();';
    const CONTRADICTS: ProducerJudgeCall = {
      obligationId: 'check.gate#1',
      call: 'contradicts',
      sentence: SENTENCE,
      quote: QUOTE,
      reply: null,
      dropped: false,
    };
    const UNSUPPORTED: ProducerJudgeCall = {
      obligationId: 'check.gate#2',
      call: 'unsupported',
      sentence: 'The quoted line returns; it does not show the gate.',
      quote: null,
      reply: null,
      dropped: false,
    };

    function judged(...calls: ProducerJudgeCall[]): AttestationGateContext {
      return gateCtx({ producers: [{ ...PRODUCER, judgeCalls: calls }] });
    }

    it("refuses an agent's confirm without a reason, naming the judge's call, sentence and quote — one finding", () => {
      const findings = attestationFindings(unreasoned('check.gate#1'), judged(CONTRADICTS), true);
      expect(findings).toEqual([
        {
          rule: 'attestation_contradicted_confirm_reason_missing',
          rows: [{ ...ref('check.gate#1'), sentence: SENTENCE, quote: QUOTE, dropped: false }],
        },
      ]);
      const [only] = findings;
      const text = only === undefined ? '' : renderAttestationFinding(only);
      expect(text).toBe(
        [
          'upstreamConformance confirms what the independent judge called contradicts, but gives no reason:',
          `- developer:check.gate#1, the judge said: ${JSON.stringify(SENTENCE)}, quoting ${JSON.stringify(QUOTE)}`,
          "A confirm over the judge's contradicts says why the answer holds anyway: what you checked at the location, and what the judge's reading misses. If the judge is right, dispute the row instead, saying what does not hold. Add the reason, then re-submit.",
        ].join('\n'),
      );
    });

    it("refuses a person's confirm without a reason on a contradicted answer, and nothing else it leaves out", () => {
      const person = [withoutEvidence(row('check.gate#1')), withoutEvidence(row('check.gate#2'))];
      expect(attestationFindings(person, judged(CONTRADICTS, UNSUPPORTED), true, false)).toEqual([
        {
          rule: 'attestation_contradicted_confirm_reason_missing',
          rows: [{ ...ref('check.gate#1'), sentence: SENTENCE, quote: QUOTE, dropped: false }],
        },
      ]);
      // A one-click approval attests nothing, and owes nothing.
      expect(attestationFindings([], judged(CONTRADICTS), true, false)).toEqual([]);
    });

    it('accepts the confirm with a reason — an agent with its locator, a person with the reason alone', () => {
      expect(attestationFindings(GOOD, judged(CONTRADICTS), true)).toEqual([]);
      const person = [{ ...withoutEvidence(row('check.gate#1')), reason: 'the gate reads reason' }];
      expect(attestationFindings(person, judged(CONTRADICTS), true, false)).toEqual([]);
    });

    it('a dispute of a contradicted answer is held only to the dispute rules', () => {
      const disputed = replaced(
        'check.gate#1',
        row('check.gate#1', { assessment: 'disputed', reason: 'the judge is right' }),
      );
      expect(rules(disputed, judged(CONTRADICTS))).toEqual([]);
    });

    it('an unsupported answer is attested as today: an agent owes its reason as for any confirm, a person nothing', () => {
      expect(attestationFindings(unreasoned('check.gate#2'), judged(UNSUPPORTED), true)).toEqual([
        {
          rule: 'attestation_confirm_reason_missing',
          rows: [{ ...ref('check.gate#2'), answered: 'holds' }],
        },
      ]);
      const person = [withoutEvidence(row('check.gate#2'))];
      expect(attestationFindings(person, judged(UNSUPPORTED), true, false)).toEqual([]);
    });

    it('a call a follow-up bound kept from the producer is held to it too, and the denial says so', () => {
      const dropped = { ...CONTRADICTS, sentence: null, quote: null, dropped: true };
      const findings = attestationFindings(unreasoned('check.gate#1'), judged(dropped), true);
      expect(findings.map((finding) => finding.rule)).toEqual([
        'attestation_contradicted_confirm_reason_missing',
      ]);
      const [only] = findings;
      expect(only === undefined ? '' : renderAttestationFinding(only)).toContain(
        '- developer:check.gate#1, the judge gave no sentence (the producer was never shown this call)',
      );
    });

    it('a producer with no calls is unchanged', () => {
      expect(rules(unreasoned('check.gate#1'))).toEqual(['attestation_confirm_reason_missing']);
      expect(
        attestationFindings([withoutEvidence(row('check.gate#1'))], gateCtx(), true, false),
      ).toEqual([]);
    });

    const VALIDATION = {
      version: 1,
      judge: {
        rounds: 1,
        calls: 1,
        answers: [
          judgement({
            obligationId: 'check.gate#1',
            locator: 'src/gate.ts:2',
            result: 'contradicts',
            call: 'contradicts',
            sentence: SENTENCE,
            quote: QUOTE,
            reply: 'check() is the gate: it throws',
          }),
          judgement({
            obligationId: 'check.gate#2',
            locator: 'src/gate.ts:3 — return null;',
            result: 'supports',
            call: 'supports',
            sentence: 'It returns null.',
          }),
        ],
      },
      readyCheck: [],
      droppedFollowUps: [],
    };

    it("reads the calls off the producer's validation summary, into the gate's context", () => {
      const calls = [{ ...CONTRADICTS, reply: 'check() is the gate: it throws' }];
      expect(producersOf(priorWith(VALIDATION))).toEqual([
        { activityType: 'developer', rows: ANSWERS, ledger: LEDGER, judgeCalls: calls },
      ]);
      expect(producerLedgersOf(priorWith(VALIDATION))).toEqual([
        { activityType: 'developer', ledger: LEDGER, judgeCalls: calls },
      ]);
      const c = {
        ...attestationContextFor(priorWith(VALIDATION), null, gateCtx().pathExists),
        contents: new Map([['src/gate.ts', FILE]]),
      };
      expect(rules(unreasoned('check.gate#1'), c)).toEqual([
        'attestation_contradicted_confirm_reason_missing',
      ]);
    });

    it('keeps a dropped call with its call, and drops supports, not_checked and a call on another answer', () => {
      const answers = [
        judgement({
          obligationId: 'check.gate#1',
          locator: 'src/gate.ts:2',
          result: 'dropped',
          call: 'unsupported',
          reason: 'host',
        }),
        // A call made on an earlier answer than the one the rows carry.
        judgement({
          obligationId: 'check.gate#2',
          locator: 'src/gate.ts:9 — return reason;',
          result: 'contradicts',
          call: 'contradicts',
        }),
        // A `not_applicable` item: no call is on it.
        judgement({ obligationId: 'check.gate#3', locator: 'x', result: 'contradicts' }),
        judgement({ obligationId: 'check.gate#9', locator: 'x', result: 'contradicts' }),
        judgement({
          obligationId: 'check.gate#1',
          locator: 'src/gate.ts:2',
          result: 'not_checked',
        }),
        { obligationId: 'check.gate#1' },
      ];
      const [producer] = producersOf(priorWith({ ...VALIDATION, judge: { answers } }));
      expect(producer?.judgeCalls).toEqual([
        {
          obligationId: 'check.gate#1',
          call: 'unsupported',
          sentence: null,
          quote: null,
          reply: null,
          dropped: true,
        },
      ]);
    });

    it('an output from before 5.6, or a summary of another shape, carries no calls', () => {
      for (const validation of [
        undefined,
        null,
        'x',
        { judge: null },
        { judge: { answers: 'x' } },
      ]) {
        expect(producersOf(priorWith(validation))).toEqual([
          { activityType: 'developer', rows: ANSWERS, ledger: LEDGER },
        ]);
      }
      // A producer without a list carries none, whatever its summary says.
      const [legacy] = producersOf({
        solution_architect: { documentConformance: [producerRow()], validation: VALIDATION },
      });
      expect(legacy).toEqual({
        activityType: 'solution_architect',
        rows: [producerRow()],
        ledger: null,
      });
    });

    it('narrows the calls with the list a reviewer owes', () => {
      const narrowed = ledgerDeliveredTo(LEDGER, new Set(['rule.waived']));
      expect(judgeCallsOn([CONTRADICTS, UNSUPPORTED], narrowed)).toEqual([]);
      expect(judgeCallsOn([CONTRADICTS, UNSUPPORTED], LEDGER)).toEqual([CONTRADICTS, UNSUPPORTED]);
    });
  });
});

// One answer of a producer's `validation` summary (5.6, `DeliveredJudgement`) on check.gate.
function judgement(over: Record<string, unknown>): Record<string, unknown> {
  return {
    documentId: 'check.gate',
    level: 'must',
    workDigest: 'abcdef0123456789',
    round: 1,
    ...over,
  };
}

function ref(id: string): { activityType: string; documentId: string; obligationId: string } {
  return { activityType: 'developer', documentId: id.slice(0, id.indexOf('#')), obligationId: id };
}

// The row as every confirm was before 6.1: no reason, no locator.
function withoutEvidence(entry: UpstreamConformance): UpstreamConformance {
  return {
    documentId: entry.documentId,
    activityType: entry.activityType,
    assessment: entry.assessment,
    ...(entry.obligationId !== undefined && { obligationId: entry.obligationId }),
  };
}

// in-session-doer-validation 9.2 — a phase's code review re-attests the design's list against the
// diff, and owes of it only the obligations on documents its own slice delivers.
// A confirm of one obligation on the design's list, with its reason and locator.
function designRow(id: string): UpstreamConformance {
  return {
    documentId: id.slice(0, id.indexOf('#')),
    obligationId: id,
    activityType: 'solution_architect',
    assessment: 'confirmed',
    reason: 'the phase writes through the logger',
    locator: id === 'rule.logger#1' ? 'src/logger.ts' : 'src/harness.ts',
  };
}

// One obligation of a stamped list, its document the part of its id before `#`.
function obligation(over: Partial<Obligation> & Pick<Obligation, 'id' | 'n'>): Obligation {
  return {
    documentId: over.id.slice(0, over.id.indexOf('#')),
    text: 'It holds.',
    level: 'must',
    evidence: 'cite_file',
    digest: `d${String(over.n).padStart(7, '0')}`,
    ...over,
  };
}

describe("a producer's list is owed on the documents delivered to the reviewer", () => {
  const OBLIGATIONS: Obligation[] = [
    obligation({ id: 'rule.logger#1', n: 1 }),
    obligation({ id: 'check.harness#9', n: 9 }),
    obligation({ id: 'check.harness#10', n: 10, level: 'guideline' }),
  ];
  const DESIGN: ObligationLedger = {
    digest: ledgerDigestOf(OBLIGATIONS),
    obligations: OBLIGATIONS,
  };
  const ANSWERS: ProducerConformanceRow[] = [
    { documentId: 'rule.logger', status: 'holds', locator: 'src/logger.ts' },
    {
      documentId: 'check.harness',
      status: 'holds',
      items: [{ n: 9, status: 'holds', locator: 'src/harness.ts' }],
    },
  ];
  const ARCHITECT: AttestedProducer = {
    activityType: 'solution_architect',
    rows: ANSWERS,
    ledger: DESIGN,
  };
  // The phase's diff reaches the logger rule only.
  const DELIVERED = new Set(['rule.logger']);
  const NARROWED = ledgerDeliveredTo(DESIGN, DELIVERED);

  function gateCtx(over: Partial<AttestationGateContext> = {}): AttestationGateContext {
    return {
      producers: [ARCHITECT],
      pathExists: (relPath) => relPath === 'src/logger.ts' || relPath === 'src/harness.ts',
      delivered: DELIVERED,
      shown: { solution_architect: NARROWED.digest },
      ...over,
    };
  }

  it('narrows the list to the delivered documents, under the digest of what it keeps', () => {
    expect(NARROWED.obligations.map((o) => o.id)).toEqual(['rule.logger#1']);
    expect(NARROWED.digest).toBe(ledgerDigestOf(NARROWED.obligations));
    expect(NARROWED.digest).not.toBe(DESIGN.digest);
    // No profile, or every document delivered: the list as stamped.
    expect(ledgerDeliveredTo(DESIGN, null)).toBe(DESIGN);
    expect(ledgerDeliveredTo(DESIGN, new Set(['rule.logger', 'check.harness']))).toBe(DESIGN);
  });

  it('a must absent from the delivered documents is not owed', () => {
    expect(owedAttestations(gateCtx()).map((owed) => owed.id)).toEqual(['rule.logger#1']);
    expect(attestationFindings([designRow('rule.logger#1')], gateCtx(), true)).toEqual([]);
  });

  it('without a profile, the whole list is owed as before', () => {
    const whole = gateCtx({ delivered: null, shown: null });
    expect(owedAttestations(whole).map((owed) => owed.id)).toEqual([
      'rule.logger#1',
      'check.harness#9',
    ]);
    expect(attestationFindings([designRow('rule.logger#1')], whole, true)).toEqual([
      expect.objectContaining({
        rule: 'attestation_missing',
        owed: [expect.objectContaining({ id: 'check.harness#9' })],
      }),
    ]);
  });

  it('a delivered must left out is still missing', () => {
    expect(attestationFindings([], gateCtx(), true)).toEqual([
      expect.objectContaining({
        rule: 'attestation_missing',
        owed: [expect.objectContaining({ id: 'rule.logger#1' })],
      }),
    ]);
  });

  it('the list judged is the narrowed list shown: the whole digest shown is a mismatch', () => {
    expect(attestationFindings([designRow('rule.logger#1')], gateCtx(), true)).toEqual([]);
    expect(
      attestationFindings(
        [designRow('rule.logger#1')],
        gateCtx({ shown: { solution_architect: DESIGN.digest } }),
        true,
      ),
    ).toEqual([{ rule: 'attestation_ledger_mismatch', producers: ['solution_architect'] }]);
  });

  it('a stamped list untrue to its items is a mismatch whatever is delivered', () => {
    const forged: AttestedProducer = { ...ARCHITECT, ledger: { ...DESIGN, digest: 'forged' } };
    expect(
      attestationFindings([designRow('rule.logger#1')], gateCtx({ producers: [forged] }), true),
    ).toEqual([{ rule: 'attestation_ledger_mismatch', producers: ['solution_architect'] }]);
  });

  it('an attestation of an obligation not delivered is accepted, not owed', () => {
    expect(
      attestationFindings(
        [designRow('rule.logger#1'), designRow('check.harness#9')],
        gateCtx(),
        true,
      ),
    ).toEqual([]);
  });

  it('the canned review attests the narrowed list', () => {
    const canned = cannedAttestations(ledgerContextOf({ attestation: gateCtx() }));
    expect(canned.map((entry) => entry.obligationId)).toEqual(['rule.logger#1']);
    expect(attestationFindings(canned, gateCtx(), true)).toEqual([]);
  });

  it("reads the narrowed digest off the reviewer's profile; the producer's list stays whole", () => {
    const priorOutputs = {
      solution_architect: { obligationLedger: DESIGN, documentConformance: ANSWERS },
    };
    const profile = {
      schemaVersion: 1 as const,
      profileDigest: 'abcd',
      warnings: [],
      truncated: [],
      entries: [{ id: 'rule.logger' }],
      ledgersOwed: [
        { activityType: 'solution_architect', ledger: NARROWED, notDelivered: ['check.harness'] },
      ],
    } as unknown as DocumentProfile;
    const c = attestationContextFor(priorOutputs, profile, null);
    expect(c.shown).toEqual({ solution_architect: NARROWED.digest });
    expect(c.producers[0]?.ledger).toEqual(DESIGN);
    expect(attestationFindings([designRow('rule.logger#1')], c, true)).toEqual([]);
  });
});

// A confirm of one obligation on the design's list, where its answer points.
function workAnsweredRow(id: string): UpstreamConformance {
  return {
    documentId: id.slice(0, id.indexOf('#')),
    obligationId: id,
    activityType: 'solution_architect',
    assessment: 'confirmed',
    reason: 'checked where the answer points',
    locator: id === 'rule.logger#1' ? 'src/logger.ts' : 'docs/design.md#Harness',
  };
}

// in-session-doer-validation 9.2 with Phase 2 — an obligation the design answers in its own work
// (`answeredInWork`) is attested by the design's reviewers; a review of code (`codeExists`) owes
// none of it, and its digest, its prompt and its canned review are narrowed the same way.
describe("a reviewer of code owes none of a producer's work-answered obligations", () => {
  const OBLIGATIONS: Obligation[] = [
    obligation({ id: 'rule.logger#1', n: 1 }),
    obligation({ id: 'check.harness#1', n: 1, answeredInWork: true }),
    obligation({ id: 'check.harness#2', n: 2, level: 'explain', answeredInWork: true }),
  ];
  const DESIGN: ObligationLedger = {
    digest: ledgerDigestOf(OBLIGATIONS),
    obligations: OBLIGATIONS,
  };
  const ANSWERS: ProducerConformanceRow[] = [
    { documentId: 'rule.logger', status: 'holds', locator: 'src/logger.ts' },
    {
      documentId: 'check.harness',
      status: 'holds',
      items: [
        { n: 1, status: 'holds', locator: 'docs/design.md#Harness' },
        { n: 2, status: 'holds', locator: 'docs/design.md#Harness' },
      ],
    },
  ];
  const ARCHITECT: AttestedProducer = {
    activityType: 'solution_architect',
    rows: ANSWERS,
    ledger: DESIGN,
  };
  // Both documents delivered: only the work-answered narrowing is at play.
  const DELIVERED = new Set(['rule.logger', 'check.harness']);
  const CODE_LIST = ledgerDeliveredTo(DESIGN, DELIVERED, true);

  function codeReview(over: Partial<AttestationGateContext> = {}): AttestationGateContext {
    return {
      producers: [ARCHITECT],
      pathExists: (relPath) => relPath === 'src/logger.ts' || relPath === 'docs/design.md',
      delivered: DELIVERED,
      shown: { solution_architect: CODE_LIST.digest },
      codeExists: true,
      ...over,
    };
  }
  function designReview(over: Partial<AttestationGateContext> = {}): AttestationGateContext {
    return {
      producers: [ARCHITECT],
      pathExists: (relPath) => relPath === 'src/logger.ts' || relPath === 'docs/design.md',
      delivered: DELIVERED,
      shown: { solution_architect: DESIGN.digest },
      ...over,
    };
  }

  it('narrows the list past the work-answered obligations, under the digest of what it keeps', () => {
    expect(CODE_LIST.obligations.map((o) => o.id)).toEqual(['rule.logger#1']);
    expect(CODE_LIST.digest).toBe(ledgerDigestOf(CODE_LIST.obligations));
    // Not at the code stage, or without a profile and not at the code stage: as stamped.
    expect(ledgerDeliveredTo(DESIGN, DELIVERED)).toBe(DESIGN);
    expect(ledgerDeliveredTo(DESIGN, null)).toBe(DESIGN);
    // Without a profile at the code stage: still past the work-answered ones.
    expect(ledgerDeliveredTo(DESIGN, null, true).obligations.map((o) => o.id)).toEqual([
      'rule.logger#1',
    ]);
  });

  it("code review does not owe a design's work-answered must", () => {
    expect(owedAttestations(codeReview()).map((owed) => owed.id)).toEqual(['rule.logger#1']);
    expect(attestationFindings([workAnsweredRow('rule.logger#1')], codeReview(), true)).toEqual([]);
  });

  it('a design reviewer still owes it', () => {
    expect(owedAttestations(designReview()).map((owed) => owed.id)).toEqual([
      'rule.logger#1',
      'check.harness#1',
      'check.harness#2',
    ]);
    expect(attestationFindings([workAnsweredRow('rule.logger#1')], designReview(), true)).toEqual([
      expect.objectContaining({
        rule: 'attestation_missing',
        owed: [
          expect.objectContaining({ id: 'check.harness#1' }),
          expect.objectContaining({ id: 'check.harness#2' }),
        ],
      }),
    ]);
  });

  it('the mismatch rule reads the narrowed digest: the whole list shown to a code review is a mismatch', () => {
    expect(
      attestationFindings(
        [workAnsweredRow('rule.logger#1')],
        codeReview({ shown: { solution_architect: DESIGN.digest } }),
        true,
      ),
    ).toEqual([{ rule: 'attestation_ledger_mismatch', producers: ['solution_architect'] }]);
    // And the narrowed digest shown to a design reviewer is one too.
    expect(
      attestationFindings(
        OBLIGATIONS.map((o) => workAnsweredRow(o.id)),
        designReview({ shown: { solution_architect: CODE_LIST.digest } }),
        true,
      ),
    ).toEqual([{ rule: 'attestation_ledger_mismatch', producers: ['solution_architect'] }]);
  });

  it('a work-answered obligation a code review attests anyway is accepted, not owed', () => {
    expect(
      attestationFindings(
        OBLIGATIONS.map((o) => workAnsweredRow(o.id)),
        codeReview(),
        true,
      ),
    ).toEqual([]);
  });

  it('the canned code review attests the narrowed list, and passes', () => {
    const canned = cannedAttestations(ledgerContextOf({ attestation: codeReview() }));
    expect(canned.map((entry) => entry.obligationId)).toEqual(['rule.logger#1']);
    expect(attestationFindings(canned, codeReview(), true)).toEqual([]);
  });

  it('the code stage is put on by the review that declares it', () => {
    const priorOutputs = {
      solution_architect: { obligationLedger: DESIGN, documentConformance: ANSWERS },
    };
    expect(attestationContextFor(priorOutputs, null, null, { codeExists: true }).codeExists).toBe(
      true,
    );
    expect(attestationContextFor(priorOutputs, null, null).codeExists).toBeUndefined();
  });
});
