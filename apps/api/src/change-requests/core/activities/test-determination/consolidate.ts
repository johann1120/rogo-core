import type {
  ConsolidateMode,
  PanelItem,
  PanelMemberOutput,
} from '../../structured-contract/panel/consolidate-mode.js';
import { itemLines, renderEachMember } from '../../structured-contract/panel/design-mode.js';
import { caseIdentity, isSpecCase, readTestDecision } from './decision.js';
import type { TestDecisionCase } from './schema.js';

export const TEST_DETERMINATION_CONSOLIDATE_BLOCK = 'panel-consolidate-test-determination.md';

function casesOf(payload: unknown): TestDecisionCase[] {
  const decision = readTestDecision(payload);
  if (decision === null) {
    throw new Error('test_determination@1 consolidate mode: a test decision does not read');
  }
  return decision.cases;
}

function evidenceOf(entry: TestDecisionCase): string {
  if (!isSpecCase(entry)) return `${entry.method}: ${entry.how} — ${entry.reason}`;
  if (entry.action === 'strengthen') return `missing assertion: ${entry.assertion}`;
  if (entry.action === 'add') return `would pass wrongly: ${entry.failure}`;
  return 'exists';
}

function itemOf(entry: TestDecisionCase): PanelItem {
  return {
    id: caseIdentity(entry),
    rank: 'minor',
    text: `${entry.action} for ${entry.requirementIds.join(', ')} — expects ${entry.expected} (${evidenceOf(entry)})`,
  };
}

function renderMember(member: PanelMemberOutput): string[] {
  const decision = readTestDecision(member.payload);
  return [
    '**Items** (id · rank — what your `disposition` names)',
    ...itemLines(casesOf(member.payload).map((entry) => itemOf(entry))),
    ...(decision === null || decision.summary.length === 0
      ? []
      : ['', '**Summary**', ...decision.summary.map((line) => `- ${line}`)]),
  ];
}

export const testDeterminationConsolidateMode: ConsolidateMode = {
  itemsOf: (payload) => casesOf(payload).map((entry) => itemOf(entry)),
  renderMembers: (members) => renderEachMember(members, renderMember),
  reviseBy: 'consolidator',
  owes: 'every',
  leadBlock: TEST_DETERMINATION_CONSOLIDATE_BLOCK,
};
