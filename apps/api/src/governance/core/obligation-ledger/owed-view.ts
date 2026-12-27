// What a run owes, as its gate holds it (model-step-tools 5.3): for a doer, its obligation list
// (`doerLedgerOf`); for a reviewer, the rows it owes now (`owedNow`, less the confirms it carries)
// with each producer's answer and locator (`producerAnswerOf`), the confirms carried, and an
// `upstreamConformance` skeleton to fill. Read off the same ledger contexts the gate judges with,
// so the answer and the gate can never disagree on what is owed; nothing here writes.

import { levelOwesAnswer, type Obligation } from '@rogo/api-schemas';

import {
  type AttestationGateContext,
  type CarriedConfirm,
  owedNow,
  producerAnswerOf,
} from './attestation-rule.js';
import type { DocumentConformanceGateContext } from './conformance-rule.js';
import { doerLedgerOf } from './obligation-ledger-rule.js';

// The run's two ledger contexts, as its contract's `contextOf` reads them off its gate context;
// null for a side the contract does not declare.
export interface RunObligations {
  readonly answers: DocumentConformanceGateContext | null;
  readonly attestation: AttestationGateContext | null;
}

export interface OwedDoerList {
  readonly digest: string;
  readonly obligations: readonly Pick<
    Obligation,
    'id' | 'documentId' | 'level' | 'text' | 'title' | 'evidence' | 'answeredInWork' | 'stage'
  >[];
}

export interface OwedAttestationRow {
  readonly activityType: string;
  readonly id: string;
  readonly documentId: string;
  readonly level: Obligation['level'];
  readonly text: string;
  // What the producer answered, and the locator a `holds` cites; null when its record holds none.
  readonly answer: {
    status: string | null;
    locator: string | null;
    locators?: string[];
    evidence: string | null;
  } | null;
}

// One `upstreamConformance` row to fill: the ids copied, the judgement left to the reviewer.
export interface AttestationSkeletonRow {
  readonly activityType: string;
  readonly documentId: string;
  readonly obligationId: string;
  readonly assessment: 'confirmed | disputed';
  readonly reason: string;
  readonly locator?: string;
}

export interface ObligationsView {
  readonly says: string;
  // The doer's list; null when the run answers none.
  readonly owes: OwedDoerList | null;
  // What the reviewer owes now; null when the run attests no producer.
  readonly attests: {
    readonly owed: readonly OwedAttestationRow[];
    readonly carried: readonly CarriedConfirm[];
    readonly upstreamConformance: readonly AttestationSkeletonRow[];
  } | null;
}

function doerSide(answers: DocumentConformanceGateContext | null): OwedDoerList | null {
  const ledger = answers === null ? null : doerLedgerOf(answers);
  if (ledger === null) return null;
  return {
    digest: ledger.digest,
    obligations: ledger.obligations.map((obligation) => ({
      id: obligation.id,
      documentId: obligation.documentId,
      level: obligation.level,
      text: obligation.text,
      ...(obligation.title !== undefined && { title: obligation.title }),
      evidence: obligation.evidence,
      ...(obligation.answeredInWork !== undefined && { answeredInWork: obligation.answeredInWork }),
      ...(obligation.stage !== undefined && { stage: obligation.stage }),
    })),
  };
}

function reviewerSide(attestation: AttestationGateContext | null): ObligationsView['attests'] {
  if (attestation === null || attestation.producers.length === 0) return null;
  const producers = new Map(
    attestation.producers.map((producer) => [producer.activityType, producer]),
  );
  const owed = owedNow(attestation).map((item): OwedAttestationRow => {
    const producer = producers.get(item.activityType);
    const answer =
      producer === undefined
        ? null
        : producerAnswerOf(producer, {
            activityType: item.activityType,
            documentId: item.documentId,
            obligationId: item.id,
            assessment: 'confirmed',
          });
    return {
      ...item,
      answer:
        answer === null
          ? null
          : {
              status: answer.status,
              locator: answer.locator,
              ...(answer.locators !== undefined && { locators: answer.locators }),
              evidence: answer.evidence,
            },
    };
  });
  return {
    owed,
    carried: attestation.carried ?? [],
    upstreamConformance: owed.map((row) => ({
      activityType: row.activityType,
      documentId: row.documentId,
      obligationId: row.id,
      assessment: 'confirmed | disputed',
      reason: '',
      ...(row.answer?.status === 'holds' && { locator: row.answer.locator ?? '' }),
    })),
  };
}

function saysOf(view: Omit<ObligationsView, 'says'>): string {
  const parts: string[] = [];
  if (view.owes !== null)
    parts.push(
      `You answer ${String(view.owes.obligations.filter((item) => levelOwesAnswer(item.level)).length)} obligation(s): one documentConformance row per document, item by item.`,
    );
  if (view.attests !== null)
    parts.push(
      `You owe ${String(view.attests.owed.length)} attestation row(s) now` +
        (view.attests.carried.length > 0
          ? `; ${String(view.attests.carried.length)} confirm(s) you made earlier are carried and owed no row.`
          : '.') +
        ' Fill the upstreamConformance skeleton: confirmed or disputed, with a reason.',
    );
  return parts.length === 0 ? 'This run owes no obligation list.' : parts.join(' ');
}

/** What the run owes, from the ledger contexts its gate judges with. */
export function obligationsViewOf(run: RunObligations): ObligationsView {
  const view = { owes: doerSide(run.answers), attests: reviewerSide(run.attestation) };
  return { says: saysOf(view), ...view };
}
