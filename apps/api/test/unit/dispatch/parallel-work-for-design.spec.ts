import { describe, expect, it } from 'vitest';
import { dispatchRig } from '../../_helpers/dispatch.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

describe('parallelWorkForDesign', () => {
  it("says what the other request needs without its triage's reading of the code", async () => {
    const rig = await dispatchRig();
    const other = rig.cr(1, { status: 'implementation', declared: ['ledger'] });
    const candidate = rig.cr(2, { declared: ['ledger'] });
    rig.gateway.briefTexts.set(
      other.id,
      [
        '## What is needed',
        '',
        'Show the balance.',
        '',
        '## Code read during triage',
        '',
        'src/ledger.ts holds the total.',
        '',
        '## Possible cause',
        '',
        'The cache is stale.',
      ].join('\n'),
    );
    const [work] = await rig.service.parallelWorkForDesign(candidate.id, EVERYONE);
    expect(work?.changes).toContain('Show the balance.');
    expect(work?.changes).not.toContain('src/ledger.ts');
    expect(work?.changes).not.toContain('The cache is stale.');
  });
});
