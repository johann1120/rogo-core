import { blockingFindings } from '../../doer-reviewer/check.js';
import {
  type GateFinding,
  gateFindingsOf,
  gateReasonOf,
} from '../../structured-contract/gate-findings.js';
import {
  type TestDecisionContext,
  type TestDecisionFinding,
  testDecisionCheck,
} from './checks/decision.js';
import type { SubmitTestDeterminationInput } from './schema.js';

export interface TestDeterminationComponent {
  readonly key: string;
  readonly satisfies: readonly string[];
}

export interface TestDeterminationGateContext extends TestDecisionContext {
  readonly previous: SubmitTestDeterminationInput | null;
  readonly components: readonly TestDeterminationComponent[];
  readonly worktreeRoot?: string;
}

const RESUBMIT = 'then re-submit.';

function reasonOf(finding: TestDecisionFinding): string {
  switch (finding.rule) {
    case 'requirements_unread': {
      return 'The approved requirements could not be read, so no case can be checked against them. Nothing is accepted as covered; the step fails here.';
    }
    case 'tree_unread': {
      return `${finding.ids.join(', ')}: the working tree could not be read, so an existing test cannot be confirmed. A test that cannot be read shows nothing.`;
    }
    case 'requirement_unaccounted': {
      return `${finding.ids.join(', ')}: no case names ${finding.ids.length === 1 ? 'it' : 'them'}. Account for every required id — an existing test (\`reuse\`), one more assertion (\`strengthen\`), a new test only where a core outcome is uncovered (\`add\`), or \`non_test\` with why it suffices — ${RESUBMIT}`;
    }
    case 'requirement_unknown': {
      return `${finding.entries.join('; ')}: not a requirement of this change. Name only the approved R-ids and the design's D-ids, ${RESUBMIT}`;
    }
    case 'case_id_duplicate': {
      return `${finding.ids.join(', ')}: used by more than one case. Number the cases T1, T2, … once each, ${RESUBMIT}`;
    }
    case 'case_duplicate': {
      return `${finding.entries.join('; ')}: listed more than once. One test is one case: list it once with every requirement id it shows, ${RESUBMIT}`;
    }
    case 'spec_path_invalid': {
      return `${finding.entries.join('; ')}: not a path inside the repository. Name the spec file repo-root-relative, ${RESUBMIT}`;
    }
    case 'evidence_spec_missing': {
      return `${finding.entries.join('; ')}: the spec file is not in the working tree. A reused or strengthened test must exist; a test that does not is an \`add\`, ${RESUBMIT}`;
    }
    case 'evidence_unread': {
      return `${finding.entries.join('; ')}: the spec file could not be read, so it shows nothing. Name a test you have read, ${RESUBMIT}`;
    }
    case 'evidence_title_missing': {
      return `${finding.entries.join('; ')}: the spec file declares no test of that title. Quote the title exactly as the file carries it, or make the case an \`add\`, ${RESUBMIT}`;
    }
    case 'added_title_exists': {
      return `${finding.entries.join('; ')}: that test exists already. Make the case a \`reuse\`, or a \`strengthen\` naming the missing assertion, ${RESUBMIT}`;
    }
  }
}

export function testDecisionFindings(
  payload: SubmitTestDeterminationInput,
  ctx: TestDeterminationGateContext,
): readonly TestDecisionFinding[] {
  return blockingFindings(testDecisionCheck, testDecisionCheck.run(payload, ctx));
}

export function testDeterminationGateFindings(
  payload: SubmitTestDeterminationInput,
  ctx: TestDeterminationGateContext,
): readonly GateFinding[] {
  return gateFindingsOf(testDecisionFindings(payload, ctx), reasonOf);
}

export function testDeterminationGateReason(
  payload: SubmitTestDeterminationInput,
  ctx: TestDeterminationGateContext,
): string | null {
  return gateReasonOf(testDeterminationGateFindings(payload, ctx));
}
