// What the proposals dialog says about one proposal (CR-9): the description's first line that says
// anything, the source (change request, else proposer), the provenance said once, the draft's
// remaining fields in the form's order for each kind, and a refusal's project problem.

import type { WorkItemProposalWire } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { BrowserApiError } from '@/shared/lib/browserApi';

import { metaParts, refusalOf, remainingFields, sourceOf, summaryLine } from './proposalFields';

function proposal(over: Partial<WorkItemProposalWire> = {}): WorkItemProposalWire {
  return {
    id: '00000000-0000-4000-8000-0000000000f1',
    customerId: '00000000-0000-4000-8000-0000000000a1',
    kind: 'tech_debt',
    key: 'models/f1',
    status: 'pending',
    draft: { title: 'Cap the retries', description: 'They loop.' },
    rationale: 'Three runs hit the cap.',
    changeRequestId: null,
    changeRequestRef: null,
    proposer: { kind: 'system', id: '00000000-0000-4000-8000-0000000000c1', name: 'cr-reviewer' },
    proposedBy: null,
    decidedBy: null,
    decidedAt: null,
    note: null,
    projectId: null,
    workItemId: null,
    workItemRef: null,
    filingError: null,
    link: 'http://web.test/work-item-proposals/f1',
    createdAt: '2026-10-07T10:00:00.000Z',
    updatedAt: '2026-10-07T10:00:00.000Z',
    ...over,
  };
}

describe('summaryLine', () => {
  it('is the first line that says anything, trimmed', () => {
    const p = proposal({
      draft: { title: 'T', description: '\n   \n  The cap is hit.  \nSecond line.' },
    });
    expect(summaryLine(p)).toBe('The cap is hit.');
  });
});

describe('sourceOf', () => {
  it('is the change request when there is one', () => {
    expect(sourceOf(proposal({ changeRequestRef: 'CR-12' }))).toBe('CR-12');
  });

  it('falls back to the System’s name, or the person’s sub', () => {
    expect(sourceOf(proposal())).toBe('cr-reviewer');
    expect(sourceOf(proposal({ proposer: { kind: 'person', sub: 'auth0|ada' } }))).toBe(
      'auth0|ada',
    );
  });
});

describe('metaParts', () => {
  it('says the proposer, the bot and the change request once each', () => {
    expect(metaParts(proposal({ proposedBy: 'models', changeRequestRef: 'CR-12' }))).toEqual([
      'cr-reviewer',
      'models',
      'from CR-12',
    ]);
  });

  it('leaves out a bot equal to the proposer, and what is not there', () => {
    expect(metaParts(proposal({ proposedBy: 'cr-reviewer' }))).toEqual(['cr-reviewer']);
    expect(metaParts(proposal({ proposedBy: ' ' }))).toEqual(['cr-reviewer']);
  });
});

describe('remainingFields', () => {
  it('lists a Request’s fields in the form’s order, without title or description', () => {
    const p = proposal({
      kind: 'request',
      draft: {
        title: 'T',
        description: 'D',
        requestType: 'feature',
        acceptanceCriteria: 'It reopens.',
        why: 'Operators ask.',
      },
    });
    expect(remainingFields(p)).toEqual([
      { label: 'Why it matters', value: 'Operators ask.' },
      { label: 'Done when', value: 'It reopens.' },
      { label: 'Type', value: 'feature' },
    ]);
  });

  it('lists a Bug’s fields in the form’s order, Environment and Proposed fix included', () => {
    const p = proposal({
      kind: 'bug',
      draft: {
        title: 'T',
        description: 'D',
        severity: 'high',
        acceptanceCriteria: 'No loss.',
        evidence: 'corr_1',
        environment: 'prod',
        steps: '1. Restart',
        expected: 'Facts kept',
        proposedFix: 'Flush before exit',
      },
    });
    expect(remainingFields(p).map((f) => f.label)).toEqual([
      'What should happen',
      'Steps to reproduce',
      'Environment',
      'Evidence',
      'Proposed fix',
      'Done when',
      'Severity',
    ]);
  });

  it('lists Tech debt’s fields in the form’s order, Found in included, the empty left out', () => {
    const p = proposal({
      draft: {
        title: 'T',
        description: 'D',
        category: 'code',
        foundIn: 'apps/api',
        proposedFix: '  ',
        cost: 'Tokens',
      },
    });
    expect(remainingFields(p)).toEqual([
      { label: 'What it costs', value: 'Tokens' },
      { label: 'Found in', value: 'apps/api' },
      { label: 'Category', value: 'code' },
    ]);
  });
});

describe('refusalOf', () => {
  it('says a projectIds problem beside the project, and nothing above it', () => {
    const error = new BrowserApiError('The work item is not valid.', 422, 'VALIDATION_FAILED', {
      problems: [{ field: 'projectIds', message: 'Pick the project.' }],
    });
    expect(refusalOf(error)).toEqual({ message: null, project: 'Pick the project.' });
  });

  it('says the other problems, and a request that failed', () => {
    const error = new BrowserApiError('Bad', 422, 'VALIDATION_FAILED', {
      problems: [
        { field: 'title', message: 'Too long.' },
        { field: 'projectIds', message: 'Pick the project.' },
      ],
    });
    expect(refusalOf(error)).toEqual({ message: 'Too long.', project: 'Pick the project.' });
    expect(refusalOf(new Error('offline')).message).toBe(
      'It was not saved: the request failed. Try again.',
    );
  });
});
