// claude.ai/code deep link derivation — GitHub repos only. No branch URL param,
// so the prompt drives the session onto the CR branch + the instructions file.

import { describe, expect, it } from 'vitest';
import type { InteractiveTicketRow } from '../../../src/agent-execution/core/domain/interactive-ticket.js';
import { claudeWebDeepLink } from '../../../src/change-requests/core/human-loop/ticket-deep-link.js';

const ticket = {
  activityType: 'cr_reviewer',
  crNumber: 7,
  crSlug: 'add-readme',
  activityRecordId: '00000000-0000-4000-8000-0000000ac001',
  stepKey: 'step-review/cycle-1',
  branch: 'feature/cr-7-add-readme',
  changeRequestId: '00000000-0000-4000-8000-00000000c001',
} as InteractiveTicketRow;

describe('claudeWebDeepLink', () => {
  it('builds the link from an https GitHub URL (.git stripped); prompt drives checkout + instructions', () => {
    const url = claudeWebDeepLink('https://github.com/johann1120/rogo-mvp-test.git', ticket);
    expect(url).toContain('https://claude.ai/code?');
    expect(url).toContain('repositories=johann1120%2Frogo-mvp-test');
    const prompt = new URL(url ?? '').searchParams.get('prompt') ?? '';
    expect(prompt).toContain(`git checkout ${ticket.branch}`);
    expect(prompt).toContain(
      `_rogo/change-requests/CR-${String(ticket.crNumber)}-${ticket.crSlug}/steps/${String(ticket.stepKey)}/instructions.md`,
    );
    // clickable GitHub link to the instructions on the CR branch
    expect(prompt).toContain('https://github.com/johann1120/rogo-mvp-test/blob/');
  });

  it('accepts the ssh form', () => {
    const url = claudeWebDeepLink('git@github.com:johann1120/rogo-mvp-test.git', ticket);
    expect(url).toContain('repositories=johann1120%2Frogo-mvp-test');
  });

  it('returns null for a non-GitHub repo', () => {
    expect(claudeWebDeepLink('/data/fixtures/sample.git', ticket)).toBeNull();
    expect(claudeWebDeepLink('https://gitlab.com/o/r.git', ticket)).toBeNull();
  });
});
