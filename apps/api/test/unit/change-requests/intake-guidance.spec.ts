// A work item's proposed approach on its way to design (_plans/plans-in-rogo-work-units.md, 1.3
// and 1.7): the brief gives it its own section after "Done when" with the rule for using it,
// intake's prompt shows it under the same label, and the digest reads it only when it is there,
// so a work item without one keeps every byte it had (intake-prompt-baseline.spec.ts).

import { GUIDANCE_LABEL, GUIDANCE_RULE } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { renderBrief } from '../../../src/change-requests/core/cr-intake/brief.js';
import { intakeKind } from '../../../src/change-requests/core/cr-intake/kinds/registry.js';
import { nullProposal } from '../../../src/change-requests/core/cr-intake/null-proposals.js';
import { buildIntakePrompt } from '../../../src/change-requests/core/cr-intake/prompt.js';
import { workItemDigest } from '../../../src/change-requests/core/cr-intake/run.js';
import type { WorkItemForIntake } from '../../../src/work-tracking/core/ports/WorkItemReader.port.js';
import { repositoryNames, workItemOf } from '../../_helpers/cr-intake.js';

const APPROACH = '1. Read the VAT number from the customer\n2. Print it under the address';

function briefOf(workItem: WorkItemForIntake): string {
  const proposal = nullProposal('one_cr', workItem);
  return renderBrief({
    workItem,
    proposal,
    key: proposal.changeRequests[0]?.key ?? '',
    repositoryNames,
  });
}

function promptOf(workItem: WorkItemForIntake): string {
  const kind = workItem.kind;
  if (kind === 'initiative') throw new Error('an Initiative is never a source');
  return buildIntakePrompt({
    base: 'You are the intake analyst.\n',
    kindSection: intakeKind(kind).promptSection(workItem),
    workItem,
    doneWhen: workItem.doneWhen,
    checkouts: [],
    carried: [],
    existing: [],
    similarWorkItems: [],
    similarChangeRequests: [],
    epicPlan: null,
  }).first;
}

describe('the brief, for a work item with a proposed approach', () => {
  it('writes it after "Done when", under its label, with the rule for following it', () => {
    const brief = briefOf(workItemOf('request', { guidance: APPROACH }));
    expect(GUIDANCE_LABEL).toBe('Proposed approach — strong default, not binding');
    expect(brief).toContain(
      `### Done when\n\n- **DW1** The invoice PDF shows the customer's VAT number.\n- **DW2** An invoice for a customer with no VAT number shows none.\n\n### ${GUIDANCE_LABEL}\n\n${APPROACH}\n\n${GUIDANCE_RULE}\n\n### Settled on its form`,
    );
    expect(GUIDANCE_RULE).toContain('Deviation from guidance: what, why');
  });

  it('has no such section when there is none', () => {
    expect(briefOf(workItemOf('request'))).not.toContain(GUIDANCE_LABEL);
  });
});

describe("intake's prompt", () => {
  it('shows it under the same label, after "Done when"', () => {
    const first = promptOf(workItemOf('bug', { guidance: APPROACH }));
    expect(first).toContain(
      `- **DW1** Totals round half up to the cent, once, on the total.\n\n### ${GUIDANCE_LABEL}\n\n${APPROACH}\n\n### Settled by its form`,
    );
  });

  it('shows none when there is none', () => {
    expect(promptOf(workItemOf('bug'))).not.toContain(GUIDANCE_LABEL);
  });
});

describe('workItemDigest', () => {
  it('is the same without a proposed approach as before there was one', () => {
    // The hash intake-prompt-baseline.spec.ts pins for the request fixture.
    expect(workItemDigest(workItemOf('request'))).toBe(
      'c7840fe6417dbeb2d7e561bb962fb0721f4ce70238f617133abfd51f6ffebff7',
    );
  });

  it('reads the proposed approach when there is one', () => {
    const without = workItemDigest(workItemOf('request'));
    const with1 = workItemDigest(workItemOf('request', { guidance: APPROACH }));
    const with2 = workItemDigest(workItemOf('request', { guidance: `${APPROACH}\n3. Test it` }));
    expect(with1).not.toBe(without);
    expect(with2).not.toBe(with1);
  });
});
